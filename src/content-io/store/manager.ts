import {abortable, checkSignal, combineSignals, requestScope} from "../abort.js";
import type {BlockObject} from "../block-pool.js";
import {BufferCredits} from "../credits.js";
import {ContentIOError} from "../errors.js";
import {fetchRangeBlock, type HttpDependencies} from "../http.js";
import {GenerationQuarantinedError, PersistentBacking, type BatchBlockSource} from "./backing.js";
import type {BlockReceipt} from "./types.js";
import {ContentGC} from "./gc.js";
import {OptionalWriteQueue, type OptionalBatchItem, type PendingOptionalItem} from "./optional-writes.js";
import {StoreSelector, type PersistentResources} from "./selector.js";
type CacheOperation = "CACHE_PROBE" | "CACHE_READ" | "CACHE_WRITE";
type Binding = {backing: PersistentBacking; release: () => void};
export class ContentStoreManager {
  private readonly selector: StoreSelector;
  private readonly controller = new AbortController();
  private readonly preparing = new Map<string, Promise<Binding | null>>();
  private readonly bindings = new Map<string, Binding>();
  private readonly writes = new Set<Promise<void>>();
  private readonly optionalWrites: OptionalWriteQueue;
  private readonly useLeases = new Set<() => void>();
  private peakLeases = 0;
  private degraded = false;
  private readonly failedBackends=new Set<string>();
  private readonly retired=new Map<string,Binding[]>();
  private readonly rebindKeys=new Set<string>();
  private epoch=0;
  private switched=false;
  private addedBytes=0;
  private readonly collectors=new Map<PersistentResources,ContentGC>();
  private corruptBlocks = 0;
  private networkBytes = 0;
  private cacheBytes = 0;
  private rangeRequests = 0;
  private wholeRequests = 0;
  private retries = 0;
  private materializations = 0;
  readonly requirement: "OPTIONAL" | "REQUIRED";
  private readonly baseTimeoutMs: number;
  get operationTimeoutMs() {return this.materializations ? Math.max(5000, this.baseTimeoutMs) : this.baseTimeoutMs;}
  /** Whether a materialization job is active and expects synchronous block persistence. */
  get isMaterializing(): boolean {return this.materializations > 0;}
  /** Slow disk preparation must not discard completed files; ordinary reads retain fast fallback. */
  materializing(): () => void {
    this.materializations++; let released = false;
    return () => {if (!released) {released = true; this.materializations--;}};
  }
  readonly httpTelemetry: Pick<HttpDependencies, "consumed" | "dispatched"> = {
    consumed: (bytes) => this.countNetwork(bytes),
    dispatched: (kind, retry) => {
      if (kind === "RANGE") {this.rangeRequests++;} else {this.wholeRequests++;}
      if (retry) {this.retries++;}
    },
  };
  /** Receives each object's network reachability from its range and window requests. */
  reachability: (objectKey: string, reachable: boolean) => void = () => {};
  telemetry(object: BlockObject): Pick<HttpDependencies, "consumed" | "dispatched" | "reachable"> {
    return {...this.httpTelemetry, reachable: reachable => this.reachability(object.key, reachable)};
  }
  constructor(origin: string, private readonly credits: BufferCredits, backendReady: (backend: string) => void = () => {},
    private readonly diagnostic: (error: ContentIOError, operation: CacheOperation) => void = () => {},
    requirement: "OPTIONAL" | "REQUIRED" = "OPTIONAL") {
    this.requirement = requirement;
    this.baseTimeoutMs = requirement === "REQUIRED" ? 5000 : 500;
    this.selector = new StoreSelector(origin, backendReady, () => this.operationTimeoutMs);
    this.optionalWrites = new OptionalWriteQueue(
      credits,
      this.controller.signal,
      () => !this.degraded,
      (object, chunk) => this.flushOptionalChunk(object, chunk),
    );
  }
  get stats() {return {leases: this.useLeases.size, peakLeases: this.peakLeases, optionalWrites: this.writes.size + this.optionalWrites.pendingCount, degraded: this.degraded, networkBytes: this.networkBytes, cacheBytes: this.cacheBytes, rangeRequests: this.rangeRequests, wholeRequests: this.wholeRequests, headRequests: 0, retries: this.retries, cacheDegrades: this.failedBackends.size, corruptBlocks: this.corruptBlocks};}
  async prepare(object: BlockObject, signal?: AbortSignal): Promise<void> {
    checkSignal(this.controller.signal); checkSignal(signal);
    let pending = this.preparing.get(object.key);
    if (!pending) {pending = this.attach(object); this.preparing.set(object.key, pending);}
    const binding = await abortable(pending, signal);
    if (binding) {
      // Network identity belongs to the Session object, not an optional physical cache generation.
      // Rebinding storage must not invalidate concurrent reads or evict valid in-memory blocks.
      const pinned = binding.backing.backing.generation.pinnedEtag;
      if (object.state.pinnedEtag === null) {object.state.pinnedEtag = pinned;}
      else if (pinned !== null && pinned !== object.state.pinnedEtag) {throw new ContentIOError("IDENTITY_CHANGED");}
      object.state.persistPin = async (etag) => {
        if (this.degraded) {return;}
        await this.optional(() => binding.backing.pin(etag),undefined,binding.backing.resources.data.backend);
      };
    }
  }
  async read(object: BlockObject, index: number, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
    const binding = this.bindings.get(object.key);
    if (binding && !this.degraded) {
      const cached = await this.optional((active) => binding.backing.read(index, active), signal, binding.backing.resources.data.backend, "CACHE_READ", this.readTimeoutMs(binding.backing));
      if (cached) {this.cacheBytes += cached.length; return cached;}
    }
    const previous=await this.previous(object,index,signal);
    if(previous){if(binding===this.bindings.get(object.key)&&binding&&!this.degraded){await this.save(object,binding,index,previous,signal);}this.cacheBytes+=previous.length;return previous;}
    const bytes = await fetchRangeBlock(object.source, object.state, index, signal, 15000, this.telemetry(object));
    if (binding && binding===this.bindings.get(object.key) && !this.degraded) {await this.save(object, binding, index, bytes, signal);}
    else if (!this.degraded && this.rebindKeys.has(object.key)) {await this.saveBlock(object, index, bytes, signal);}
    return bytes;
  }
  async saveBlock(object: BlockObject, index: number, bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal): Promise<void> {
    await this.prepare(object, signal);
    const binding = this.bindings.get(object.key);
    if (binding && !this.degraded) {await this.save(object, binding, index, bytes, signal, "RANGE_VALIDATED");}
  }
  async saveBlocks(object: BlockObject, items: ReadonlyArray<{index: number; bytes: Uint8Array<ArrayBuffer>}>, signal: AbortSignal): Promise<void> {
    if (items.length === 0) {return;}
    await this.prepare(object, signal);
    const binding = this.bindings.get(object.key);
    if (!binding || this.degraded) {return;}
    const sources = items.map(item => ({index: item.index, length: item.bytes.length, read: () => item.bytes}));
    await this.saveBatch(object, binding, sources, signal, "RANGE_VALIDATED");
  }
  scheduleOptionalSave(object: BlockObject, items: ReadonlyArray<PendingOptionalItem>): void {
    if (!this.bindings.has(object.key) && !this.switched && !this.rebindKeys.has(object.key)) {return;}
    this.optionalWrites.schedule(object, items);
  }
  hasPendingKeys(keys: readonly string[]): boolean {
    return this.optionalWrites.hasPendingKeys(keys);
  }
  prepareEviction(keys: readonly string[], readFromCache: (key: string) => Uint8Array<ArrayBuffer> | null): string[] {
    return this.optionalWrites.prepareEviction(keys, readFromCache);
  }
  waitEvictionCapacity(keys: readonly string[], signal?: AbortSignal): Promise<void> {
    return this.optionalWrites.waitEvictionCapacity(keys, signal);
  }
  flushPendingKeys(keys: readonly string[], signal?: AbortSignal): Promise<void> {
    return this.optionalWrites.flushPendingKeys(keys, signal);
  }
  /** Resets the optional-persistence idle timer when foreground demand reads occur. */
  notifyForegroundActivity(): void {
    this.optionalWrites.notifyForegroundActivity();
  }
  drainOptionalWrites(timeoutMs = 2000, objectKey?: string): Promise<void> {
    return this.optionalWrites.drain(timeoutMs, objectKey);
  }
  private async flushOptionalChunk(object: BlockObject, chunk: readonly OptionalBatchItem[]): Promise<void> {
    let current = this.bindings.get(object.key);
    if (!current) {
      await this.prepare(object, this.controller.signal).catch(() => {});
      current = this.bindings.get(object.key);
      if (!current || this.degraded) {return;}
    }
    await this.saveBatch(object, current, chunk, this.controller.signal, "RANGE_VALIDATED");
  }
  countNetwork(bytes: number): void {this.networkBytes += bytes;}
  persistent(object: BlockObject): PersistentBacking | undefined {return this.degraded ? undefined : this.bindings.get(object.key)?.backing;}
  /** Synchronous pre-check that avoids async cache lookups and credit waits on cold misses. */
  mayHaveLocal(object: BlockObject, index: number): boolean {
    if (this.optionalWrites.mayHaveDetached(object.key, index)) {return true;}
    const backing = this.persistent(object);
    if (backing?.hasKnownBlock(index)) {return true;}
    return (this.retired.get(object.key)?.length ?? 0) > 0;
  }
  async local(object: BlockObject, index: number, signal: AbortSignal, allowStaged = false): Promise<Uint8Array<ArrayBuffer> | null> {
    const detached = this.optionalWrites.getDetached(object.key, index);
    if (detached) {this.cacheBytes += detached.length; return detached;}
    const backing = this.persistent(object);
    const bytes = backing ? await this.optional((active) => backing.read(index, active, allowStaged), signal, backing.resources.data.backend, "CACHE_READ", this.readTimeoutMs(backing)) : null;
    if (bytes) {this.cacheBytes += bytes.length;}
    return bytes ?? await this.previous(object,index,signal,allowStaged);
  }
  async localMany(object: BlockObject, indices: readonly number[], signal: AbortSignal, allowStaged = false): Promise<Map<number, Uint8Array<ArrayBuffer>>> {
    const result = new Map<number, Uint8Array<ArrayBuffer>>();
    if (indices.length === 0) {return result;}
    const remaining: number[] = [];
    for (const index of indices) {
      const detached = this.optionalWrites.getDetached(object.key, index);
      if (detached) {this.cacheBytes += detached.length; result.set(index, detached);}
      else {remaining.push(index);}
    }
    if (remaining.length === 0) {return result;}
    const backing = this.persistent(object);
    if (backing) {
      const found = await this.optional(active => backing.readMany(remaining, active, allowStaged), signal, backing.resources.data.backend, "CACHE_READ", this.readTimeoutMs(backing));
      if (found) {
        for (const [index, bytes] of found) {
          this.cacheBytes += bytes.length;
          result.set(index, bytes);
        }
      }
    }
    const retired = this.retired.get(object.key);
    if (retired && retired.length > 0 && result.size < indices.length) {
      for (const index of remaining) {
        if (result.has(index)) {continue;}
        const prev = await this.previous(object, index, signal, allowStaged);
        if (prev) {result.set(index, prev);}
      }
    }
    return result;
  }
  async stage(object: BlockObject, index: number, bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal): Promise<void> {
    const binding = this.bindings.get(object.key);
    if (binding && !this.degraded) {await this.write(binding, index, bytes, signal, "STAGED_FULL");}
  }
  /** Failed verification must not leave staged bytes attached to the next Session. */
  async quarantine(object: BlockObject): Promise<void> {
    object.state.revoked = true;
    const active = this.bindings.get(object.key);
    const bindings = [...(active ? [active] : []), ...(this.retired.get(object.key) ?? [])];
    for (const {backing} of bindings) {
      await this.optional(signal => backing.resources.locks.data(object.key, signal, async () => {
        const current = await backing.resources.metadata.generation(object.key, backing.generation);
        // A previously completed generation is already verified and remains immutable.
        if (!current || current.state === "QUARANTINED" || current.state === "COMPLETE") {return;}
        await backing.resources.metadata.update(object.key, backing.generation, current.revision, record => {
          record.state = "QUARANTINED";
        });
      }), undefined, backing.resources.data.backend).catch(() => {});
    }
    this.release(object.key);
  }
  /** Retire a missing or truncated local generation without revoking source identity or degrading a healthy backend. */
  async quarantineGeneration(object: BlockObject, backing: PersistentBacking, signal?: AbortSignal): Promise<void> {
    await this.optional(active => backing.resources.locks.data(object.key, active, async () => {
      const current = await backing.resources.metadata.generation(backing.key, backing.generation);
      if (!current || current.state === "QUARANTINED") {return;}
      await backing.resources.metadata.update(backing.key, backing.generation, current.revision, record => {
        record.state = "QUARANTINED";
      });
    }), signal, backing.resources.data.backend, "CACHE_PROBE", Math.max(2000, this.operationTimeoutMs));
    this.evictGeneration(object.key, backing.generation);
  }
  release(key: string): void {
    this.optionalWrites.deletePendingObject(key);
    this.rebindKeys.delete(key);
    this.bindings.get(key)?.release();this.bindings.delete(key);this.preparing.delete(key);
    for(const old of this.retired.get(key)??[]){old.release();}this.retired.delete(key);
  }
  close(): void {
    this.optionalWrites.clear();
    this.rebindKeys.clear();
    this.controller.abort(); this.selector.close();
    for (const release of [...this.useLeases]) {release();}
    for (const binding of this.bindings.values()) {binding.release();}
    for(const old of this.retired.values()){for(const binding of old){binding.release();}}this.retired.clear();
    this.bindings.clear(); this.preparing.clear();
  }
  async lease(resources: PersistentResources, key: string, signal: AbortSignal): Promise<() => void> {
    checkSignal(this.controller.signal); checkSignal(signal);
    const physicalRelease = await resources.locks.use(key, signal);
    const release = () => {if (this.useLeases.delete(release)) {physicalRelease();}};
    this.useLeases.add(release); this.peakLeases = Math.max(this.peakLeases, this.useLeases.size);
    try {checkSignal(this.controller.signal); checkSignal(signal); return release;} catch (error) {release(); throw error;}
  }
  private async attach(object: BlockObject): Promise<Binding | null> {
    const epoch=this.epoch;
    const resources = await this.selector.select();
    if (!resources) {return null;}
    return await this.optional((signal) => this.bind(object, resources, signal, epoch), undefined, resources.data.backend, "CACHE_PROBE", Math.max(2000, this.operationTimeoutMs)) ?? null;
  }
  private async bind(object: BlockObject, resources: PersistentResources, signal: AbortSignal,epoch:number): Promise<Binding> {
    let release: (() => void) | undefined;
    try {
      release = await this.lease(resources, object.key, signal); checkSignal(signal);
      const backing = await resources.locks.data(object.key, signal, () => resources.metadata.attach(object.key, object.source, resources.data.backend,this.switched));
      checkSignal(signal);if(epoch!==this.epoch){throw new ContentIOError("CACHE_UNAVAILABLE");}
      const binding = {backing: new PersistentBacking(resources, backing, object, () => {this.corruptBlocks++;}, () => this.operationTimeoutMs), release};
      if (backing.generation.state === "PARTIAL" && typeof resources.metadata.canBatch === "function" && resources.metadata.canBatch()) {
        binding.backing.initKnownBlocks(await resources.metadata.blockIndices(object.key, binding.backing.generation));
      }
      if (object.state.pinnedEtag !== null) {await binding.backing.pin(object.state.pinnedEtag);}
      await this.history(object, binding, signal);
      checkSignal(signal);
      this.rebindKeys.delete(object.key);
      this.bindings.set(object.key, binding);
      if(!this.collectors.has(resources)){const collector=new ContentGC(resources.metadata,resources.locks,this.selector.availableStores);this.collectors.set(resources,collector);void collector.collect().catch(()=>{});}
      return binding;
    } catch (error) {release?.(); throw error;}
  }
  private async history(object: BlockObject, binding: Binding, signal: AbortSignal): Promise<void> {
    const records = await binding.backing.resources.metadata.generations(object.key);
    const old = this.retired.get(object.key) ?? [];
    for (const generation of records) {
      if (generation.state === "QUARANTINED" || generation.generation === binding.backing.generation ||
        old.some(item => item.backing.generation === generation.generation)) {continue;}
      const resources = await this.selector.readable(generation.backend); checkSignal(signal);
      if (!resources) {continue;}
      // The active binding already holds the object-wide use lease. Alternate
      // generations remain read-only; switching backends never changes current.
      old.push({backing: new PersistentBacking(resources, {object: binding.backing.backing.object, generation}, object, () => {this.corruptBlocks++;}, () => this.operationTimeoutMs), release: () => {}});
    }
    this.retired.set(object.key, old);
  }
  private async save(object: BlockObject, binding: Binding, index: number, bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal,
    provenance: BlockReceipt["provenance"] = "RANGE_VALIDATED"): Promise<void> {
    if (await this.write(binding, index, bytes, signal, provenance)) {return;}
    // Keep the already verified block while the optional backend changes. One
    // bounded retry can persist it without another HTTP request or a whole copy.
    await this.prepare(object, signal);
    const next = this.bindings.get(object.key);
    if (next && next !== binding && !this.degraded) {await this.write(next, index, bytes, signal, provenance);}
  }
  private async write(binding: Binding, index: number, bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal, provenance: BlockReceipt["provenance"] = "RANGE_VALIDATED"): Promise<boolean> {
    return await this.optional(async (active) => {
      while (this.writes.size >= 2) {await abortable(Promise.race(this.writes), active);}
      checkSignal(active);
      const release = await this.credits.reserve(bytes.length, "CACHE_WRITE", active);
      let pending: Promise<void> | undefined;
      try {
        checkSignal(active); const copy = bytes.slice();
        pending = binding.backing.write(index, copy, active, provenance); this.writes.add(pending);
        await pending;this.addedBytes+=copy.length;
        if(this.addedBytes>=64*1024*1024){this.addedBytes=0;void this.collectors.get(binding.backing.resources)?.collect().catch(()=>{});}
        return true;
      } finally {release(); if (pending) {this.writes.delete(pending);}}
    }, signal,binding.backing.resources.data.backend,"CACHE_WRITE") ?? false;
  }
  private async saveBatch(object: BlockObject, binding: Binding,
    items: ReadonlyArray<{index: number; length: number; read: () => Uint8Array<ArrayBuffer> | null}>,
    signal: AbortSignal, provenance: BlockReceipt["provenance"] = "RANGE_VALIDATED"): Promise<void> {
    if (await this.writeBatch(binding, items, signal, provenance)) {return;}
    await this.prepare(object, signal);
    const next = this.bindings.get(object.key);
    if (next && next !== binding && !this.degraded) {await this.writeBatch(next, items, signal, provenance);}
  }
  private async writeBatch(binding: Binding,
    items: ReadonlyArray<{index: number; length: number; read: () => Uint8Array<ArrayBuffer> | null}>,
    signal: AbortSignal, provenance: BlockReceipt["provenance"] = "RANGE_VALIDATED"): Promise<boolean> {
    return await this.optional(async (active) => {
      checkSignal(active);
      const sources: BatchBlockSource[] = items.map(item => ({
        index: item.index,
        length: item.length,
        read: async () => {
          checkSignal(active);
          const release = await this.credits.reserve(item.length, "CACHE_WRITE", active);
          try {
            checkSignal(active);
            const raw = item.read();
            if (!raw) {release(); return null;}
            return {bytes: raw.slice(), release};
          } catch (error) {release(); throw error;}
        },
      }));
      const added = await binding.backing.writeMany(sources, active, provenance, true);
      this.addedBytes += added;
      if (this.addedBytes >= 64 * 1024 * 1024) {
        this.addedBytes = 0;
        void this.collectors.get(binding.backing.resources)?.collect().catch(() => {});
      }
      return true;
    }, signal, binding.backing.resources.data.backend, "CACHE_WRITE") ?? false;
  }
  private readTimeoutMs(backing: PersistentBacking): number {
    return backing.isComplete ? Math.max(5000, this.operationTimeoutMs) : this.operationTimeoutMs;
  }
  private evictGeneration(objectKey: string, generation: string): void {
    const active = this.bindings.get(objectKey);
    if (active?.backing.generation === generation) {
      active.release();
      this.bindings.delete(objectKey);
      this.preparing.delete(objectKey);
      this.rebindKeys.add(objectKey);
    }
    const old = this.retired.get(objectKey);
    if (old) {
      const remaining = old.filter(item => {
        if (item.backing.generation !== generation) {return true;}
        item.release();
        return false;
      });
      if (remaining.length === 0) {this.retired.delete(objectKey);}
      else if (remaining.length !== old.length) {this.retired.set(objectKey, remaining);}
    }
  }
  private async optional<Value>(operation: (signal: AbortSignal) => Promise<Value>, signal?: AbortSignal,backend?:string, operationName: CacheOperation = "CACHE_PROBE", timeoutMs = this.operationTimeoutMs): Promise<Value | undefined> {
    const combined = combineSignals([this.controller.signal, ...(signal ? [signal] : [])]);
    const scope = requestScope(combined.signal, timeoutMs);
    try {return await abortable(operation(scope.signal), scope.signal);}
    catch (error) {
      checkSignal(combined.signal);
      if (error instanceof ContentIOError && error.scope === "OBJECT") {throw error;}
      if (error instanceof GenerationQuarantinedError) {
        this.evictGeneration(error.objectKey, error.generation);
        return undefined;
      }
      this.degrade(backend, error, operationName);return undefined;
    } finally {scope.dispose(); combined.dispose();}
  }
  private async previous(object:BlockObject,index:number,signal:AbortSignal,allowStaged=false):Promise<Uint8Array<ArrayBuffer>|null>{
    for(const binding of this.retired.get(object.key)??[]){
      const bytes=await this.optional(active=>binding.backing.read(index,active,allowStaged),signal,binding.backing.resources.data.backend,"CACHE_READ",this.readTimeoutMs(binding.backing));
      if(bytes){return bytes;}
    }
    return null;
  }
  private degrade(backend: string | undefined, cause: unknown, operation: CacheOperation): void {
    if(this.failedBackends.has(backend??"METADATA")||this.controller.signal.aborted){return;}
    this.failedBackends.add(backend??"METADATA");this.degraded=true;this.switched=true;this.epoch++;
    for(const [key,binding] of this.bindings){const old=this.retired.get(key)??[];old.push(binding);this.retired.set(key,old);}
    this.bindings.clear();this.preparing.clear();
    this.diagnostic(cause instanceof ContentIOError ? cause : new ContentIOError("CACHE_UNAVAILABLE"), operation);
    void this.selector.degrade().then(resources=>{
      if(!this.controller.signal.aborted){
        this.degraded=resources===null;
        if(this.degraded){this.optionalWrites.clear();}
        else{this.optionalWrites.resume();}
      }
    });
  }

}
