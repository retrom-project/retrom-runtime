import type {ReadOptions, ReadOrigin} from "./read-accounting.js";
import type {ContentSourceV1} from "../../contracts/content-io/v1/content-io.js";
import {checkSignal} from "./abort.js";
import {BufferCredits} from "./credits.js";
import {ContentIOError, fail, toContentIOError} from "./errors.js";
import {blockRange, fetchRangeBlock, type ContentObjectState} from "./http.js";
import {MAX_FETCH_BYTES, fetchWindow, nextFetchWindow, windowScratchBytes, type FetchPolicy, type FetchWindow} from "./fetch-policy.js";
import {BLOCK_BYTES} from "./source.js";
import {ByteLRU} from "./lru.js";
import {BlockScheduler, type ReadProgress} from "./scheduler.js";
export type BlockObject = {key: string; source: ContentSourceV1; state: ContentObjectState};
class StorageGenerationChanged extends ContentIOError {constructor(){super("CACHE_UNAVAILABLE");}}
type BufferLease = {start?: number; origins?: ReadOrigin[]; bytes: Uint8Array<ArrayBuffer>; release: () => void};
export type WindowSource = {policy: FetchPolicy; local: (object: BlockObject, index: number, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer> | null>;
  load: (object: BlockObject, window: FetchWindow, signal: AbortSignal, origins?: ReadOrigin[], progress?: ReadProgress) => Promise<Uint8Array<ArrayBuffer>>};
export type BlockLoader = (object: BlockObject, index: number, signal: AbortSignal, progress?: ReadProgress) => Promise<Uint8Array<ArrayBuffer>>;
/** One pool per Session. Consumers only receive copies, never LRU or network backings. */
export class BlockPool {
  readonly credits = new BufferCredits();
  readonly cache: ByteLRU;
  readonly scheduler = new BlockScheduler<BufferLease>((lease) => lease.release());
  private readonly reported = new WeakSet<BlockObject>();
  private readonly controller = new AbortController();
  private readonly demand = new Map<string, number>();
  constructor(l1Bytes = 0, private readonly load: BlockLoader = (object, index, signal, progress) =>
    fetchRangeBlock(object.source, object.state, index, signal, 15000, {progress}),
    private readonly failure: (object: BlockObject, error: ContentIOError) => void = () => {},
    private readonly prepare: (object: BlockObject, signal?: AbortSignal) => Promise<void> = async () => {}, private readonly windows?: WindowSource) {
    if (l1Bytes !== 0 && l1Bytes !== 2 * 1024 * 1024) {fail("CAPACITY_EXCEEDED");}
    this.cache = new ByteLRU(16 * 1024 * 1024 - l1Bytes);
  }
  get stats() {return {...this.scheduler.stats, ...this.credits.stats, lruBytes: this.cache.byteLength};}
  get peaks() {return {...this.scheduler.peaks, ...this.credits.peaks, lruBytes: this.cache.peakByteLength};}
  key(object: BlockObject, index: number): string {return `${object.key}:${object.state.generation}:${index}`;}
  check(object: BlockObject): void {
    checkSignal(this.controller.signal);
    if (object.state.revoked) {fail("IDENTITY_CHANGED");}
  }
  /** Optional hook invoked whenever a foreground demand read begins. */
  onForegroundActivity: () => void = () => {};
  async copy(object: BlockObject, index: number, offset: number, destination: Uint8Array,
    guard: () => void, options: ReadOptions = {}): Promise<void> {
    this.onForegroundActivity();
    this.demand.set(object.key, (this.demand.get(object.key) ?? 0) + 1);
    try {
      for(let attempt=0;;attempt++){
        try{return await this.copyGeneration(object,index,offset,destination,guard,options);}
        catch(error){if(!(error instanceof StorageGenerationChanged)||attempt>=2){throw this.report(object, error);}}
      }
    } finally {
      const count = this.demand.get(object.key)! - 1;
      if (count === 0) {this.demand.delete(object.key);} else {this.demand.set(object.key, count);}
    }
  }
  /** Whether a consumer is currently waiting for bytes of the object, as opposed to only speculative prefetch. */
  demanding(objectKey: string): boolean {return this.demand.has(objectKey);}
  /** Whether any foreground demand read is currently in flight across the session. */
  get hasForegroundDemand(): boolean {return this.demand.size > 0;}
  private async copyGeneration(object: BlockObject, index: number, offset: number, destination: Uint8Array,
    guard: () => void, options: ReadOptions): Promise<void> {
    this.check(object); checkSignal(options.signal); guard();
    await this.prepare(object, options.signal);
    this.check(object); checkSignal(options.signal); guard();
    const range = blockRange(object.source, index);
    const generation = object.state.generation, length = destination.byteLength;
    if (this.cache.copyInto(this.key(object, index), offset, destination)) {options.copied?.("MEMORY", length); return;}
    const windowPolicy = this.windows && options.priority === "MATERIALIZE"
      ? {smallFileThresholdBytes: this.windows.policy.smallFileThresholdBytes, networkWindowBytes: MAX_FETCH_BYTES}
      : this.windows?.policy;
    const window = windowPolicy ? fetchWindow(object.source.sizeBytes, index, windowPolicy) : undefined;
    const taskKey = this.taskKey(object, index, window);
    // Join an existing physical request before local I/O can delay promotion or cancellation ownership.
    if (!this.scheduler.has(taskKey) && this.windows && await this.local(object, index, offset, destination, guard, options)) {return;}
    await this.scheduler.consume(taskKey, (signal, progress) => this.acquire(object, index, signal, window, undefined, progress), (lease) => {
      this.check(object); checkSignal(options.signal); guard();
      if (object.state.generation !== generation) {throw new StorageGenerationChanged();}
      if (destination.byteLength !== length || offset < 0 || length > range.length - offset) {fail("BOUNDS");}
      const start = range.start + offset - (lease.start ?? range.start);
      destination.set(lease.bytes.subarray(start, start + length));
      options.copied?.(lease.origins?.[Math.floor(start / BLOCK_BYTES)] ?? "NETWORK", length);
    }, {...options, whole: window?.wholeFile ?? options.whole});
  }
  /** Internal demand notification; callers never wait for speculative work. */
  prefetchAfter(object: BlockObject, index: number, signal: AbortSignal, readEnd?: number): void {
    if (!this.windows || signal.aborted || this.controller.signal.aborted || object.state.revoked) {return;}
    const window = nextFetchWindow(object.source.sizeBytes, index, this.windows.policy, readEnd);
    if (!window || !this.scheduler.canPrefetch) {return;}
    const taskKey = this.taskKey(object, window.firstBlock, window);
    if (this.scheduler.has(taskKey) || this.cached(object, window)) {return;}
    // Leave this Session's largest demand window (network window or whole small
    // file, with its native tee) and one output block admissible.
    const {networkWindowBytes, smallFileThresholdBytes} = this.windows.policy;
    const demand = windowScratchBytes(Math.max(networkWindowBytes, smallFileThresholdBytes));
    const release = this.credits.tryReserveScratch(windowScratchBytes(window.length), demand + BLOCK_BYTES);
    if (!release) {return;}
    const generation = object.state.generation;
    try {
      void this.scheduler.consume(taskKey, async (active, progress) => {
        try {
          await this.prepare(object, active);
          this.check(object); checkSignal(active);
          if (object.state.generation !== generation) {throw new StorageGenerationChanged();}
          return await this.acquire(object, window.firstBlock, active, window, release, progress);
        } catch (cause) {release(); throw this.report(object, cause);}
      }, () => {}, {signal, priority: "PREFETCH"}).catch(() => {
        // Physical failures already passed through report; ordinary speculative failures are optional.
      });
    } catch (cause) {release(); this.report(object, cause);}
  }
  private cached(object: BlockObject, window: FetchWindow): boolean {
    for (let n = 0; n < window.blockCount; n++) {
      if (!this.cache.has(this.key(object, window.firstBlock + n), Math.min(BLOCK_BYTES, window.length - n * BLOCK_BYTES))) {return false;}
    }
    return true;
  }
  private taskKey(object: BlockObject, index: number, window?: FetchWindow): string {
    const physical = window ? `${object.key}:${object.state.generation}:window:${window.start}:${window.length}` : this.key(object, index);
    return JSON.stringify([physical, "RANGE", object.source.etagPolicy, object.source.contentLengthPolicy]);
  }
  stopWork(reason = new ContentIOError("ABORTED")): void {
    this.controller.abort(reason); this.scheduler.close(reason);
  }
  close(reason = new ContentIOError("ABORTED")): void {
    this.stopWork(reason); this.cache.clear();
  }
  private async local(object: BlockObject, index: number, offset: number, destination: Uint8Array,
    guard: () => void, options: ReadOptions): Promise<boolean> {
    const release = await this.credits.reserve(2 * BLOCK_BYTES, "SCRATCH", options.signal);
    try {
      const bytes = await this.windows!.local(object, index, options.signal);
      this.check(object); checkSignal(options.signal); guard();
      if (!bytes) {return false;}
      this.cache.put(this.key(object, index), bytes); destination.set(bytes.subarray(offset, offset + destination.length));
      options.copied?.("PERSISTENT", destination.length); return true;
    } finally {release();}
  }
  private async acquire(object: BlockObject, index: number, signal: AbortSignal, window?: FetchWindow, reserved?: () => void,
    progress?: ReadProgress): Promise<BufferLease> {
    const generation = object.state.generation, key = this.key(object, index);
    const range = blockRange(object.source, index);
    // The native tee may retain a complete bounded response as well as the
    // output window. Reserve both before creating either response consumer.
    const release = reserved ?? await this.credits.reserve(window ? windowScratchBytes(window.length) : 3 * range.length, "SCRATCH", signal);
    try {
      this.check(object); checkSignal(signal);
      const cached = window ? null : this.cache.get(key), origins: ReadOrigin[] = [];
      const bytes = window ? await this.windows!.load(object, window, signal, origins, progress) : cached ?? await this.load(object, index, signal, progress);
      this.check(object); checkSignal(signal);
      if (object.state.generation !== generation) {throw new StorageGenerationChanged();}
      if (bytes.byteLength !== (window?.length ?? range.length)) {fail("LENGTH_MISMATCH");}
      if (window) {
        for (let n = 0; n < window.blockCount; n++) {this.cache.put(this.key(object, window.firstBlock + n), bytes.subarray(n * BLOCK_BYTES, (n + 1) * BLOCK_BYTES));}
      } else if (!cached) {this.cache.put(key, bytes);}
      return {bytes, release, start: window?.start, origins: cached ? ["MEMORY"] : origins};
    } catch (cause) {
      release(); throw this.report(object, cause);
    }
  }
  private report(object: BlockObject, cause: unknown): ContentIOError {
    const error = toContentIOError(cause);
    if (error.scope === "OBJECT") {object.state.revoked = true; this.cache.deletePrefix(`${object.key}:`);}
    if (error.scope === "SESSION") {this.close(error);}
    if (error.scope !== "REQUEST" && !this.reported.has(object)) {
      this.reported.add(object); this.failure(object, error);
    }
    return error;
  }
}
