import {ReadAccounting, type ReadOrigin} from "./read-accounting.js";
import {createRequiredSink,sinkOperation} from "./sink-operations.js";
import type {MaterializationReceiptV1, MaterializeRequestV1, MaterializeResultV1, MaterializeSinkV1} from "../../contracts/content-io/v1/content-io.js";
import {PersistentBlobSink, BlobReplayRequired} from "./blob-sink.js";
import {checkSignal, combineSignals, delay} from "./abort.js";
import {BlockPool, type BlockObject} from "./block-pool.js";
import {createContentHasher, hashBytes} from "./bounded-stream.js";
import {ContentIOError, fail} from "./errors.js";
import {MAX_FETCH_BYTES, RESUMABLE_BLOCK_THRESHOLD_BYTES} from "./fetch-policy.js";
import {KeyedGate, SerialGate} from "./gate.js";
import {fetchWholeStream} from "./http.js";
import {listenOnline, NetworkWait, transientNetworkError} from "./network-wait.js";
import {ContentProgress, type PreparationProgress} from "./progress.js";
import {BlobSink, BytesSink, type ResultSink} from "./sinks.js";
import {BLOCK_BYTES, integer} from "./source.js";
import {ContentStoreManager} from "./store/manager.js";
import {completeBacking, completedBacking} from "./store/complete.js";
import type {PersistentBacking} from "./store/backing.js";
/** A failed cached delivery must verify any replacement downloaded from the server. */
class CachedReplayRequired extends ContentIOError {constructor() {super("CACHE_UNAVAILABLE");}}
const CORE_ASSET_CONCURRENCY = 3;
const SMALL_PRELOAD_CONCURRENCY = 4;
export class ContentMaterializer {
  private readonly gate = new SerialGate();
  private readonly coreGate = new KeyedGate(CORE_ASSET_CONCURRENCY);
  private readonly smallSinkGate = new KeyedGate(SMALL_PRELOAD_CONCURRENCY);
  private readonly controller = new AbortController();
  private readonly network: NetworkWait;
  private readonly activeObjects = new Map<string, number>();
  private readonly waitingObjects = new Map<string, number>();
  private materializedBytes = 0;
  private readyBytes = 0;
  private readonly accounting = new ReadAccounting();
  private wholeRestartCount = 0;
  private readonly materializedBytesByKind = {BYTES: 0, BLOB: 0, SINK: 0};
  constructor(
    private readonly pool: BlockPool,
    private readonly store: ContentStoreManager,
    wait: typeof delay = delay,
    network?: NetworkWait,
    private readonly onObjectNetwork: (objectKey: string, waiting: boolean) => void = () => {},
  ) {
    this.network = network ?? new NetworkWait(undefined, {wait, online: listenOnline});
  }
  get stats() {
    const active = this.gate.stats.active + this.coreGate.stats.active + this.smallSinkGate.stats.active;
    const queued = this.gate.stats.queued + this.coreGate.stats.queued + this.smallSinkGate.stats.queued;
    return {active, queued, ...this.accounting.counts, readyBytes: this.readyBytes, materializedBytes: this.materializedBytes, materializedBytesByKind: {...this.materializedBytesByKind}, wholeRestartCount: this.wholeRestartCount};
  }
  /** Whether a materialization job is currently actively transferring this object. */
  demanding(objectKey: string): boolean {return this.activeObjects.has(objectKey);}
  /** Whether a materialization job for this object is currently paused in NetworkWait recovery. */
  networkWaiting(objectKey: string): boolean {return this.waitingObjects.has(objectKey);}
  close(): void {this.controller.abort();}
  async prepare(object: BlockObject, request: MaterializeRequestV1, signal?: AbortSignal,
    report: (progress: PreparationProgress) => void = () => {}, restart: () => Promise<void> = async () => {}): Promise<MaterializeResultV1> {
    this.pool.check(object); checkSignal(signal);
    if (!integer(request.maxBytes) || object.source.sizeBytes > request.maxBytes) {fail("BOUNDS");}
    const combined = combineSignals([this.controller.signal, ...(signal ? [signal] : [])]);
    const releaseStorageBudget = this.store.materializing();
    this.activeObjects.set(object.key, (this.activeObjects.get(object.key) ?? 0) + 1);
    let release: (() => void) | undefined;
    try {
      release = object.source.purpose === "CORE_ASSET" && (request.kind === "BYTES" || request.kind === "BLOB")
        ? await this.coreGate.acquire(object.key, combined.signal)
        : request.kind === "SINK" && object.source.sizeBytes <= MAX_FETCH_BYTES
          ? await this.smallSinkGate.acquire(object.key, combined.signal)
          : await this.gate.acquire(combined.signal);
      await this.store.prepare(object, combined.signal); this.pool.check(object); checkSignal(combined.signal);
      const progress = new ContentProgress(object.source.sizeBytes, () => this.store.stats.networkBytes, progress => {this.readyBytes = progress.readyBytes; report(progress);});
      progress.start();
      return await this.runWithRetries(object, request, combined.signal, progress, restart);
    } finally {
      release?.(); releaseStorageBudget(); combined.dispose();
      const count = (this.activeObjects.get(object.key) ?? 1) - 1;
      if (count <= 0) {this.activeObjects.delete(object.key);} else {this.activeObjects.set(object.key, count);}
    }
  }
  private async enterAndWait(objectKey: string, token: object, attempt: number, signal: AbortSignal): Promise<void> {
    const prev = this.waitingObjects.get(objectKey) ?? 0;
    if (attempt === 0) {
      this.waitingObjects.set(objectKey, prev + 1);
      if (prev === 0) {this.onObjectNetwork(objectKey, true);}
    }
    await this.network.wait(token, attempt, signal);
  }
  private leaveWait(objectKey: string, token: object, succeeded: boolean): void {
    const count = (this.waitingObjects.get(objectKey) ?? 1) - 1;
    if (count <= 0) {this.waitingObjects.delete(objectKey);} else {this.waitingObjects.set(objectKey, count);}
    this.network.leave(token, succeeded);
    if (succeeded && count <= 0) {this.onObjectNetwork(objectKey, false);}
  }
  private async runWithRetries(object: BlockObject, request: MaterializeRequestV1, signal: AbortSignal,
    progress: ContentProgress, restart: () => Promise<void>): Promise<MaterializeResultV1> {
    const token = {};
    let waited = false;
    let forceWhole = false;
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          const result = await this.runWithCacheRecovery(object, request, signal, progress, forceWhole);
          if (waited) {this.leaveWait(object.key, token, true); waited = false;}
          return result;
        } catch (error) {
          if (!forceWhole && this.canRestart(object, error)) {
            forceWhole = true;
            await restart(); checkSignal(signal); this.wholeRestartCount++; progress.restart();
            continue;
          }
          if (request.kind === "SINK" || signal.aborted || !transientNetworkError(error)) {throw error;}
          const waitAttempt = waited ? attempt : 0;
          waited = true;
          await this.enterAndWait(object.key, token, waitAttempt, signal);
          this.pool.check(object); checkSignal(signal);
        }
      }
    } finally {
      if (waited) {this.leaveWait(object.key, token, false);}
    }
  }
  private async runWithCacheRecovery(object: BlockObject, request: MaterializeRequestV1, signal: AbortSignal,
    progress: ContentProgress, forceWhole = false): Promise<MaterializeResultV1> {
    try {return await this.run(object, request, signal, progress, forceWhole ? "WHOLE" : undefined);}
    catch (error) {
      if (forceWhole || (!(error instanceof CachedReplayRequired) && (!(error instanceof BlobReplayRequired) || request.kind !== "BLOB"))) {throw error;}
      return await this.run(object, request, signal, progress, "BLOCKS");
    }
  }
  private async run(object: BlockObject, request: MaterializeRequestV1, signal: AbortSignal, progress: ContentProgress, recovery?: "BLOCKS" | "WHOLE"): Promise<MaterializeResultV1> {
    const verified = await this.validation(object, request, signal, recovery);
    const {completed, nativeBytesHash} = verified;
    const size = object.source.sizeBytes, sink = await this.sink(object,request,signal,!!recovery);
    const hash = completed || nativeBytesHash ? null : createContentHasher();
    let written = 0;
    const consume = async (chunk: Uint8Array<ArrayBuffer>) => {
      this.pool.check(object); checkSignal(signal); hash?.update(chunk);
      try {await (request.kind === "SINK" ? sinkOperation(()=>sink.write(written,chunk),signal) : sink.write(written,chunk));} catch (cause) {checkSignal(signal);if(request.kind!=="SINK"){throw cause;}throw new ContentIOError("WORKSPACE_UNAVAILABLE", {cause});}
      written += chunk.length; progress.position(written);
    };
    try {
      const referenced = completed !== null && sink instanceof PersistentBlobSink && await sink.adopt(completed);
      if (referenced) {written = size;}
      else {await this.readPrepared(object, signal, consume, verified, recovery);}
      this.pool.check(object); checkSignal(signal);
      if (written !== size) {fail("LENGTH_MISMATCH");}
      const receipt = completed ?? await this.firstReceipt(object, sink, hash, nativeBytesHash, signal);
      try {if (!referenced) {await (request.kind === "SINK" ? sinkOperation(()=>sink.commit(receipt),signal,20000) : sink.commit(receipt));}} catch (cause) {checkSignal(signal);if(request.kind!=="SINK"){throw cause;}throw new ContentIOError("WORKSPACE_UNAVAILABLE", {cause});}
      checkSignal(signal); const result = this.result(request, sink, receipt);
      this.materializedBytes += size; this.materializedBytesByKind[result.kind] += size; progress.complete(); return result;
    } catch (error) {
      await sinkOperation(()=>sink.abort(signal.aborted ? "CANCELLED" : this.canRestart(object,error) ? "RESTART" : "FAILED"),new AbortController().signal).catch(() => {});
      if (error instanceof ContentIOError && error.scope === "OBJECT") {object.state.revoked = true; this.pool.cache.deletePrefix(`${object.key}:`);}
      if (error instanceof ContentIOError && error.code === "CONTENT_IO_CHECKSUM_MISMATCH") {await this.store.quarantine(object);}
      throw error;
    } finally {hash?.destroy();}
  }
  private async validation(object: BlockObject, request: MaterializeRequestV1, signal: AbortSignal, recovery?: "BLOCKS" | "WHOLE") {
    const backing = recovery ? null : this.store.persistent(object);
    const completed = backing ? await completedBacking(backing, signal) : null;
    const nativeBytesHash = !completed && request.kind === "BYTES" && object.source.sizeBytes > 10 * 1024 * 1024;
    return {backing, completed, nativeBytesHash};
  }
  private async readPrepared(object: BlockObject, signal: AbortSignal, consume: (chunk: Uint8Array<ArrayBuffer>) => Promise<void>,
    verified: {backing: PersistentBacking | null | undefined; completed: MaterializationReceiptV1 | null}, recovery?: "BLOCKS" | "WHOLE") {
    if (verified.completed && verified.backing) {await this.blocks(object, signal, consume, verified.backing);}
    else if (recovery === "BLOCKS") {await this.blocks(object, signal, consume);}
    else {await this.acquire(object, signal, consume, recovery === "WHOLE");}
  }
  private async firstReceipt(object: BlockObject, sink: MaterializeSinkV1, hash: ReturnType<typeof createContentHasher> | null,
    nativeBytesHash: boolean, signal: AbortSignal): Promise<MaterializationReceiptV1> {
    const digest = nativeBytesHash ? await hashBytes((sink as BytesSink).viewForDigest()) : hash!.digest();
    checkSignal(signal);
    if (object.source.identity.kind === "FILE_SHA256" && digest !== object.source.identity.sha256) {fail("CHECKSUM_MISMATCH");}
    const receipt: MaterializationReceiptV1 = {objectKey: object.key, storageGeneration: this.store.persistent(object)?.generation ?? object.state.generation,
      sizeBytes: object.source.sizeBytes, localSha256: digest, assurance: object.source.identity.kind === "FILE_SHA256" ? "EXPECTED_SHA256" : "TRUSTED_IMMUTABLE_INDEX", pinnedEtag: object.state.pinnedEtag};
    await this.commitBacking(object, receipt, signal); return receipt;
  }
  private async sink(object: BlockObject, request: MaterializeRequestV1, signal: AbortSignal, recovery: boolean): Promise<MaterializeSinkV1> {
    if(request.kind === "SINK"){return await createRequiredSink(request.createSink,signal);}
    const size=object.source.sizeBytes, backing=this.store.persistent(object);
    if(request.kind === "BYTES"){return new BytesSink(size);}
    return !recovery && backing?.resources.data.file && size>0 ? new PersistentBlobSink(object,backing,this.store,this.pool.credits,signal) : new BlobSink(size);
  }
  private canRestart(object: BlockObject, error: unknown): boolean {
    return object.source.transport === "WHOLE_ALLOWED" && error instanceof ContentIOError && error.code === "CONTENT_IO_RANGE_UNSUPPORTED";
  }
  private async acquire(object: BlockObject, signal: AbortSignal, consume: (chunk: Uint8Array<ArrayBuffer>) => Promise<void>, forceWhole = false): Promise<void> {
    if (object.source.sizeBytes === 0) {return;}
    const backing = this.store.persistent(object);
    const current = backing ? await backing.resources.metadata.generation(backing.key, backing.generation) : undefined;
    const reusable = current?.state === "COMPLETE" || object.source.etagPolicy !== "NONE_FULL_SHA256" && (current?.committedBytes ?? 0) > 0;
    const resumableRange = object.source.etagPolicy !== "NONE_FULL_SHA256" &&
      (reusable || object.source.sizeBytes > RESUMABLE_BLOCK_THRESHOLD_BYTES);
    if (object.source.transport === "WHOLE_ALLOWED" && (forceWhole || !resumableRange)) {
      await this.acquireWhole(object, signal, consume);
      return;
    }
    await this.blocks(object, signal, consume);
  }
  private async acquireWhole(object: BlockObject, signal: AbortSignal, consume: (chunk: Uint8Array<ArrayBuffer>) => Promise<void>): Promise<void> {
    const token = {};
    let waited = false;
    try {
      for (let attempt = 0; ; attempt++) {
        let index = 0;
        try {
          await this.pool.scheduler.consume(`whole:${object.key}:${object.state.generation}`, async (active) => {
            const combined = combineSignals([signal, active]); let release: (() => void) | undefined;
            try {
              release = await this.pool.credits.reserve(2 * BLOCK_BYTES, "SCRATCH", combined.signal);
              for await (const bytes of fetchWholeStream(object.source, object.state, combined.signal, this.store.telemetry(object))) {
                await this.store.stage(object, index++, bytes, combined.signal); await consume(bytes);
              }
              return {bytes: new Uint8Array(0), release: () => {}};
            } finally {release?.(); combined.dispose();}
          }, () => {}, {signal, priority: "MATERIALIZE", whole: object.source.purpose !== "CORE_ASSET" && object.source.sizeBytes > MAX_FETCH_BYTES});
          if (waited) {this.leaveWait(object.key, token, true); waited = false;}
          return;
        } catch (error) {
          // Only retry inside acquireWhole before any byte reached the sink; mid-body
          // drops unwind to runWithRetries so the sink/hasher resets cleanly.
          if (index > 0 || signal.aborted || !transientNetworkError(error)) {throw error;}
          const waitAttempt = waited ? attempt : 0;
          waited = true;
          await this.enterAndWait(object.key, token, waitAttempt, signal);
          this.pool.check(object); checkSignal(signal);
        }
      }
    } finally {
      if (waited) {this.leaveWait(object.key, token, false);}
    }
  }
  private async blocks(object: BlockObject, signal: AbortSignal, consume: (chunk: Uint8Array<ArrayBuffer>) => Promise<void>, completed?: PersistentBacking) {
    const windowBlocks = MAX_FETCH_BYTES / BLOCK_BYTES;
    let hotWindowEnd = -1;
    for (let offset = 0; offset < object.source.sizeBytes; offset += BLOCK_BYTES) {
      const index = offset / BLOCK_BYTES, count = Math.min(BLOCK_BYTES, object.source.sizeBytes - offset);
      if (await this.consumeCachedBlock(object, index, count, hotWindowEnd, completed, signal, consume)) {continue;}
      const {bytes, origin} = await this.readBlockWithWait(object, index, count, signal);
      hotWindowEnd = (Math.floor(index / windowBlocks) + 1) * windowBlocks;
      const release = await this.pool.credits.reserve(2 * BLOCK_BYTES, "SCRATCH", signal);
      try {await consume(bytes); this.accounting.copied(origin, bytes.length);}
      finally {release();}
    }
  }
  private async consumeCachedBlock(object: BlockObject, index: number, count: number, hotWindowEnd: number,
    completed: PersistentBacking | undefined, signal: AbortSignal, consume: (chunk: Uint8Array<ArrayBuffer>) => Promise<void>): Promise<boolean> {
    const release = await this.pool.credits.reserve(2 * BLOCK_BYTES, "SCRATCH", signal);
    try {
      if (!completed && index < hotWindowEnd) {
        const memory = new Uint8Array(count);
        if (this.pool.cache.copyInto(this.pool.key(object, index), 0, memory)) {
          await consume(memory); this.accounting.copied("MEMORY", memory.length); return true;
        }
      }
      const cached = await this.store.local(object, index, signal, true);
      if (completed && (!cached || this.store.persistent(object) !== completed)) {throw new CachedReplayRequired();}
      if (cached) {await consume(cached); this.accounting.copied("PERSISTENT", cached.length); return true;}
      return false;
    } finally {release();}
  }
  private async readBlockWithWait(object: BlockObject, index: number, count: number, signal: AbortSignal):
    Promise<{bytes: Uint8Array<ArrayBuffer>; origin: ReadOrigin}> {
    const token = {};
    let waited = false;
    try {
      for (let attempt = 0; ; attempt++) {
        this.pool.check(object); checkSignal(signal);
        const release = await this.pool.credits.reserve(2 * BLOCK_BYTES, "SCRATCH", signal);
        try {
          const bytes = new Uint8Array(count); let origin: ReadOrigin = "NETWORK";
          await this.pool.copy(object, index, 0, bytes, () => this.pool.check(object),
            {signal, priority: "MATERIALIZE", copied: value => {origin = value;}});
          if (waited) {this.leaveWait(object.key, token, true); waited = false;}
          return {bytes, origin};
        } catch (error) {
          if (signal.aborted || !transientNetworkError(error)) {throw error;}
        } finally {release();}
        const waitAttempt = waited ? attempt : 0;
        waited = true;
        await this.enterAndWait(object.key, token, waitAttempt, signal);
      }
    } finally {
      if (waited) {this.leaveWait(object.key, token, false);}
    }
  }
  private async commitBacking(object: BlockObject, receipt: MaterializationReceiptV1, signal: AbortSignal): Promise<void> {
    const backing = this.store.persistent(object); if (!backing) {return;}
    try {await completeBacking(backing, receipt, this.pool.credits, signal);} catch (error) {
      checkSignal(signal); if (error instanceof ContentIOError && error.scope === "OBJECT") {throw error;}
    }
  }
  private result(request: MaterializeRequestV1, sink: MaterializeSinkV1, receipt: MaterializationReceiptV1): MaterializeResultV1 {
    if (request.kind === "SINK") {return {kind: "SINK", receipt};}
    const result = (sink as ResultSink).result();
    if (request.kind === "BYTES") {return {kind: "BYTES", bytes: result as Uint8Array, receipt};}
    return {kind: "BLOB", blob: result as Blob, receipt, release: sink instanceof PersistentBlobSink ? () => sink.release() : async () => {}};
  }
}
