import {abortable, checkSignal, combineSignals, requestScope} from "../abort.js";
import type {BlockObject} from "../block-pool.js";
import {BufferCredits} from "../credits.js";
import {ContentIOError} from "../errors.js";
import {fetchRangeBlock, type HttpDependencies} from "../http.js";
import {PersistentBacking, type BatchBlockSource} from "./backing.js";
import type {BlockReceipt} from "./types.js";
import {ContentGC} from "./gc.js";
import {StoreSelector, type PersistentResources} from "./selector.js";
type CacheOperation = "CACHE_PROBE" | "CACHE_READ" | "CACHE_WRITE";
type Binding = {backing: PersistentBacking; release: () => void};
type PendingOptionalItem = {
  index: number;
  length: number;
  cacheKey?: string;
  read: () => Uint8Array<ArrayBuffer> | null;
};
type PendingOptionalObject = {
  object: BlockObject;
  items: Map<number, PendingOptionalItem>;
};
const OPTIONAL_WRITE_OBJECTS_MAX = 32;
const OPTIONAL_WRITE_BLOCKS_PER_OBJECT_MAX = 128;
const OPTIONAL_WRITE_BATCH_MAX = 16;
const OPTIONAL_WRITE_PRESSURE_BLOCKS = 36;
const OPTIONAL_WRITE_PRESSURE_LOW_BLOCKS = 16;
const OPTIONAL_WRITE_IDLE_MS = 1500;
export class ContentStoreManager {
  private readonly selector: StoreSelector;
  private readonly controller = new AbortController();
  private readonly preparing = new Map<string, Promise<Binding | null>>();
  private readonly bindings = new Map<string, Binding>();
  private readonly writes = new Set<Promise<void>>();
  private readonly pendingOptionalWrites = new Map<string, PendingOptionalObject>();
  private readonly pendingByCacheKey = new Map<string, {objectKey: string; index: number}>();
  private readonly inFlightOptionalKeys = new Map<string, Promise<void>>();
  private readonly inFlightByObject = new Map<string, Set<Promise<void>>>();
  private pendingOptionalBlockCount = 0;
  private optionalFlushTimer: ReturnType<typeof setTimeout> | undefined;
  private optionalDraining: Promise<void> | undefined;
  private optionalFlushChain: Promise<void> = Promise.resolve();
  private optionalForceDrain = false;
  private optionalPressureDraining = false;
  private lastForegroundActivityMs = 0;
  private readonly useLeases = new Set<() => void>();
  private peakLeases = 0;
  private degraded = false;
  private readonly failedBackends=new Set<string>();
  private readonly retired=new Map<string,Binding[]>();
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
  }
  get stats() {return {leases: this.useLeases.size, peakLeases: this.peakLeases, optionalWrites: this.writes.size + this.pendingOptionalWrites.size, degraded: this.degraded, networkBytes: this.networkBytes, cacheBytes: this.cacheBytes, rangeRequests: this.rangeRequests, wholeRequests: this.wholeRequests, headRequests: 0, retries: this.retries, cacheDegrades: this.failedBackends.size, corruptBlocks: this.corruptBlocks};}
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
      const cached = await this.optional((active) => binding.backing.read(index, active), signal,binding.backing.resources.data.backend,"CACHE_READ");
      if (cached) {this.cacheBytes += cached.length; return cached;}
    }
    const previous=await this.previous(object,index,signal);
    if(previous){if(binding===this.bindings.get(object.key)&&binding&&!this.degraded){await this.save(object,binding,index,previous,signal);}this.cacheBytes+=previous.length;return previous;}
    const bytes = await fetchRangeBlock(object.source, object.state, index, signal, 15000, this.telemetry(object));
    if (binding && binding===this.bindings.get(object.key) && !this.degraded) {await this.save(object, binding, index, bytes, signal);}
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
    if (items.length === 0 || this.degraded || this.controller.signal.aborted) {return;}
    if (!this.bindings.has(object.key) && !this.switched) {return;}
    let entry = this.pendingOptionalWrites.get(object.key);
    if (!entry) {
      if (this.pendingOptionalWrites.size >= OPTIONAL_WRITE_OBJECTS_MAX) {
        const oldest = this.pendingOptionalWrites.keys().next().value;
        if (oldest !== undefined) {this.deletePendingObject(oldest);}
      }
      entry = {object, items: new Map()};
      this.pendingOptionalWrites.set(object.key, entry);
    } else {
      entry.object = object;
      this.pendingOptionalWrites.delete(object.key);
      this.pendingOptionalWrites.set(object.key, entry);
    }
    for (const item of items) {this.addPendingItem(object.key, entry, item);}
    if (this.pendingOptionalBlockCount >= OPTIONAL_WRITE_PRESSURE_BLOCKS) {
      this.optionalPressureDraining = true;
      this.clearOptionalFlushTimer();
      this.startOptionalDrain();
    } else {
      this.armOptionalFlush();
    }
  }
  hasPendingKeys(keys: readonly string[]): boolean {
    if (keys.length === 0 || this.degraded || this.controller.signal.aborted) {return false;}
    return keys.some(key => this.pendingByCacheKey.has(key) || this.inFlightOptionalKeys.has(key));
  }
  async flushPendingKeys(keys: readonly string[], signal?: AbortSignal): Promise<void> {
    if (keys.length === 0 || this.degraded || this.controller.signal.aborted) {return;}
    checkSignal(signal);
    const inFlight = new Set<Promise<void>>();
    const targetedByObject = new Map<string, Set<number>>();
    for (const key of keys) {
      const running = this.inFlightOptionalKeys.get(key);
      if (running) {inFlight.add(running);}
      const pending = this.pendingByCacheKey.get(key);
      if (pending) {
        let indices = targetedByObject.get(pending.objectKey);
        if (!indices) {indices = new Set(); targetedByObject.set(pending.objectKey, indices);}
        indices.add(pending.index);
      }
    }
    const tasks: Promise<void>[] = [...inFlight];
    for (const [objectKey, indices] of targetedByObject) {
      const entry = this.pendingOptionalWrites.get(objectKey);
      if (!entry || entry.items.size === 0) {continue;}
      const chunks = this.takeTargetedChunks(entry, indices);
      if (entry.items.size === 0) {this.pendingOptionalWrites.delete(objectKey);}
      if (chunks.length > 0 && !entry.object.state.revoked) {
        tasks.push(this.runTrackedChunks(entry.object, chunks));
      }
    }
    if (tasks.length === 0) {return;}
    await abortable(Promise.allSettled(tasks), signal);
    checkSignal(signal);
  }
  /** Resets the optional-persistence idle timer when foreground demand reads occur. */
  notifyForegroundActivity(): void {
    this.lastForegroundActivityMs = performance.now();
    if (!this.optionalForceDrain && !this.optionalPressureDraining && this.pendingOptionalWrites.size > 0 && !this.optionalDraining) {
      this.armOptionalFlush();
    }
  }
  async drainOptionalWrites(timeoutMs = 2000, objectKey?: string): Promise<void> {
    if (objectKey !== undefined) {
      await this.drainOptionalObject(objectKey, timeoutMs);
      return;
    }
    this.clearOptionalFlushTimer();
    this.optionalForceDrain = true;
    const deadlineAt = performance.now() + timeoutMs;
    try {
      while (this.writes.size > 0 || (!this.degraded && !this.controller.signal.aborted && this.pendingOptionalWrites.size > 0)) {
        if (!this.degraded && !this.controller.signal.aborted && this.pendingOptionalWrites.size > 0) {this.startOptionalDrain();}
        const pending = [...this.writes];
        if (pending.length === 0) {break;}
        if (!await this.waitUntil(Promise.allSettled(pending), deadlineAt)) {break;}
      }
    } finally {this.optionalForceDrain = false;}
  }
  private async drainOptionalObject(objectKey: string, timeoutMs: number): Promise<void> {
    const deadlineAt = performance.now() + timeoutMs;
    while (!this.controller.signal.aborted && !this.degraded) {
      const active = this.inFlightByObject.get(objectKey);
      if (active && active.size > 0) {
        if (!await this.waitUntil(Promise.allSettled([...active]), deadlineAt)) {return;}
        continue;
      }
      const entry = this.pendingOptionalWrites.get(objectKey);
      if (!entry || entry.items.size === 0) {
        this.pendingOptionalWrites.delete(objectKey);
        return;
      }
      const chunks = this.takeSortedChunks(entry);
      this.pendingOptionalWrites.delete(objectKey);
      if (chunks.length === 0 || entry.object.state.revoked) {return;}
      const task = this.runTrackedChunks(entry.object, chunks);
      if (!await this.waitUntil(task, deadlineAt)) {return;}
    }
  }
  private addPendingItem(objectKey: string, entry: PendingOptionalObject, item: PendingOptionalItem): void {
    if (entry.items.has(item.index)) {this.removePendingItem(entry, item.index);}
    else if (entry.items.size >= OPTIONAL_WRITE_BLOCKS_PER_OBJECT_MAX) {
      const oldestIndex = entry.items.keys().next().value;
      if (oldestIndex !== undefined) {this.removePendingItem(entry, oldestIndex);}
    }
    entry.items.set(item.index, item);
    this.pendingOptionalBlockCount++;
    if (item.cacheKey) {this.pendingByCacheKey.set(item.cacheKey, {objectKey, index: item.index});}
  }
  private removePendingItem(entry: PendingOptionalObject, index: number): PendingOptionalItem | undefined {
    const item = entry.items.get(index);
    if (!item) {return undefined;}
    entry.items.delete(index);
    this.pendingOptionalBlockCount = Math.max(0, this.pendingOptionalBlockCount - 1);
    if (item.cacheKey) {
      const mapped = this.pendingByCacheKey.get(item.cacheKey);
      if (mapped && mapped.objectKey === entry.object.key && mapped.index === index) {
        this.pendingByCacheKey.delete(item.cacheKey);
      }
    }
    return item;
  }
  private deletePendingObject(objectKey: string): void {
    const entry = this.pendingOptionalWrites.get(objectKey);
    if (!entry) {return;}
    for (const index of [...entry.items.keys()]) {this.removePendingItem(entry, index);}
    this.pendingOptionalWrites.delete(objectKey);
  }
  private clearPendingOptional(): void {
    this.pendingOptionalWrites.clear();
    this.pendingByCacheKey.clear();
    this.pendingOptionalBlockCount = 0;
    this.optionalPressureDraining = false;
  }
  private enqueueOptionalWork(work: () => Promise<void>): Promise<void> {
    const run = this.optionalFlushChain.then(work, work);
    this.optionalFlushChain = run.catch(() => {});
    return run;
  }
  private runTrackedChunks(object: BlockObject, chunks: readonly PendingOptionalItem[][]): Promise<void> {
    const trackedKeys = chunks.flatMap(chunk => chunk.map(item => item.cacheKey).filter((key): key is string => Boolean(key)));
    const task = this.enqueueOptionalWork(() => this.flushObjectChunks(object, chunks))
      .catch(() => {})
      .finally(() => {
        this.writes.delete(task);
        const active = this.inFlightByObject.get(object.key);
        if (active) {
          active.delete(task);
          if (active.size === 0) {this.inFlightByObject.delete(object.key);}
        }
        for (const key of trackedKeys) {
          if (this.inFlightOptionalKeys.get(key) === task) {this.inFlightOptionalKeys.delete(key);}
        }
      });
    this.writes.add(task);
    let active = this.inFlightByObject.get(object.key);
    if (!active) {active = new Set(); this.inFlightByObject.set(object.key, active);}
    active.add(task);
    for (const key of trackedKeys) {this.inFlightOptionalKeys.set(key, task);}
    return task;
  }
  private shouldContinueOptionalDrain(): boolean {
    if (this.optionalForceDrain) {return true;}
    if (this.optionalPressureDraining) {
      if (this.pendingOptionalBlockCount >= OPTIONAL_WRITE_PRESSURE_LOW_BLOCKS) {return true;}
      this.optionalPressureDraining = false;
    }
    return performance.now() - this.lastForegroundActivityMs >= OPTIONAL_WRITE_IDLE_MS;
  }
  private async waitUntil(pending: Promise<unknown>, deadlineAt: number): Promise<boolean> {
    const remaining = deadlineAt - performance.now();
    if (remaining <= 0) {return false;}
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>(resolve => {timer = setTimeout(resolve, remaining);});
    try {await Promise.race([pending, deadline]);}
    finally {if (timer !== undefined) {clearTimeout(timer);}}
    return performance.now() < deadlineAt;
  }
  private takeSortedChunks(entry: PendingOptionalObject): PendingOptionalItem[][] {
    const items: PendingOptionalItem[] = [];
    for (const index of [...entry.items.keys()]) {
      const item = this.removePendingItem(entry, index);
      if (item) {items.push(item);}
    }
    return this.chunkAscending(items);
  }
  private takeNextChunk(entry: PendingOptionalObject): PendingOptionalItem[] {
    const chunk: PendingOptionalItem[] = [];
    for (const index of [...entry.items.keys()].slice(0, OPTIONAL_WRITE_BATCH_MAX)) {
      const item = this.removePendingItem(entry, index);
      if (item) {chunk.push(item);}
    }
    return chunk.sort((a, b) => a.index - b.index);
  }
  private takeTargetedChunks(entry: PendingOptionalObject, targetIndices: ReadonlySet<number>): PendingOptionalItem[][] {
    const picked: PendingOptionalItem[] = [];
    for (const index of targetIndices) {
      const item = this.removePendingItem(entry, index);
      if (item) {picked.push(item);}
    }
    const desired = Math.max(OPTIONAL_WRITE_BATCH_MAX, Math.ceil(picked.length / OPTIONAL_WRITE_BATCH_MAX) * OPTIONAL_WRITE_BATCH_MAX);
    if (picked.length < desired && entry.items.size > 0) {
      for (const index of [...entry.items.keys()].slice(0, desired - picked.length)) {
        const item = this.removePendingItem(entry, index);
        if (item) {picked.push(item);}
      }
    }
    return this.chunkAscending(picked);
  }
  private chunkAscending(items: PendingOptionalItem[]): PendingOptionalItem[][] {
    items.sort((a, b) => a.index - b.index);
    const chunks: PendingOptionalItem[][] = [];
    for (let offset = 0; offset < items.length; offset += OPTIONAL_WRITE_BATCH_MAX) {
      chunks.push(items.slice(offset, offset + OPTIONAL_WRITE_BATCH_MAX));
    }
    return chunks;
  }
  private async flushObjectChunks(object: BlockObject, chunks: readonly PendingOptionalItem[][]): Promise<void> {
    if (object.state.revoked) {return;}
    for (const chunk of chunks) {
      if (this.controller.signal.aborted || this.degraded || object.state.revoked) {return;}
      let current = this.bindings.get(object.key);
      if (!current) {
        await this.prepare(object, this.controller.signal).catch(() => {});
        current = this.bindings.get(object.key);
        if (!current || this.degraded) {return;}
      }
      await this.saveBatch(object, current, chunk, this.controller.signal, "RANGE_VALIDATED");
    }
  }
  private armOptionalFlush(): void {
    this.clearOptionalFlushTimer();
    if (this.controller.signal.aborted || this.degraded || this.pendingOptionalWrites.size === 0) {return;}
    const waitMs = this.lastForegroundActivityMs > 0
      ? Math.max(1, OPTIONAL_WRITE_IDLE_MS - (performance.now() - this.lastForegroundActivityMs))
      : OPTIONAL_WRITE_IDLE_MS;
    this.optionalFlushTimer = setTimeout(() => {
      this.optionalFlushTimer = undefined;
      if (this.controller.signal.aborted || this.degraded || this.pendingOptionalWrites.size === 0) {return;}
      if (!this.shouldContinueOptionalDrain()) {this.armOptionalFlush(); return;}
      this.startOptionalDrain();
    }, waitMs);
  }
  private clearOptionalFlushTimer(): void {
    if (this.optionalFlushTimer !== undefined) {clearTimeout(this.optionalFlushTimer); this.optionalFlushTimer = undefined;}
  }
  private startOptionalDrain(): void {
    if (this.optionalDraining) {return;}
    const task = this.drainOptionalQueue().catch(() => {}).finally(() => {
      this.optionalDraining = undefined;
      this.writes.delete(task);
      if (this.pendingOptionalWrites.size > 0 && !this.controller.signal.aborted && !this.degraded) {
        if (this.shouldContinueOptionalDrain()) {this.startOptionalDrain();} else {this.armOptionalFlush();}
      }
    });
    this.optionalDraining = task;
    this.writes.add(task);
  }
  private async drainOptionalQueue(): Promise<void> {
    while (this.pendingOptionalWrites.size > 0 && !this.controller.signal.aborted && !this.degraded) {
      if (!this.shouldContinueOptionalDrain()) {return;}
      const first = this.pendingOptionalWrites.entries().next().value;
      if (!first) {return;}
      const [key, entry] = first;
      const chunk = this.takeNextChunk(entry);
      if (entry.items.size === 0) {this.pendingOptionalWrites.delete(key);}
      if (chunk.length === 0 || entry.object.state.revoked) {continue;}
      await this.runTrackedChunks(entry.object, [chunk]);
      if (!this.optionalForceDrain && this.pendingOptionalWrites.size > 0) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
    }
  }
  countNetwork(bytes: number): void {this.networkBytes += bytes;}
  persistent(object: BlockObject): PersistentBacking | undefined {return this.degraded ? undefined : this.bindings.get(object.key)?.backing;}
  /** Synchronous pre-check that avoids async cache lookups and credit waits on cold misses. */
  mayHaveLocal(object: BlockObject, index: number): boolean {
    const backing = this.persistent(object);
    if (backing?.hasKnownBlock(index)) {return true;}
    return (this.retired.get(object.key)?.length ?? 0) > 0;
  }
  async local(object: BlockObject, index: number, signal: AbortSignal, allowStaged = false): Promise<Uint8Array<ArrayBuffer> | null> {
    const backing = this.persistent(object);
    const bytes = backing ? await this.optional((active) => backing.read(index, active, allowStaged), signal,backing.resources.data.backend,"CACHE_READ") : null;
    if (bytes) {this.cacheBytes += bytes.length;}
    return bytes ?? await this.previous(object,index,signal,allowStaged);
  }
  async localMany(object: BlockObject, indices: readonly number[], signal: AbortSignal, allowStaged = false): Promise<Map<number, Uint8Array<ArrayBuffer>>> {
    const result = new Map<number, Uint8Array<ArrayBuffer>>();
    if (indices.length === 0) {return result;}
    const backing = this.persistent(object);
    if (backing) {
      const found = await this.optional(active => backing.readMany(indices, active, allowStaged), signal, backing.resources.data.backend, "CACHE_READ");
      if (found) {
        for (const [index, bytes] of found) {
          this.cacheBytes += bytes.length;
          result.set(index, bytes);
        }
      }
    }
    const retired = this.retired.get(object.key);
    if (retired && retired.length > 0 && result.size < indices.length) {
      for (const index of indices) {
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
  release(key: string): void {
    this.deletePendingObject(key);
    this.bindings.get(key)?.release();this.bindings.delete(key);this.preparing.delete(key);
    for(const old of this.retired.get(key)??[]){old.release();}this.retired.delete(key);
  }
  close(): void {
    this.clearOptionalFlushTimer();
    this.clearPendingOptional();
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
    return await this.optional((signal) => this.bind(object, resources, signal,epoch),undefined,resources.data.backend) ?? null;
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
  private async optional<Value>(operation: (signal: AbortSignal) => Promise<Value>, signal?: AbortSignal,backend?:string, operationName: CacheOperation = "CACHE_PROBE", timeoutMs = this.operationTimeoutMs): Promise<Value | undefined> {
    const combined = combineSignals([this.controller.signal, ...(signal ? [signal] : [])]);
    const scope = requestScope(combined.signal, timeoutMs);
    try {return await abortable(operation(scope.signal), scope.signal);}
    catch (error) {
      checkSignal(combined.signal);
      if (error instanceof ContentIOError && error.scope === "OBJECT") {throw error;}
      this.degrade(backend, error, operationName);return undefined;
    } finally {scope.dispose(); combined.dispose();}
  }
  private async previous(object:BlockObject,index:number,signal:AbortSignal,allowStaged=false):Promise<Uint8Array<ArrayBuffer>|null>{
    for(const binding of this.retired.get(object.key)??[]){
      const bytes=await this.optional(active=>binding.backing.read(index,active,allowStaged),signal,binding.backing.resources.data.backend,"CACHE_READ");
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
    void this.selector.degrade().then(resources=>{if(!this.controller.signal.aborted){this.degraded=resources===null;if(this.degraded){this.clearPendingOptional();}}});
  }

}
