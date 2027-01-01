import {abortable, checkSignal} from "../abort.js";
import type {BlockObject} from "../block-pool.js";
import type {BufferCredits} from "../credits.js";
import {windowScratchBytes} from "../fetch-policy.js";
import {BLOCK_BYTES} from "../source.js";

export type PendingOptionalItem = {
  index: number;
  length: number;
  cacheKey?: string;
  read: () => Uint8Array<ArrayBuffer> | null;
};

type DetachedSnapshot = {
  bytes: Uint8Array<ArrayBuffer>;
  release: () => void;
};

type TrackedOptionalItem = PendingOptionalItem & {
  consumed?: boolean;
  detached?: DetachedSnapshot;
};

type PendingOptionalObject = {
  object: BlockObject;
  items: Map<number, TrackedOptionalItem>;
};

export type OptionalBatchItem = Readonly<{
  index: number;
  length: number;
  read: () => Uint8Array<ArrayBuffer> | null;
}>;

const OPTIONAL_WRITE_OBJECTS_MAX = 32;
const OPTIONAL_WRITE_BLOCKS_PER_OBJECT_MAX = 128;
const OPTIONAL_WRITE_BATCH_MAX = 16;
const OPTIONAL_WRITE_PRESSURE_BLOCKS = 36;
const OPTIONAL_WRITE_PRESSURE_LOW_BLOCKS = 16;
const OPTIONAL_WRITE_IDLE_MS = 1500;
export const OPTIONAL_DETACHED_BYTES_MAX = 4 * 1024 * 1024;
const DETACHED_HEADROOM_BYTES = windowScratchBytes(BLOCK_BYTES) + BLOCK_BYTES;

type FlushChunkFn = (object: BlockObject, items: readonly OptionalBatchItem[]) => Promise<void>;

export class OptionalWriteQueue {
  private readonly pending = new Map<string, PendingOptionalObject>();
  private readonly pendingByCacheKey = new Map<string, {objectKey: string; index: number}>();
  private readonly inFlightOptionalKeys = new Map<string, Promise<void>>();
  private readonly inFlightPendingByCacheKey = new Map<string, {objectKey: string; item: TrackedOptionalItem}>();
  private readonly inFlightByObject = new Map<string, Set<Promise<void>>>();
  private readonly writes = new Set<Promise<void>>();
  private readonly detachedWrites = new Set<Promise<void>>();
  private readonly detachedByBlock = new Map<string, Uint8Array<ArrayBuffer>>();
  private readonly detachedCleanups = new Set<() => void>();
  private detachedBytes = 0;
  private pendingBlockCount = 0;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private draining: Promise<void> | undefined;
  private flushChain: Promise<void> = Promise.resolve();
  private forceDrain = false;
  private pressureDraining = false;
  private lastForegroundActivityMs = 0;

  constructor(
    private readonly credits: BufferCredits,
    private readonly signal: AbortSignal,
    private readonly isAvailable: () => boolean,
    private readonly flushChunk: FlushChunkFn,
  ) {}

  get pendingCount(): number {
    return this.writes.size + this.pending.size;
  }

  get detachedByteLength(): number {
    return this.detachedBytes;
  }

  mayHaveDetached(objectKey: string, index: number): boolean {
    return this.detachedByBlock.has(blockKey(objectKey, index));
  }

  getDetached(objectKey: string, index: number): Uint8Array<ArrayBuffer> | null {
    const bytes = this.detachedByBlock.get(blockKey(objectKey, index));
    return bytes ? bytes.slice() : null;
  }

  schedule(object: BlockObject, items: ReadonlyArray<PendingOptionalItem>): void {
    if (items.length === 0 || !this.isAvailable() || this.signal.aborted) {return;}
    let entry = this.pending.get(object.key);
    if (!entry) {
      if (this.pending.size >= OPTIONAL_WRITE_OBJECTS_MAX) {
        const oldest = this.pending.keys().next().value;
        if (oldest !== undefined) {this.deletePendingObject(oldest);}
      }
      entry = {object, items: new Map()};
      this.pending.set(object.key, entry);
    } else {
      entry.object = object;
      this.pending.delete(object.key);
      this.pending.set(object.key, entry);
    }
    for (const item of items) {this.addPendingItem(object.key, entry, {...item});}
    if (this.pendingBlockCount >= OPTIONAL_WRITE_PRESSURE_BLOCKS) {
      this.triggerPressureDrain();
    } else {
      this.armFlush();
    }
  }

  hasPendingKeys(keys: readonly string[]): boolean {
    if (keys.length === 0 || !this.isAvailable() || this.signal.aborted) {return false;}
    return keys.some(key => this.pendingByCacheKey.has(key) || this.inFlightPendingByCacheKey.has(key));
  }

  /**
   * Detaches evicting L2 blocks into a bounded SCRATCH-credited spill buffer so foreground reads
   * proceed without waiting on disk fsync; returns only keys that still need hard backpressure.
   */
  prepareEviction(keys: readonly string[], readFromCache: (key: string) => Uint8Array<ArrayBuffer> | null): string[] {
    if (keys.length === 0 || !this.isAvailable() || this.signal.aborted) {return [];}
    const mustWait: string[] = [];
    let detachedAny = false;
    for (const key of keys) {
      const target = this.lookupCacheDependentItem(key);
      if (!target) {continue;}
      const outcome = this.tryDetachItem(key, target.objectKey, target.item, readFromCache);
      if (outcome === "DETACHED") {detachedAny = true;}
      else if (outcome === "PRESSURE") {mustWait.push(key);}
    }
    if (detachedAny && this.pending.size > 0) {this.triggerPressureDrain();}
    return mustWait;
  }

  async waitEvictionCapacity(keys: readonly string[], signal?: AbortSignal): Promise<void> {
    if (keys.length === 0 || !this.isAvailable() || this.signal.aborted) {return;}
    checkSignal(signal);
    if (this.detachedWrites.size > 0) {
      await abortable(Promise.race(this.detachedWrites), signal);
      checkSignal(signal);
      return;
    }
    if (this.detachedBytes > 0 && this.writes.size > 0) {
      await abortable(Promise.race(this.writes), signal);
      checkSignal(signal);
      return;
    }
    await this.flushPendingKeys(keys, signal);
  }

  async flushPendingKeys(keys: readonly string[], signal?: AbortSignal): Promise<void> {
    if (keys.length === 0 || !this.isAvailable() || this.signal.aborted) {return;}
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
      const entry = this.pending.get(objectKey);
      if (!entry || entry.items.size === 0) {continue;}
      const chunks = this.takeTargetedChunks(entry, indices);
      if (entry.items.size === 0) {this.pending.delete(objectKey);}
      if (chunks.length > 0) {
        if (entry.object.state.revoked) {this.releaseChunks(chunks);}
        else {tasks.push(this.runTrackedChunks(entry.object, chunks));}
      }
    }
    if (tasks.length === 0) {return;}
    await abortable(Promise.allSettled(tasks), signal);
    checkSignal(signal);
  }

  notifyForegroundActivity(): void {
    this.lastForegroundActivityMs = performance.now();
    if (!this.forceDrain && !this.pressureDraining && this.pending.size > 0 && !this.draining) {
      this.armFlush();
    }
  }

  /** Wakes queued optional writes after storage degradation falls back to a healthy backend. */
  resume(): void {
    if (this.signal.aborted || !this.isAvailable() || this.pending.size === 0) {return;}
    if (this.detachedBytes > 0 || this.pendingBlockCount >= OPTIONAL_WRITE_PRESSURE_BLOCKS) {
      this.triggerPressureDrain();
    } else {
      this.armFlush();
    }
  }

  async drain(timeoutMs = 2000, objectKey?: string): Promise<void> {
    if (objectKey !== undefined) {
      await this.drainObject(objectKey, timeoutMs);
      return;
    }
    this.clearFlushTimer();
    this.forceDrain = true;
    const deadlineAt = performance.now() + timeoutMs;
    try {
      while (this.writes.size > 0 || (this.isAvailable() && !this.signal.aborted && this.pending.size > 0)) {
        if (this.isAvailable() && !this.signal.aborted && this.pending.size > 0) {this.startDrain();}
        const active = [...this.writes];
        if (active.length === 0) {break;}
        if (!await this.waitUntil(Promise.allSettled(active), deadlineAt)) {break;}
      }
    } finally {this.forceDrain = false;}
  }

  deletePendingObject(objectKey: string): void {
    const entry = this.pending.get(objectKey);
    if (!entry) {return;}
    for (const index of [...entry.items.keys()]) {
      const removed = this.removePendingItem(entry, index);
      if (removed) {this.releaseDetached(objectKey, removed);}
    }
    this.pending.delete(objectKey);
  }

  clear(): void {
    this.clearFlushTimer();
    this.pending.clear();
    this.pendingByCacheKey.clear();
    this.inFlightPendingByCacheKey.clear();
    this.pendingBlockCount = 0;
    this.pressureDraining = false;
    for (const release of [...this.detachedCleanups]) {release();}
    this.detachedCleanups.clear();
    this.detachedByBlock.clear();
    this.detachedBytes = 0;
  }

  private lookupCacheDependentItem(key: string): {objectKey: string; item: TrackedOptionalItem} | null {
    const pendingRef = this.pendingByCacheKey.get(key);
    if (pendingRef) {
      const item = this.pending.get(pendingRef.objectKey)?.items.get(pendingRef.index);
      if (item && !item.consumed && !item.detached) {return {objectKey: pendingRef.objectKey, item};}
      this.pendingByCacheKey.delete(key);
    }
    const inFlightRef = this.inFlightPendingByCacheKey.get(key);
    if (inFlightRef) {
      if (!inFlightRef.item.consumed && !inFlightRef.item.detached) {return inFlightRef;}
      this.inFlightPendingByCacheKey.delete(key);
    }
    return null;
  }

  private tryDetachItem(key: string, objectKey: string, item: TrackedOptionalItem,
    readFromCache: (cacheKey: string) => Uint8Array<ArrayBuffer> | null): "DETACHED" | "SKIPPED" | "PRESSURE" {
    if (this.detachedBytes + item.length > OPTIONAL_DETACHED_BYTES_MAX) {return "PRESSURE";}
    const releaseCredit = this.credits.tryReserveScratch(item.length, DETACHED_HEADROOM_BYTES);
    if (!releaseCredit) {return "PRESSURE";}
    const copy = readFromCache(key);
    if (!copy) {
      releaseCredit();
      this.clearCacheDependency(key);
      return "SKIPPED";
    }
    const mapKey = blockKey(objectKey, item.index);
    const cleanup = () => {
      if (!item.detached) {return;}
      const current = item.detached;
      item.detached = undefined;
      this.detachedCleanups.delete(cleanup);
      this.detachedBytes = Math.max(0, this.detachedBytes - current.bytes.length);
      if (this.detachedByBlock.get(mapKey) === current.bytes) {this.detachedByBlock.delete(mapKey);}
      releaseCredit();
    };
    item.detached = {bytes: copy, release: cleanup};
    this.detachedBytes += copy.length;
    this.detachedByBlock.set(mapKey, copy);
    this.detachedCleanups.add(cleanup);
    const inFlightTask = this.inFlightOptionalKeys.get(key);
    if (inFlightTask) {this.detachedWrites.add(inFlightTask);}
    this.clearCacheDependency(key);
    return "DETACHED";
  }

  private clearCacheDependency(key: string): void {
    this.pendingByCacheKey.delete(key);
    this.inFlightPendingByCacheKey.delete(key);
  }

  private releaseDetached(_objectKey: string, item: TrackedOptionalItem): void {
    item.detached?.release();
  }

  private releaseChunks(chunks: readonly TrackedOptionalItem[][]): void {
    for (const chunk of chunks) {
      for (const item of chunk) {item.detached?.release();}
    }
  }

  private triggerPressureDrain(): void {
    this.pressureDraining = true;
    this.clearFlushTimer();
    this.startDrain();
  }

  private async drainObject(objectKey: string, timeoutMs: number): Promise<void> {
    const deadlineAt = performance.now() + timeoutMs;
    while (!this.signal.aborted && this.isAvailable()) {
      const active = this.inFlightByObject.get(objectKey);
      if (active && active.size > 0) {
        if (!await this.waitUntil(Promise.allSettled([...active]), deadlineAt)) {return;}
        continue;
      }
      const entry = this.pending.get(objectKey);
      if (!entry || entry.items.size === 0) {
        this.pending.delete(objectKey);
        return;
      }
      const chunks = this.takeSortedChunks(entry);
      this.pending.delete(objectKey);
      if (chunks.length === 0 || entry.object.state.revoked) {
        this.releaseChunks(chunks);
        return;
      }
      const task = this.runTrackedChunks(entry.object, chunks);
      if (!await this.waitUntil(task, deadlineAt)) {return;}
    }
  }

  private addPendingItem(objectKey: string, entry: PendingOptionalObject, item: TrackedOptionalItem): void {
    if (entry.items.has(item.index)) {
      const old = this.removePendingItem(entry, item.index);
      if (old) {this.releaseDetached(objectKey, old);}
    } else if (entry.items.size >= OPTIONAL_WRITE_BLOCKS_PER_OBJECT_MAX) {
      const oldestIndex = entry.items.keys().next().value;
      if (oldestIndex !== undefined) {
        const old = this.removePendingItem(entry, oldestIndex);
        if (old) {this.releaseDetached(objectKey, old);}
      }
    }
    entry.items.set(item.index, item);
    this.pendingBlockCount++;
    if (item.cacheKey) {this.pendingByCacheKey.set(item.cacheKey, {objectKey, index: item.index});}
  }

  private removePendingItem(entry: PendingOptionalObject, index: number): TrackedOptionalItem | undefined {
    const item = entry.items.get(index);
    if (!item) {return undefined;}
    entry.items.delete(index);
    this.pendingBlockCount = Math.max(0, this.pendingBlockCount - 1);
    if (item.cacheKey) {
      const mapped = this.pendingByCacheKey.get(item.cacheKey);
      if (mapped && mapped.objectKey === entry.object.key && mapped.index === index) {
        this.pendingByCacheKey.delete(item.cacheKey);
      }
    }
    return item;
  }

  private enqueueWork(work: () => Promise<void>): Promise<void> {
    const run = this.flushChain.then(work, work);
    this.flushChain = run.catch(() => {});
    return run;
  }

  private runTrackedChunks(object: BlockObject, chunks: readonly TrackedOptionalItem[][]): Promise<void> {
    const allItems = chunks.flat();
    const trackedKeys = allItems.map(item => item.cacheKey).filter((key): key is string => Boolean(key));
    const hasDetached = allItems.some(item => Boolean(item.detached));
    const task = this.enqueueWork(() => this.flushObjectChunks(object, chunks))
      .catch(() => {})
      .finally(() => {
        this.writes.delete(task);
        this.detachedWrites.delete(task);
        const active = this.inFlightByObject.get(object.key);
        if (active) {
          active.delete(task);
          if (active.size === 0) {this.inFlightByObject.delete(object.key);}
        }
        for (const key of trackedKeys) {
          if (this.inFlightOptionalKeys.get(key) === task) {this.inFlightOptionalKeys.delete(key);}
          if (this.inFlightPendingByCacheKey.get(key)?.objectKey === object.key) {
            this.inFlightPendingByCacheKey.delete(key);
          }
        }
      });
    this.writes.add(task);
    if (hasDetached) {this.detachedWrites.add(task);}
    let active = this.inFlightByObject.get(object.key);
    if (!active) {active = new Set(); this.inFlightByObject.set(object.key, active);}
    active.add(task);
    for (const item of allItems) {
      if (!item.cacheKey) {continue;}
      this.inFlightOptionalKeys.set(item.cacheKey, task);
      if (!item.consumed && !item.detached) {
        this.inFlightPendingByCacheKey.set(item.cacheKey, {objectKey: object.key, item});
      }
    }
    return task;
  }

  private async flushObjectChunks(object: BlockObject, chunks: readonly TrackedOptionalItem[][]): Promise<void> {
    try {
      if (object.state.revoked) {return;}
      for (const chunk of chunks) {
        if (this.signal.aborted || !this.isAvailable() || object.state.revoked) {return;}
        const batch: OptionalBatchItem[] = chunk.map(item => ({
          index: item.index,
          length: item.length,
          read: () => {
            item.consumed = true;
            if (item.cacheKey) {this.inFlightPendingByCacheKey.delete(item.cacheKey);}
            return item.detached ? item.detached.bytes : item.read();
          },
        }));
        try {
          await this.flushChunk(object, batch);
        } finally {
          for (const item of chunk) {this.releaseDetached(object.key, item);}
        }
      }
    } finally {
      for (const chunk of chunks) {
        for (const item of chunk) {this.releaseDetached(object.key, item);}
      }
    }
  }

  private shouldContinueDrain(): boolean {
    if (this.forceDrain) {return true;}
    if (this.pressureDraining) {
      if (this.pendingBlockCount >= OPTIONAL_WRITE_PRESSURE_LOW_BLOCKS || this.detachedBytes > 0) {return true;}
      this.pressureDraining = false;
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

  private takeSortedChunks(entry: PendingOptionalObject): TrackedOptionalItem[][] {
    const items: TrackedOptionalItem[] = [];
    for (const index of [...entry.items.keys()]) {
      const item = this.removePendingItem(entry, index);
      if (item) {items.push(item);}
    }
    return this.chunkAscending(items);
  }

  private takeNextChunk(entry: PendingOptionalObject): TrackedOptionalItem[] {
    const chunk: TrackedOptionalItem[] = [];
    for (const index of [...entry.items.keys()].slice(0, OPTIONAL_WRITE_BATCH_MAX)) {
      const item = this.removePendingItem(entry, index);
      if (item) {chunk.push(item);}
    }
    return chunk.sort((a, b) => a.index - b.index);
  }

  private takeTargetedChunks(entry: PendingOptionalObject, targetIndices: ReadonlySet<number>): TrackedOptionalItem[][] {
    const picked: TrackedOptionalItem[] = [];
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

  private chunkAscending(items: TrackedOptionalItem[]): TrackedOptionalItem[][] {
    items.sort((a, b) => a.index - b.index);
    const chunks: TrackedOptionalItem[][] = [];
    for (let offset = 0; offset < items.length; offset += OPTIONAL_WRITE_BATCH_MAX) {
      chunks.push(items.slice(offset, offset + OPTIONAL_WRITE_BATCH_MAX));
    }
    return chunks;
  }

  private armFlush(): void {
    this.clearFlushTimer();
    if (this.signal.aborted || !this.isAvailable() || this.pending.size === 0) {return;}
    const waitMs = this.lastForegroundActivityMs > 0
      ? Math.max(1, OPTIONAL_WRITE_IDLE_MS - (performance.now() - this.lastForegroundActivityMs))
      : OPTIONAL_WRITE_IDLE_MS;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      if (this.signal.aborted || !this.isAvailable() || this.pending.size === 0) {return;}
      if (!this.shouldContinueDrain()) {this.armFlush(); return;}
      this.startDrain();
    }, waitMs);
  }

  private clearFlushTimer(): void {
    if (this.flushTimer !== undefined) {clearTimeout(this.flushTimer); this.flushTimer = undefined;}
  }

  private startDrain(): void {
    if (this.draining) {return;}
    const task = this.drainQueue().catch(() => {}).finally(() => {
      this.draining = undefined;
      this.writes.delete(task);
      if (this.pending.size > 0 && !this.signal.aborted && this.isAvailable()) {
        if (this.shouldContinueDrain()) {this.startDrain();} else {this.armFlush();}
      }
    });
    this.draining = task;
    this.writes.add(task);
  }

  private async drainQueue(): Promise<void> {
    while (this.pending.size > 0 && !this.signal.aborted && this.isAvailable()) {
      if (!this.shouldContinueDrain()) {return;}
      const first = this.pending.entries().next().value;
      if (!first) {return;}
      const [key, entry] = first;
      const chunk = this.takeNextChunk(entry);
      if (entry.items.size === 0) {this.pending.delete(key);}
      if (chunk.length === 0 || entry.object.state.revoked) {
        for (const item of chunk) {this.releaseDetached(key, item);}
        continue;
      }
      await this.runTrackedChunks(entry.object, [chunk]);
      if (!this.forceDrain && this.pending.size > 0) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
    }
  }
}

function blockKey(objectKey: string, index: number): string {
  return `${objectKey}:${index}`;
}
