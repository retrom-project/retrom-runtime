// @vitest-environment node
import {afterEach, expect, it, vi} from "vitest";
import {BlockPool, type BlockObject} from "../block-pool.js";
import {BufferCredits} from "../credits.js";
import {BLOCK_BYTES} from "../source.js";
import {ContentGC} from "./gc.js";
import {ContentLocks} from "./locks.js";
import {ContentStoreManager} from "./manager.js";
import {ContentMetadata} from "./metadata.js";
import {OPFSStore} from "./opfs.js";
import {OptionalWriteQueue} from "./optional-writes.js";
import {StoreSelector} from "./selector.js";
import type {Backing, BlockReceipt, DataStore, GenerationRecord} from "./types.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function makeObject(hex: string, path: string): BlockObject {
  return {
    key: hex.repeat(64),
    state: {generation: crypto.randomUUID(), pinnedEtag: null, revoked: false},
    source: {
      identity: {kind: "INDEX_ENTRY", projectDigest: "f".repeat(64), logicalPath: path},
      sizeBytes: 4 * BLOCK_BYTES,
      url: `https://example.test/${path}`,
      purpose: "GAME",
      transport: "RANGE_REQUIRED",
      etagPolicy: "PIN_STRONG",
      contentLengthPolicy: "EXACT_IF_PRESENT",
    },
  };
}

it("releases detached SCRATCH credits and detachedByBlock when draining or flushing a revoked object", async () => {
  const credits = new BufferCredits();
  const controller = new AbortController();
  let releaseBlocker!: () => void;
  const blockerGate = new Promise<void>(resolve => {releaseBlocker = resolve;});
  const flushedKeys: string[] = [];
  const flushChunk = vi.fn(async (object: BlockObject) => {
    flushedKeys.push(object.key);
    if (object.key === "0".repeat(64)) {await blockerGate;}
  });
  const queue = new OptionalWriteQueue(credits, controller.signal, () => true, flushChunk);

  // Start drainQueue on an unrelated blocker object so `this.draining` is active and paused
  // while objA & objB remain inside `this.pending` after prepareEviction detaches their blocks.
  const blocker = makeObject("0", "blocker.npa");
  const blockerBytes = new Uint8Array(BLOCK_BYTES).fill(0x01);
  const blockerKey = `${blocker.key}:g0:0`;
  queue.schedule(blocker, [{index: 0, length: BLOCK_BYTES, cacheKey: blockerKey, read: () => blockerBytes}]);
  expect(queue.prepareEviction([blockerKey], () => blockerBytes.slice())).toEqual([]);
  expect(credits.stats.temporaryBytes).toBe(BLOCK_BYTES);

  // Case 1: drain(2000, objectKey) on a revoked object with detached blocks still in pending.
  const objA = makeObject("a", "cg.npa");
  const bytesA = new Uint8Array(BLOCK_BYTES).fill(0x11);
  const keyA = `${objA.key}:g1:0`;
  queue.schedule(objA, [{index: 0, length: BLOCK_BYTES, cacheKey: keyA, read: () => bytesA}]);
  expect(queue.prepareEviction([keyA], () => bytesA.slice())).toEqual([]);
  expect(queue.detachedByteLength).toBe(2 * BLOCK_BYTES);
  expect(credits.stats.temporaryBytes).toBe(2 * BLOCK_BYTES);
  expect(queue.mayHaveDetached(objA.key, 0)).toBe(true);

  objA.state.revoked = true;
  await queue.drain(2000, objA.key);
  expect(queue.detachedByteLength).toBe(BLOCK_BYTES);
  expect(credits.stats.temporaryBytes).toBe(BLOCK_BYTES);
  expect(queue.mayHaveDetached(objA.key, 0)).toBe(false);
  expect(queue.getDetached(objA.key, 0)).toBeNull();

  // Case 2: flushPendingKeys() on a revoked object carrying both pending and detached blocks.
  const objB = makeObject("b", "sound.npa");
  const bytesB0 = new Uint8Array(BLOCK_BYTES).fill(0x22);
  const bytesB1 = new Uint8Array(BLOCK_BYTES).fill(0x33);
  const keyB0 = `${objB.key}:g1:0`;
  const keyB1 = `${objB.key}:g1:1`;
  queue.schedule(objB, [
    {index: 0, length: BLOCK_BYTES, cacheKey: keyB0, read: () => bytesB0},
    {index: 1, length: BLOCK_BYTES, cacheKey: keyB1, read: () => bytesB1},
  ]);
  expect(queue.prepareEviction([keyB0], () => bytesB0.slice())).toEqual([]);
  expect(queue.detachedByteLength).toBe(2 * BLOCK_BYTES);
  expect(credits.stats.temporaryBytes).toBe(2 * BLOCK_BYTES);

  objB.state.revoked = true;
  await queue.flushPendingKeys([keyB1]);
  expect(queue.detachedByteLength).toBe(BLOCK_BYTES);
  expect(credits.stats.temporaryBytes).toBe(BLOCK_BYTES);
  expect(queue.mayHaveDetached(objB.key, 0)).toBe(false);
  expect(flushedKeys).toEqual([blocker.key]);

  releaseBlocker();
  await queue.drain(2000);
  expect(queue.detachedByteLength).toBe(0);
  expect(credits.stats.temporaryBytes).toBe(0);
  queue.clear();
});

it("resumes stranded detached optional writes after OPFS degrades onto a fallback backend", async () => {
  const obj = makeObject("c", "voice.npa");
  const block0 = new Uint8Array(BLOCK_BYTES).fill(0x44);
  const block1 = new Uint8Array(BLOCK_BYTES).fill(0x55);
  const generation: GenerationRecord = {
    objectKey: obj.key, generation: "00000000-0000-4000-8000-000000000077", backend: "OPFS", state: "PARTIAL",
    pinnedEtag: null, completionAssurance: null, localSha256: null, committedBytes: 0, revision: 0, retiredAtMs: null,
  };
  const fallbackGen: GenerationRecord = {
    objectKey: obj.key, generation: "00000000-0000-4000-8000-000000000088", backend: "CACHE_BLOCKS", state: "PARTIAL",
    pinnedEtag: null, completionAssurance: null, localSha256: null, committedBytes: 0, revision: 0, retiredAtMs: null,
  };
  const metadata = new ContentMetadata({onversionchange: null} as IDBDatabase);
  vi.spyOn(metadata, "attach").mockImplementation(async (_k, source, backend) => {
    const rec = backend === "OPFS" ? generation : fallbackGen;
    const backing: Backing = {
      generation: {...rec},
      object: {key: obj.key, ...rec, identity: source.identity, sizeBytes: source.sizeBytes,
        purpose: source.purpose, sourceOrigin: "https://example.test", lastAccessMs: 0},
    };
    return backing;
  });
  vi.spyOn(metadata, "generation").mockImplementation(async (_k, genId) =>
    genId === generation.generation ? {...generation} : {...fallbackGen});
  vi.spyOn(metadata, "generations").mockResolvedValue([]);
  const receipts = new Map<string, BlockReceipt>();
  vi.spyOn(metadata, "block").mockImplementation(async (_k, genId, index) => receipts.get(`${genId}:${index}`));
  vi.spyOn(metadata, "update").mockImplementation(async (_k, genId, _r, change, block) => {
    const rec = genId === generation.generation ? generation : fallbackGen;
    change(rec); rec.revision++;
    if (block && "index" in block) {receipts.set(`${genId}:${block.index}`, {...block, commitRevision: rec.revision});}
    return {...rec};
  });
  const locks = new ContentLocks();
  vi.spyOn(locks, "data").mockImplementation(async (_k, _s, action) => action());
  vi.spyOn(locks, "use").mockResolvedValue(() => {});
  vi.spyOn(ContentGC.prototype, "collect").mockResolvedValue(0);

  let releaseFallback!: () => void;
  const fallbackGate = new Promise<void>(resolve => {releaseFallback = resolve;});
  const writtenFallback: number[] = [];
  let notifyFallbackDone!: () => void;
  const fallbackDone = new Promise<void>(resolve => {notifyFallbackDone = resolve;});

  const failingOpfs: DataStore = {
    backend: "OPFS",
    location: () => "opfs-loc",
    read: async () => {throw new DOMException("io error", "UnknownError");},
    write: async () => {},
    writeBatch: async () => {},
    remove: async () => {},
  };
  const fallbackStore: DataStore = {
    backend: "CACHE_BLOCKS",
    location: (_k, _g, index) => `cache-loc:${index}`,
    read: async () => new Uint8Array(0),
    write: async (receipt: BlockReceipt) => {
      writtenFallback.push(receipt.index);
      if (writtenFallback.includes(1)) {notifyFallbackDone();}
    },
    remove: async () => {},
  };

  let degradedPromise: Promise<{metadata: ContentMetadata; locks: ContentLocks; data: DataStore}> | null = null;
  vi.spyOn(StoreSelector.prototype, "select").mockImplementation(async () =>
    degradedPromise ?? {metadata, locks, data: failingOpfs});
  vi.spyOn(StoreSelector.prototype, "degrade").mockImplementation(() => {
    degradedPromise ??= fallbackGate.then(() => ({metadata, locks, data: fallbackStore}));
    return degradedPromise;
  });

  const pool = new BlockPool();
  const store = new ContentStoreManager("https://example.test", pool.credits, undefined, undefined, "OPTIONAL");
  let pauseFirstBatch: (() => void) | undefined;
  try {
    await store.prepare(obj);
    const firstBatchGate = new Promise<void>(resolve => {pauseFirstBatch = resolve;});
    failingOpfs.writeBatch = async (_k, _g, writer) => {
      await firstBatchGate;
      await writer(() => {});
    };
    const cacheKey0 = `${obj.key}:g1:0`;
    store.scheduleOptionalSave(obj, [
      {index: 0, length: BLOCK_BYTES, cacheKey: cacheKey0, read: () => block0},
    ]);
    // Start drainQueue on block 0 (paused on firstBatchGate) so `draining` is active while block 1 stays in `pending`.
    expect(store.prepareEviction([cacheKey0], () => block0.slice())).toEqual([]);
    const cacheKey1 = `${obj.key}:g1:1`;
    store.scheduleOptionalSave(obj, [
      {index: 1, length: BLOCK_BYTES, cacheKey: cacheKey1, read: () => block1},
    ]);
    expect(store.prepareEviction([cacheKey1], () => block1.slice())).toEqual([]);
    expect(pool.stats.temporaryBytes).toBe(2 * BLOCK_BYTES);

    // Degrade OPFS via an independent CACHE_READ failure (block 0 is a known block on OPFS),
    // then finish block 0 so drainQueue exits on !isAvailable() with block 1 stranded in `pending`.
    await store.saveBlock(obj, 3, block0, new AbortController().signal);
    const cacheReadResult = await store.local(obj, 3, new AbortController().signal);
    expect(cacheReadResult).toBeNull();
    expect(store.stats.degraded).toBe(true);

    pauseFirstBatch?.();
    await new Promise(resolve => setTimeout(resolve, 25));
    // Block 0 released; block 1 remains stranded in `pending` holding its detached SCRATCH credit.
    expect(pool.stats.temporaryBytes).toBe(BLOCK_BYTES);

    // Complete selector fallback onto CACHE_BLOCKS without any further schedule() or drain() calls.
    releaseFallback();
    const outcome = await Promise.race([
      fallbackDone.then(() => "RESUMED"),
      new Promise<string>(resolve => setTimeout(() => resolve("STRANDED"), 300)),
    ]);
    expect(outcome).toBe("RESUMED");
    await store.drainOptionalWrites(500);
    expect(pool.stats.temporaryBytes).toBe(0);
    expect(writtenFallback).toContain(1);
  } finally {
    pauseFirstBatch?.();
    releaseFallback();
    pool.close();
    store.close();
  }
});

it("OPFSStore.file evicts its cached FileSystemFileHandle on error", async () => {
  let failGetFile = false;
  const fakeFile = new File([new Uint8Array([1, 2, 3])], "gen.data");
  const fileHandle = {
    getFile: vi.fn(async () => {
      if (failGetFile) {failGetFile = false; throw new DOMException("stale", "NotFoundError");}
      return fakeFile;
    }),
  };
  const dirHandle = {getFileHandle: vi.fn(async () => fileHandle)};
  const objectsDir = {getDirectoryHandle: vi.fn(async () => dirHandle)};
  const root = {getDirectoryHandle: vi.fn(async () => objectsDir)} as unknown as FileSystemDirectoryHandle;
  const store = new OPFSStore(root);
  const key = "d".repeat(64), gen = "00000000-0000-4000-8000-000000000011";

  expect(await store.file(key, gen)).toBe(fakeFile);
  expect(dirHandle.getFileHandle).toHaveBeenCalledTimes(1);
  expect(await store.file(key, gen)).toBe(fakeFile);
  expect(dirHandle.getFileHandle).toHaveBeenCalledTimes(1);

  failGetFile = true;
  await expect(store.file(key, gen)).rejects.toThrow("stale");
  expect(await store.file(key, gen)).toBe(fakeFile);
  expect(dirHandle.getFileHandle).toHaveBeenCalledTimes(2);
});
