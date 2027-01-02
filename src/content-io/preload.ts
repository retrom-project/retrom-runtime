import type {ContentSourceV1} from "../../contracts/content-io/v1/content-io.js";
import {abortable, checkSignal, requestScope} from "./abort.js";
import {BlockPool, type BlockObject} from "./block-pool.js";
import {fail} from "./errors.js";
import {ContentMaterializer} from "./materializer.js";
import {NetworkWait, transientNetworkError, type ContentNetworkState} from "./network-wait.js";
import {contentObjectKey, validateSource, type SourceContext} from "./source.js";
import {ContentStoreManager} from "./store/manager.js";
import type {PersistentBacking} from "./store/backing.js";
import {completeBacking, completedBacking} from "./store/complete.js";
import {WindowLoader} from "./window-loader.js";
import {DEFAULT_FETCH_POLICY, MAX_FETCH_BYTES} from "./fetch-policy.js";

const SMALL_FILE_CONCURRENCY = 4;

/** Preparation owns cache leases until the game exits, including files not opened by the core yet. */
export class ContentPreloader {
  private readonly controller = new AbortController();
  private readonly pool: BlockPool;
  private readonly store: ContentStoreManager;
  private readonly materializer: ContentMaterializer;
  private readonly network: NetworkWait;
  private readonly reachabilityTokens = new Map<string, object>();
  private completedCacheBytes = 0;
  private started = false;

  constructor(private readonly context: SourceContext, onNetwork: (state: ContentNetworkState) => void = () => {},
    network?: NetworkWait) {
    this.network = network ?? new NetworkWait(onNetwork);
    this.pool = new BlockPool(0, (object, index, signal) => this.store.read(object, index, signal),
      undefined, (object, signal) => this.store.prepare(object, signal), {
        policy: DEFAULT_FETCH_POLICY,
        local: (object, index, signal) => this.store.local(object, index, signal ?? this.controller.signal),
        load: (object, window, signal, origins, progress) => windows.load(object, window, signal, origins, progress),
      });
    // Required persistence waits for bounded disk work; optional demand caching keeps its fast fallback.
    this.store = new ContentStoreManager(context.storageOrigin, this.pool.credits, undefined, undefined, "REQUIRED");
    this.store.reachability = (objectKey, reachable) => {
      if (!reachable) {
        if (!this.reachabilityTokens.has(objectKey)) {
          const token = {};
          this.reachabilityTokens.set(objectKey, token);
          this.network.enter(token);
        }
      } else if (!this.materializer.networkWaiting(objectKey)) {
        const token = this.reachabilityTokens.get(objectKey);
        if (token) {this.reachabilityTokens.delete(objectKey); this.network.leave(token, true);}
      }
    };
    const windows = new WindowLoader(this.store, this.pool.cache, (object, index) => this.pool.key(object, index));
    this.materializer = new ContentMaterializer(this.pool, this.store, undefined, this.network, (objectKey, waiting) => {
      if (!waiting) {
        const token = this.reachabilityTokens.get(objectKey);
        if (token) {this.reachabilityTokens.delete(objectKey); this.network.leave(token, true);}
      }
    });
  }

  async prepare(inputs: readonly ContentSourceV1[], report: (loaded: number, total: number) => void): Promise<void> {
    checkSignal(this.controller.signal);
    if (this.started || inputs.length > 100_000) {fail("SOURCE_INVALID");}
    this.started = true;
    const sources = new Map<string, ContentSourceV1>();
    for (const input of inputs) {
      const source = validateSource(input, this.context);
      sources.set(contentObjectKey(source, this.context.storageOrigin), source);
    }
    const total = [...sources.values()].reduce((sum, source) => sum + source.sizeBytes, 0);
    if (!Number.isSafeInteger(total)) {fail("BOUNDS");}
    let completed = 0;
    let reported = 0;
    const inFlight = new Map<string, number>();
    const emitProgress = () => {
      let activeBytes = 0;
      for (const value of inFlight.values()) {activeBytes += value;}
      const next = Math.min(total, Math.max(reported, completed + activeBytes));
      reported = next;
      report(next, total);
    };
    report(0, total);
    const small: Array<[string, ContentSourceV1]> = [];
    const large: Array<[string, ContentSourceV1]> = [];
    for (const entry of sources) {
      if (entry[1].sizeBytes <= MAX_FETCH_BYTES) {small.push(entry);} else {large.push(entry);}
    }
    const runEntry = async ([key, source]: [string, ContentSourceV1]) => {
      const object: BlockObject = {key, source, state: {generation: crypto.randomUUID(), pinnedEtag: null, revoked: false}};
      inFlight.set(key, 0);
      try {
        await this.prepareFile(object, ready => {
          inFlight.set(key, Math.min(source.sizeBytes, Math.max(0, ready)));
          emitProgress();
        });
      } finally {
        inFlight.delete(key);
      }
      completed += source.sizeBytes;
      emitProgress();
    };
    if (small.length > 0) {
      let cursor = 0;
      const workerCount = Math.min(SMALL_FILE_CONCURRENCY, small.length);
      await Promise.all(Array.from({length: workerCount}, async () => {
        while (cursor < small.length) {
          checkSignal(this.controller.signal);
          const entry = small[cursor++]!;
          await runEntry(entry);
        }
      }));
    }
    for (const entry of large) {
      checkSignal(this.controller.signal);
      await runEntry(entry);
    }
    // Release download buffers, but retain the store and its leases for the whole mounted runtime.
    this.materializer.close();
    this.pool.close();
  }

  get stats() {
    const s = this.store.stats;
    return {
      networkBytes: s.networkBytes,
      cacheHitBytes: s.cacheBytes + this.completedCacheBytes,
      requests: s.rangeRequests + s.wholeRequests + s.headRequests,
      retries: s.retries,
    };
  }

  close(): void {
    this.controller.abort();
    this.materializer.close();
    this.pool.close();
    this.store.close();
  }

  private async backingPresent(backing: PersistentBacking, complete: boolean, sizeBytes: number, signal: AbortSignal): Promise<boolean> {
    const data = backing.resources.data;
    if (complete) {
      if (typeof data.present !== "function") {return true;}
      const scope = requestScope(signal, backing.operationTimeoutMs);
      try {return await abortable(data.present(backing.key, backing.generation, sizeBytes), scope.signal);}
      finally {scope.dispose();}
    }
    if (backing.backing.generation.committedBytes <= 0 || typeof data.file !== "function") {return true;}
    const scope = requestScope(signal, backing.operationTimeoutMs);
    try {
      await abortable(data.file(backing.key, backing.generation), scope.signal);
      return true;
    } catch (error) {
      checkSignal(signal);
      if (error instanceof DOMException && error.name === "NotFoundError") {return false;}
      throw error;
    } finally {scope.dispose();}
  }

  private async prepareFile(object: BlockObject, report: (ready: number) => void) {
    const signal = this.controller.signal;
    await this.store.prepare(object, signal);
    let backing = this.store.persistent(object);
    if (!backing) {fail("CACHE_UNAVAILABLE");}
    const completed = await completedBacking(backing, signal);
    if (!await this.backingPresent(backing, Boolean(completed), object.source.sizeBytes, signal)) {
      await this.store.quarantineGeneration(object, backing, signal);
      object.state.pinnedEtag = null;
      await this.store.prepare(object, signal);
      backing = this.store.persistent(object);
      if (!backing) {fail("CACHE_UNAVAILABLE");}
    } else if (completed) {
      this.completedCacheBytes += object.source.sizeBytes;
      report(object.source.sizeBytes);
      return;
    }
    const token = {};
    let waited = false;
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          await this.materializer.prepare(object, {
            kind: "SINK", maxBytes: object.source.sizeBytes,
            createSink: async () => ({
              write: async () => {if (!this.store.persistent(object)) {fail("CACHE_UNAVAILABLE");}},
              abort: async () => {},
              commit: async receipt => {
                const backing = this.store.persistent(object);
                if (!backing || !await completeBacking(backing, receipt, this.pool.credits, signal)) {fail("CACHE_UNAVAILABLE");}
                checkSignal(signal);
              },
            }),
          }, signal, progress => report(progress.readyBytes));
          if (waited) {this.network.leave(token, true); waited = false;}
          return;
        } catch (error) {
          if (signal.aborted || !transientNetworkError(error)) {throw error;}
          const waitAttempt = waited ? attempt : 0;
          waited = true;
          await this.network.wait(token, waitAttempt, signal);
        }
      }
    } finally {
      if (waited) {this.network.leave(token, false);}
    }
  }
}
