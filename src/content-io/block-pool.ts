import type {ReadOptions, ReadOrigin} from "./read-accounting.js";
import type {ContentSourceV1} from "../../contracts/content-io/v1/content-io.js";
import {abortable, checkSignal} from "./abort.js";
import {AdaptiveWindowTracker} from "./adaptive-window.js";
import {BufferCredits} from "./credits.js";
import {ContentIOError, fail, toContentIOError} from "./errors.js";
import {blockRange, fetchRangeBlock, type ContentObjectState} from "./http.js";
import {MAX_FETCH_BYTES, RESUMABLE_BLOCK_THRESHOLD_BYTES, fetchWindow, windowScratchBytes, type FetchPolicy, type FetchWindow} from "./fetch-policy.js";
import {BLOCK_BYTES} from "./source.js";
import {ByteLRU} from "./lru.js";
import {BlockScheduler, type ReadProgress} from "./scheduler.js";
export type BlockObject = {key: string; source: ContentSourceV1; state: ContentObjectState};
class StorageGenerationChanged extends ContentIOError {constructor(){super("CACHE_UNAVAILABLE");}}
type BufferLease = {start?: number; origins?: ReadOrigin[]; bytes: Uint8Array<ArrayBuffer>; release: () => void};
type ActiveBlockTask = {taskKey: string; window: FetchWindow};
export type WindowSource = {policy: FetchPolicy; hasLocal?: (object: BlockObject, index: number) => boolean;
  prepareEvict?: (keys: readonly string[], read: (key: string) => Uint8Array<ArrayBuffer> | null) => readonly string[];
  hasPendingEvict?: (keys: readonly string[]) => boolean;
  beforeEvict?: (keys: readonly string[], signal?: AbortSignal) => Promise<void>;
  local: (object: BlockObject, index: number, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer> | null>;
  localMany?: (object: BlockObject, indices: readonly number[], signal?: AbortSignal) => Promise<Map<number, Uint8Array<ArrayBuffer>>>;
  load: (object: BlockObject, window: FetchWindow, signal: AbortSignal, origins?: ReadOrigin[], progress?: ReadProgress) => Promise<Uint8Array<ArrayBuffer>>};
export type BlockLoader = (object: BlockObject, index: number, signal: AbortSignal, progress?: ReadProgress) => Promise<Uint8Array<ArrayBuffer>>;
/** One pool per Session. Consumers only receive copies, never LRU or network backings. */
export class BlockPool {
  readonly credits = new BufferCredits();
  readonly cache: ByteLRU;
  readonly scheduler = new BlockScheduler<BufferLease>((lease) => lease.release());
  private readonly adaptive = new AdaptiveWindowTracker();
  private readonly activeBlockTasks = new Map<string, ActiveBlockTask>();
  private readonly activeLocal = new Map<string, Promise<void>>();
  private readonly reported = new WeakSet<BlockObject>();
  private readonly controller = new AbortController();
  private readonly demand = new Map<string, number>();
  constructor(l1Bytes = 0, private readonly load: BlockLoader = (object, index, signal, progress) =>
    fetchRangeBlock(object.source, object.state, index, signal, 15000, {progress}),
    private readonly failure: (object: BlockObject, error: ContentIOError) => void = () => {},
    private readonly prepare: (object: BlockObject, signal?: AbortSignal) => Promise<void> = async () => {}, private readonly windows?: WindowSource,
    private readonly now: () => number = () => performance.now()) {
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
    const trackSequential = Boolean(this.windows) && options.priority !== "MATERIALIZE";
    if (this.cache.copyInto(this.key(object, index), offset, destination)) {
      if (trackSequential) {this.adaptive.recordTouch(this.genKey(object), index, this.windows!.policy.networkWindowBytes / BLOCK_BYTES);}
      options.copied?.("MEMORY", length); return;
    }
    const existingBeforeLocal = this.windows ? this.findActiveTask(object, index) : undefined;
    // Join an existing physical request before local I/O can delay promotion or cancellation ownership.
    if (!existingBeforeLocal && this.shouldCheckLocal(object, index) &&
      await this.local(object, index, offset, destination, guard, options, trackSequential)) {
      return;
    }
    const {window, taskKey} = this.selectDemandWindow(object, index, options.priority);
    await this.scheduler.consume(taskKey, (signal, progress) => this.acquire(object, index, signal, window, undefined, progress, taskKey), (lease) => {
      this.check(object); checkSignal(options.signal); guard();
      if (object.state.generation !== generation) {throw new StorageGenerationChanged();}
      if (destination.byteLength !== length || offset < 0 || length > range.length - offset) {fail("BOUNDS");}
      const start = range.start + offset - (lease.start ?? range.start);
      destination.set(lease.bytes.subarray(start, start + length));
      options.copied?.(lease.origins?.[Math.floor(start / BLOCK_BYTES)] ?? "NETWORK", length);
    }, {...options, whole: (window?.wholeFile && window.length > MAX_FETCH_BYTES) || options.whole});
  }
  private selectDemandWindow(object: BlockObject, index: number, priority?: ReadOptions["priority"]): {window?: FetchWindow; taskKey: string} {
    if (!this.windows) {return {taskKey: this.taskKey(object, index, undefined)};}
    const active = this.findActiveTask(object, index);
    if (active) {
      if (priority !== "MATERIALIZE") {
        this.adaptive.recordTouch(this.genKey(object), index, this.windows.policy.networkWindowBytes / BLOCK_BYTES, active.window);
      }
      return active;
    }
    const window = priority === "MATERIALIZE"
      ? fetchWindow(object.source.sizeBytes, index, {
        smallFileThresholdBytes: Math.min(this.windows.policy.smallFileThresholdBytes, RESUMABLE_BLOCK_THRESHOLD_BYTES),
        networkWindowBytes: Math.min(MAX_FETCH_BYTES, this.adaptive.maxFetchBytes),
      })
      : this.adaptive.planDemand(this.genKey(object), object.source.sizeBytes, index, this.windows.policy, block => this.blockUnavailable(object, block));
    const taskKey = this.taskKey(object, index, window);
    this.registerWindowBlocks(object, taskKey, window);
    return {window, taskKey};
  }
  /** Internal demand notification; callers never wait for speculative work. */
  prefetchAfter(object: BlockObject, index: number, signal: AbortSignal, readEnd?: number): void {
    if (!this.windows || signal.aborted || this.controller.signal.aborted || object.state.revoked) {return;}
    const effectiveEnd = readEnd ?? Math.min(object.source.sizeBytes, (index + 1) * BLOCK_BYTES);
    const window = this.adaptive.planPrefetch(this.genKey(object), object.source.sizeBytes, index, this.windows.policy, effectiveEnd,
      block => this.blockUnavailable(object, block));
    if (!window || !this.scheduler.canPrefetch) {return;}
    const taskKey = this.taskKey(object, window.firstBlock, window);
    if (this.scheduler.has(taskKey) || this.findActiveTask(object, window.firstBlock) || this.cached(object, window)) {return;}
    // Leave this Session's largest Range demand window (adaptive/configured network
    // window, with its native tee) and one output block admissible.
    const {networkWindowBytes} = this.windows.policy;
    const demand = windowScratchBytes(Math.max(window.length, networkWindowBytes));
    const release = this.credits.tryReserveScratch(windowScratchBytes(window.length), demand + BLOCK_BYTES);
    if (!release) {return;}
    const generation = object.state.generation;
    this.registerWindowBlocks(object, taskKey, window);
    this.adaptive.recordPrefetch(this.genKey(object), index, window);
    try {
      void this.scheduler.consume(taskKey, async (active, progress) => {
        try {
          await this.prepare(object, active);
          this.check(object); checkSignal(active);
          if (object.state.generation !== generation) {throw new StorageGenerationChanged();}
          return await this.acquire(object, window.firstBlock, active, window, release, progress, taskKey);
        } catch (cause) {this.unregisterWindowBlocks(object, taskKey, window); release(); throw this.report(object, cause);}
      }, () => {}, {signal, priority: "PREFETCH"}).catch(() => {
        // Physical failures already passed through report; ordinary speculative failures are optional.
      });
    } catch (cause) {this.unregisterWindowBlocks(object, taskKey, window); release(); this.report(object, cause);}
  }
  private genKey(object: BlockObject): string {return `${object.key}:${object.state.generation}`;}
  private shouldCheckLocal(object: BlockObject, index: number): boolean {
    return Boolean(this.windows) && this.windows!.hasLocal?.(object, index) !== false;
  }
  private findActiveTask(object: BlockObject, index: number): ActiveBlockTask | undefined {
    const key = this.key(object, index);
    const active = this.activeBlockTasks.get(key);
    if (!active) {return undefined;}
    if (!this.scheduler.has(active.taskKey)) {this.activeBlockTasks.delete(key); return undefined;}
    return active;
  }
  private registerWindowBlocks(object: BlockObject, taskKey: string, window: FetchWindow): void {
    for (let n = 0; n < window.blockCount; n++) {
      this.activeBlockTasks.set(this.key(object, window.firstBlock + n), {taskKey, window});
    }
  }
  private unregisterWindowBlocks(object: BlockObject, taskKey?: string, window?: FetchWindow): void {
    if (!taskKey || !window) {return;}
    for (let n = 0; n < window.blockCount; n++) {
      const key = this.key(object, window.firstBlock + n);
      if (this.activeBlockTasks.get(key)?.taskKey === taskKey) {this.activeBlockTasks.delete(key);}
    }
  }
  private blockUnavailable(object: BlockObject, index: number): boolean {
    const length = Math.min(BLOCK_BYTES, object.source.sizeBytes - index * BLOCK_BYTES);
    return this.cache.has(this.key(object, index), length) || Boolean(this.findActiveTask(object, index));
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
    this.stopWork(reason); this.cache.clear(); this.activeBlockTasks.clear(); this.activeLocal.clear(); this.adaptive.clear();
  }
  private planLocalIndices(object: BlockObject, index: number, trackSequential: boolean): number[] {
    if (!trackSequential || !this.windows?.localMany) {return [index];}
    const maxBlocks = Math.min(8, Math.max(1, Math.floor(this.cache.budgetBytes / (4 * BLOCK_BYTES))));
    return this.adaptive.planLocalBatch(this.genKey(object), object.source.sizeBytes, index, maxBlocks, block => {
      const len = Math.min(BLOCK_BYTES, object.source.sizeBytes - block * BLOCK_BYTES);
      const blockKey = this.key(object, block);
      return this.shouldCheckLocal(object, block) && !this.cache.has(blockKey, len) &&
        !this.findActiveTask(object, block) && !this.activeLocal.has(blockKey);
    });
  }
  private async local(object: BlockObject, index: number, offset: number, destination: Uint8Array,
    guard: () => void, options: ReadOptions, trackSequential: boolean): Promise<boolean> {
    const primaryKey = this.key(object, index);
    const pending = this.activeLocal.get(primaryKey);
    if (pending) {
      await abortable(pending, options.signal).catch(() => {});
      this.check(object); checkSignal(options.signal); guard();
      if (this.cache.copyInto(primaryKey, offset, destination)) {
        if (trackSequential) {this.adaptive.recordTouch(this.genKey(object), index, this.windows!.policy.networkWindowBytes / BLOCK_BYTES);}
        options.copied?.("PERSISTENT", destination.length); return true;
      }
    }
    const indices = this.planLocalIndices(object, index, trackSequential);
    if (indices.length > 1 && this.windows!.localMany) {
      const release = this.credits.tryReserveScratch((indices.length + 1) * BLOCK_BYTES, 2 * BLOCK_BYTES);
      if (release) {
        return this.localBatch(object, index, indices, offset, destination, guard, options, trackSequential, release);
      }
    }
    return this.localSingle(object, index, offset, destination, guard, options, trackSequential);
  }
  private async localSingle(object: BlockObject, index: number, offset: number, destination: Uint8Array,
    guard: () => void, options: ReadOptions, trackSequential: boolean): Promise<boolean> {
    const release = await this.credits.reserve(2 * BLOCK_BYTES, "SCRATCH", options.signal);
    try {
      const bytes = await this.windows!.local(object, index, options.signal);
      this.check(object); checkSignal(options.signal); guard();
      if (!bytes) {return false;}
      const blockKey = this.key(object, index);
      const incoming = this.cache.has(blockKey, bytes.length) ? 0 : bytes.length;
      await this.flushEvictingLocal(new Set([blockKey]), incoming, guard, options, object);
      this.cache.put(blockKey, bytes); destination.set(bytes.subarray(offset, offset + destination.length));
      if (trackSequential) {this.adaptive.recordTouch(this.genKey(object), index, this.windows!.policy.networkWindowBytes / BLOCK_BYTES);}
      options.copied?.("PERSISTENT", destination.length); return true;
    } finally {release();}
  }
  private async localBatch(object: BlockObject, index: number, indices: readonly number[], offset: number,
    destination: Uint8Array, guard: () => void, options: ReadOptions, trackSequential: boolean, release: () => void): Promise<boolean> {
    let finish!: () => void;
    const done = new Promise<void>(resolve => {finish = resolve;});
    const keys = indices.map(block => this.key(object, block));
    for (const blockKey of keys) {this.activeLocal.set(blockKey, done);}
    try {
      const found = await this.windows!.localMany!(object, indices, options.signal);
      this.check(object); checkSignal(options.signal); guard();
      if (found.size > 0) {
        await this.cacheLocalBatch(object, found, guard, options);
      }
      const primary = found.get(index);
      if (!primary) {return false;}
      destination.set(primary.subarray(offset, offset + destination.length));
      if (trackSequential) {
        this.recordLocalBatchTouch(object, index, found);
      }
      options.copied?.("PERSISTENT", destination.length); return true;
    } finally {
      for (const blockKey of keys) {
        if (this.activeLocal.get(blockKey) === done) {this.activeLocal.delete(blockKey);}
      }
      finish();
      release();
    }
  }
  private async cacheLocalBatch(object: BlockObject, found: ReadonlyMap<number, Uint8Array<ArrayBuffer>>,
    guard: () => void, options: ReadOptions): Promise<void> {
    const exclude = new Set<string>();
    let incoming = 0;
    for (const [block, bytes] of found) {
      const blockKey = this.key(object, block);
      exclude.add(blockKey);
      if (!this.cache.has(blockKey, bytes.length)) {incoming += bytes.length;}
    }
    await this.flushEvictingLocal(exclude, incoming, guard, options, object);
    for (const [block, bytes] of found) {
      this.cache.put(this.key(object, block), bytes);
    }
  }
  private recordLocalBatchTouch(object: BlockObject, index: number, found: ReadonlyMap<number, Uint8Array<ArrayBuffer>>): void {
    let blockCount = 1;
    while (found.has(index + blockCount)) {blockCount++;}
    const start = index * BLOCK_BYTES;
    const length = Math.min(blockCount * BLOCK_BYTES, object.source.sizeBytes - start);
    this.adaptive.recordTouch(this.genKey(object), index, this.windows!.policy.networkWindowBytes / BLOCK_BYTES,
      {start, length, firstBlock: index, blockCount, wholeFile: false});
  }
  private async flushEvictingLocal(exclude: ReadonlySet<string>, incomingBytes: number, guard: () => void,
    options: ReadOptions, object: BlockObject): Promise<void> {
    if (incomingBytes <= 0) {return;}
    for (;;) {
      const evicting = this.cache.peekEvictions(incomingBytes, exclude);
      if (evicting.length === 0) {return;}
      if (this.windows?.prepareEvict) {
        const mustWait = this.windows.prepareEvict(evicting, key => this.cache.peek(key));
        if (mustWait.length === 0 || !this.windows.beforeEvict) {return;}
        await this.windows.beforeEvict(mustWait, options.signal);
      } else if (this.windows?.beforeEvict && this.windows.hasPendingEvict) {
        if (!this.windows.hasPendingEvict(evicting)) {return;}
        await this.windows.beforeEvict(evicting, options.signal);
      } else {return;}
      this.check(object); checkSignal(options.signal); guard();
    }
  }
  private async acquire(object: BlockObject, index: number, signal: AbortSignal, window?: FetchWindow, reserved?: () => void,
    progress?: ReadProgress, taskKey?: string): Promise<BufferLease> {
    const generation = object.state.generation, key = this.key(object, index);
    const range = blockRange(object.source, index);
    // The native tee may retain a complete bounded response as well as the
    // output window. Reserve both before creating either response consumer.
    const release = reserved ?? await this.credits.reserve(window ? windowScratchBytes(window.length) : 3 * range.length, "SCRATCH", signal);
    try {
      this.check(object); checkSignal(signal);
      const cached = window ? null : this.cache.get(key), origins: ReadOrigin[] = [];
      const startedAt = window ? this.now() : 0;
      const bytes = window ? await this.windows!.load(object, window, signal, origins, progress) : cached ?? await this.load(object, index, signal, progress);
      if (window) {this.recordWindowTransfer(bytes.byteLength, origins, this.now() - startedAt);}
      this.check(object); checkSignal(signal);
      if (object.state.generation !== generation) {throw new StorageGenerationChanged();}
      if (bytes.byteLength !== (window?.length ?? range.length)) {fail("LENGTH_MISMATCH");}
      this.storeAcquiredBlocks(object, key, bytes, window, Boolean(cached));
      return {bytes, release, start: window?.start, origins: cached ? ["MEMORY"] : origins};
    } catch (cause) {
      release(); throw this.report(object, cause);
    } finally {
      this.unregisterWindowBlocks(object, taskKey, window);
    }
  }
  private recordWindowTransfer(totalBytes: number, origins: readonly ReadOrigin[], durationMs: number): void {
    if (durationMs <= 0 || totalBytes <= 0) {return;}
    const networkBytes = origins.length === 0
      ? totalBytes
      : origins.reduce((sum, origin, n) => sum + (origin === "NETWORK" ? Math.min(BLOCK_BYTES, totalBytes - n * BLOCK_BYTES) : 0), 0);
    if (networkBytes > 0) {this.adaptive.recordTransfer(networkBytes, durationMs);}
  }
  private storeAcquiredBlocks(object: BlockObject, key: string, bytes: Uint8Array<ArrayBuffer>, window: FetchWindow | undefined, cached: boolean): void {
    if (window) {
      for (let n = 0; n < window.blockCount; n++) {
        const blockKey = this.key(object, window.firstBlock + n);
        const slice = bytes.subarray(n * BLOCK_BYTES, (n + 1) * BLOCK_BYTES);
        if (!this.cache.has(blockKey, slice.length)) {this.cache.put(blockKey, slice);}
      }
    } else if (!cached) {this.cache.put(key, bytes);}
  }
  private report(object: BlockObject, cause: unknown): ContentIOError {
    const error = toContentIOError(cause);
    if (error.scope === "OBJECT") {
      object.state.revoked = true;
      const prefix = `${object.key}:`;
      this.cache.deletePrefix(prefix);
      this.adaptive.deletePrefix(prefix);
      for (const key of this.activeBlockTasks.keys()) {
        if (key.startsWith(prefix)) {this.activeBlockTasks.delete(key);}
      }
      for (const key of this.activeLocal.keys()) {
        if (key.startsWith(prefix)) {this.activeLocal.delete(key);}
      }
    }
    if (error.scope === "SESSION") {this.close(error);}
    if (error.scope !== "REQUEST" && !this.reported.has(object)) {
      this.reported.add(object); this.failure(object, error);
    }
    return error;
  }
}
