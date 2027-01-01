// @vitest-environment node
import {afterEach, expect, it, vi} from "vitest";
import {BlockPool, type BlockObject} from "../block-pool.js";
import {CACHE_WRITE_BYTES, TEMPORARY_BYTES} from "../fetch-policy.js";
import {RangeReader} from "../range-reader.js";
import {BLOCK_BYTES} from "../source.js";
import {WindowLoader} from "../window-loader.js";
import {arcadeZipFetchPolicy, archiveFetchPolicy} from "../../provider/content-policies.js";
import {ContentGC} from "./gc.js";
import {ContentLocks} from "./locks.js";
import {ContentStoreManager} from "./manager.js";
import {ContentMetadata} from "./metadata.js";
import {OPFSStore, type SyncAccess} from "./opfs.js";
import {StoreSelector} from "./selector.js";
import type {Backing, BlockReceipt, GenerationRecord} from "./types.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function createPersistentHarness(sizeBytes: number, options: {writeDelayMs?: number; failWriteBatchAt?: number; writeGate?: () => Promise<void>} = {}) {
  const storage = new Uint8Array(sizeBytes);
  const receipts = new Map<number, BlockReceipt>();
  const generations = new Map<string, GenerationRecord>();
  let writeBatchCalls = 0;
  let readSingleCalls = 0;
  let readManyCalls = 0;

  const makeHandle = (): SyncAccess => ({
    read: (bytes, {at}) => {
      bytes.set(storage.subarray(at, at + bytes.length));
      return bytes.length;
    },
    write: (bytes, {at}) => {
      storage.set(bytes, at);
      return bytes.length;
    },
    flush: () => {},
    close: () => {},
  });
  const fileHandle = {createSyncAccessHandle: vi.fn(async () => makeHandle())};
  const dirHandle = {getFileHandle: vi.fn(async () => fileHandle)};
  const objectsDir = {getDirectoryHandle: vi.fn(async () => dirHandle)};
  const root = {getDirectoryHandle: vi.fn(async () => objectsDir)} as unknown as FileSystemDirectoryHandle;
  const opfs = new OPFSStore(root);
  const baseWriteBatch = opfs.writeBatch.bind(opfs);
  vi.spyOn(opfs, "writeBatch").mockImplementation(async (key, generation, writer, flush) => {
    writeBatchCalls++;
    if (options.failWriteBatchAt === writeBatchCalls) {
      throw new DOMException("quota exceeded", "QuotaExceededError");
    }
    if (options.writeGate) {
      await options.writeGate();
    }
    if (options.writeDelayMs) {
      await new Promise(resolve => setTimeout(resolve, options.writeDelayMs));
    }
    await baseWriteBatch(key, generation, writer, flush);
  });
  const baseRead = opfs.read.bind(opfs);
  vi.spyOn(opfs, "read").mockImplementation(async (receipt, complete) => {
    readSingleCalls++;
    return baseRead(receipt, complete);
  });
  const baseReadMany = opfs.readMany.bind(opfs);
  vi.spyOn(opfs, "readMany").mockImplementation(async (items, complete) => {
    readManyCalls++;
    return baseReadMany(items, complete);
  });

  const metadata = new ContentMetadata({onversionchange: null} as IDBDatabase);
  vi.spyOn(metadata, "canBatch").mockReturnValue(true);
  vi.spyOn(metadata, "attach").mockImplementation(async (key, source) => {
    let generation = generations.get(key);
    if (!generation) {
      generation = {
        objectKey: key, generation: "00000000-0000-4000-8000-000000000024", backend: "OPFS", state: "PARTIAL",
        pinnedEtag: null, completionAssurance: null, localSha256: null, committedBytes: 0, revision: 0, retiredAtMs: null,
      };
      generations.set(key, generation);
    }
    const backing: Backing = {
      generation: {...generation},
      object: {
        key, ...generation, identity: source.identity, sizeBytes: source.sizeBytes,
        purpose: source.purpose, sourceOrigin: "https://example.test", lastAccessMs: 0,
      },
    };
    return backing;
  });
  vi.spyOn(metadata, "generation").mockImplementation(async key => ({...generations.get(key)!}));
  vi.spyOn(metadata, "generations").mockResolvedValue([]);
  vi.spyOn(metadata, "blockIndices").mockImplementation(async () => [...receipts.keys()]);
  vi.spyOn(metadata, "block").mockImplementation(async (_k, _g, index) => receipts.get(index));
  vi.spyOn(metadata, "blocksInRange").mockImplementation(async (_k, _g, min, max) =>
    [...receipts.values()].filter(receipt => receipt.index >= min && receipt.index <= max));
  vi.spyOn(metadata, "updateMany").mockImplementation(async (key, _g, _r, change, items) => {
    const record = generations.get(key)!;
    change(record);
    record.revision++;
    for (const receipt of items) {receipts.set(receipt.index, receipt);}
    return {...record};
  });
  vi.spyOn(metadata, "update").mockImplementation(async (key, _g, _r, change, block) => {
    const record = generations.get(key)!;
    change(record);
    record.revision++;
    if (block && "index" in block) {receipts.set(block.index, block);}
    if (block && "deleteIndex" in block) {receipts.delete(block.deleteIndex);}
    return {...record};
  });

  const locks = new ContentLocks();
  const dataLockSpy = vi.spyOn(locks, "data").mockImplementation(async (_k, _s, action) => action());
  vi.spyOn(locks, "use").mockResolvedValue(() => {});
  vi.spyOn(ContentGC.prototype, "collect").mockResolvedValue(0);
  vi.spyOn(StoreSelector.prototype, "select").mockResolvedValue({metadata, locks, data: opfs});
  vi.spyOn(StoreSelector.prototype, "degrade").mockResolvedValue(null);

  return {
    receipts,
    getWriteBatchCalls: () => writeBatchCalls,
    getReadSingleCalls: () => readSingleCalls,
    getReadManyCalls: () => readManyCalls,
    getOpenHandles: () => fileHandle.createSyncAccessHandle.mock.calls.length,
    getDataLocks: () => dataLockSpy.mock.calls.length,
    getDirectoryLookups: () => objectsDir.getDirectoryHandle.mock.calls.length,
    resetCounters: () => {
      readSingleCalls = 0;
      readManyCalls = 0;
      fileHandle.createSyncAccessHandle.mockClear();
      dataLockSpy.mockClear();
      objectsDir.getDirectoryHandle.mockClear();
    },
  };
}

function makePayload(blockCount: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(blockCount * BLOCK_BYTES);
  for (let block = 0; block < blockCount; block++) {
    const base = block * BLOCK_BYTES;
    bytes[base] = (block * 13 + 7) & 0xff;
    bytes[base + 1] = (block >> 1) & 0xff;
    bytes[base + BLOCK_BYTES - 1] = (block * 29 + 3) & 0xff;
  }
  return bytes;
}

function stubRangeFetch(payload: Uint8Array<ArrayBuffer>, url: string) {
  let calls = 0;
  vi.stubGlobal("fetch", vi.fn(async (_input: string, init?: RequestInit) => {
    calls++;
    const range = new Headers(init?.headers).get("Range")!;
    const [start, end] = range.slice(6).split("-").map(Number);
    const slice = payload.subarray(start, end + 1);
    const response = new Response(slice, {
      status: 206,
      headers: {
        ETag: `"sha256-${"b".repeat(64)}"`,
        "Content-Length": String(slice.length),
        "Content-Range": `bytes ${start}-${end}/${payload.byteLength}`,
      },
    });
    Object.defineProperty(response, "url", {value: url});
    return response;
  }));
  return {getCalls: () => calls, reset: () => {calls = 0;}};
}

function createSessionStack(l1Bytes: number, policy = arcadeZipFetchPolicy) {
  const refs: {store?: ContentStoreManager; loader?: WindowLoader} = {};
  const pool: BlockPool = new BlockPool(
    l1Bytes,
    (object, index, signal) => refs.store!.read(object, index, signal),
    undefined,
    (object, signal) => refs.store!.prepare(object, signal),
    {
      policy,
      hasLocal: (object, index) => refs.store!.mayHaveLocal(object, index),
      prepareEvict: (keys, read) => refs.store!.prepareEviction(keys, read),
      hasPendingEvict: (keys) => refs.store!.hasPendingKeys(keys),
      beforeEvict: (keys, signal) => refs.store!.waitEvictionCapacity(keys, signal),
      local: (object, index, signal) => refs.store!.local(object, index, signal ?? new AbortController().signal),
      localMany: (object, indices, signal) => refs.store!.localMany(object, indices, signal ?? new AbortController().signal),
      load: (object, window, signal, origins, progress) => refs.loader!.load(object, window, signal, origins, progress),
    },
  );
  const store = new ContentStoreManager("https://example.test", pool.credits, undefined, undefined, "OPTIONAL");
  refs.store = store;
  pool.onForegroundActivity = () => store.notifyForegroundActivity();
  refs.loader = new WindowLoader(store, pool.cache, (entry, index) => pool.key(entry, index));
  return {pool, store};
}

function makeObject(sizeBytes: number): BlockObject {
  return {
    key: "a".repeat(64),
    state: {generation: crypto.randomUUID(), pinnedEtag: null, revoked: false},
    source: {
      identity: {kind: "FILE_SHA256", sha256: "b".repeat(64)},
      sizeBytes,
      url: "https://example.test/dsmbl.zip",
      purpose: "GAME",
      transport: "RANGE_REQUIRED",
      etagPolicy: "EXPECTED_SHA256",
      contentLengthPolicy: "EXACT_IF_PRESENT",
    },
  };
}

function assertBlockSample(sample: Uint8Array, block: number) {
  expect(sample[0]).toBe((block * 13 + 7) & 0xff);
  expect(sample[1]).toBe((block >> 1) & 0xff);
  expect(sample[BLOCK_BYTES - 1]).toBe((block * 29 + 3) & 0xff);
}

it.each([
  {label: "ASYNC 16 MiB LRU", l1Bytes: 0},
  {label: "SYNC_WORKER 14 MiB LRU", l1Bytes: 2 * 1024 * 1024},
])("persists >20 MiB continuous on-demand ZIP reads across sessions with 0 warm network bytes ($label)", async ({l1Bytes}) => {
  const blockCount = 96; // 24 MiB (> 16 MiB RAM LRU)
  const payload = makePayload(blockCount);
  const harness = createPersistentHarness(payload.byteLength);
  const http = stubRangeFetch(payload, "https://example.test/dsmbl.zip");

  // Session 1 (cold): read ZIP EOCD at tail block first, then stream all 24 MiB continuously.
  const first = createSessionStack(l1Bytes);
  const obj1 = makeObject(payload.byteLength);
  const reader1 = new RangeReader("cold", obj1, first.pool);
  try {
    const buf = new Uint8Array(BLOCK_BYTES);
    await reader1.readInto((blockCount - 1) * BLOCK_BYTES, buf);
    assertBlockSample(buf, blockCount - 1);
    for (let block = 0; block < blockCount - 1; block++) {
      await reader1.readInto(block * BLOCK_BYTES, buf);
      assertBlockSample(buf, block);
    }
    const callsAfterColdStream = http.getCalls();
    expect(callsAfterColdStream).toBeGreaterThan(0);

    // Re-reading evicted early + tail blocks in the same session hits OPFS with 0 extra HTTP fetches.
    for (const checkBlock of [0, 1, 2, blockCount - 1]) {
      await reader1.readInto(checkBlock * BLOCK_BYTES, buf);
      assertBlockSample(buf, checkBlock);
    }
    expect(http.getCalls()).toBe(callsAfterColdStream);
    expect(first.pool.peaks.cacheWriteBytes).toBeLessThanOrEqual(CACHE_WRITE_BYTES);
    expect(first.pool.peaks.temporaryBytes).toBeLessThanOrEqual(TEMPORARY_BYTES);
    await first.store.drainOptionalWrites(2000);
  } finally {
    await reader1.close();
    first.pool.close();
    first.store.close();
  }

  expect(harness.receipts.size).toBe(blockCount);

  // Session 2 (warm): fresh pool/store/reader reads all 24 MiB from OPFS with 0 network requests.
  http.reset();
  const second = createSessionStack(l1Bytes);
  const obj2 = makeObject(payload.byteLength);
  const reader2 = new RangeReader("warm", obj2, second.pool);
  try {
    const buf = new Uint8Array(BLOCK_BYTES);
    await reader2.readInto((blockCount - 1) * BLOCK_BYTES, buf);
    assertBlockSample(buf, blockCount - 1);
    for (let block = 0; block < blockCount - 1; block++) {
      await reader2.readInto(block * BLOCK_BYTES, buf);
      assertBlockSample(buf, block);
    }
    expect(http.getCalls()).toBe(0);
    expect(second.store.stats.networkBytes).toBe(0);
    expect(second.store.stats.cacheBytes).toBeGreaterThanOrEqual(payload.byteLength);
  } finally {
    await reader2.close();
    second.pool.close();
    second.store.close();
  }
});

it("flushes evicted blocks cleanly even when localhost HTTP outpaces OPFS writes", async () => {
  const blockCount = 80; // 20 MiB
  const payload = makePayload(blockCount);
  const harness = createPersistentHarness(payload.byteLength, {writeDelayMs: 5});
  const http = stubRangeFetch(payload, "https://example.test/dsmbl.zip");

  const first = createSessionStack(2 * 1024 * 1024);
  const reader1 = new RangeReader("fast-net", makeObject(payload.byteLength), first.pool);
  try {
    const buf = new Uint8Array(BLOCK_BYTES);
    for (let block = 0; block < blockCount; block++) {
      await reader1.readInto(block * BLOCK_BYTES, buf);
      assertBlockSample(buf, block);
    }
    await first.store.drainOptionalWrites(2000);
  } finally {
    await reader1.close();
    first.pool.close();
    first.store.close();
  }

  expect(harness.receipts.size).toBe(blockCount);
  http.reset();
  const second = createSessionStack(2 * 1024 * 1024);
  const reader2 = new RangeReader("warm-after-slow-opfs", makeObject(payload.byteLength), second.pool);
  try {
    const buf = new Uint8Array(BLOCK_BYTES);
    for (let block = 0; block < blockCount; block++) {
      await reader2.readInto(block * BLOCK_BYTES, buf);
      assertBlockSample(buf, block);
    }
    expect(http.getCalls()).toBe(0);
  } finally {
    await reader2.close();
    second.pool.close();
    second.store.close();
  }
});

it("keeps optional OPFS QuotaExceededError non-fatal during sustained >20 MiB reads", async () => {
  const blockCount = 84; // 21 MiB
  const payload = makePayload(blockCount);
  createPersistentHarness(payload.byteLength, {failWriteBatchAt: 2});
  stubRangeFetch(payload, "https://example.test/dsmbl.zip");

  const session = createSessionStack(0);
  const reader = new RangeReader("degrade", makeObject(payload.byteLength), session.pool);
  try {
    const buf = new Uint8Array(BLOCK_BYTES);
    for (let block = 0; block < blockCount; block++) {
      await reader.readInto(block * BLOCK_BYTES, buf);
      assertBlockSample(buf, block);
    }
    await session.store.drainOptionalWrites(2000);
    expect(session.store.stats.cacheDegrades).toBeGreaterThanOrEqual(1);
    expect(session.pool.stats.waiting).toBe(0);
    expect(session.pool.peaks.temporaryBytes).toBeLessThanOrEqual(TEMPORARY_BYTES);
  } finally {
    await reader.close();
    session.pool.close();
    session.store.close();
  }
});

it("batches sequential warm OPFS PARTIAL reads with localMany while keeping random probes single-block", async () => {
  const blockCount = 96; // 24 MiB
  const payload = makePayload(blockCount);
  const harness = createPersistentHarness(payload.byteLength);
  const http = stubRangeFetch(payload, "https://example.test/dsmbl.zip");

  // Populate OPFS PARTIAL cache in Session 1.
  const cold = createSessionStack(2 * 1024 * 1024);
  const coldReader = new RangeReader("cold-seed", makeObject(payload.byteLength), cold.pool);
  try {
    const buf = new Uint8Array(BLOCK_BYTES);
    for (let block = 0; block < blockCount; block++) {
      await coldReader.readInto(block * BLOCK_BYTES, buf);
    }
    await cold.store.drainOptionalWrites(2000);
  } finally {
    await coldReader.close();
    cold.pool.close();
    cold.store.close();
  }
  expect(harness.receipts.size).toBe(blockCount);

  // Session 2 (warm 1 MiB VN asset reads under archiveFetchPolicy): must batch blocks 1..3 via localMany
  // instead of 4 separate OPFS handle opens / Web Locks per 1 MiB CG.
  http.reset();
  harness.resetCounters();
  const warmCgs = createSessionStack(2 * 1024 * 1024, archiveFetchPolicy);
  const cgReader = new RangeReader("warm-cgs", makeObject(payload.byteLength), warmCgs.pool);
  try {
    const buf = new Uint8Array(BLOCK_BYTES);
    for (const startBlock of [0, 10, 20, 30, 40, 50, 60, 70]) {
      for (let step = 0; step < 4; step++) {
        await cgReader.readInto((startBlock + step) * BLOCK_BYTES, buf);
        assertBlockSample(buf, startBlock + step);
      }
    }
    expect(http.getCalls()).toBe(0);
    // Only block 0 of each of the 8 CGs uses single-block OPFS read; blocks 1..3 batch via localMany.
    expect(harness.getReadSingleCalls()).toBe(8);
    expect(harness.getReadManyCalls()).toBeGreaterThanOrEqual(8);
    expect(harness.getOpenHandles()).toBeLessThanOrEqual(24);
    expect(harness.getDataLocks()).toBeLessThanOrEqual(24);
    // Cached FileSystemFileHandle avoids repeating directory lookups on every warm read.
    expect(harness.getDirectoryLookups()).toBeLessThanOrEqual(1);
    expect(warmCgs.pool.peaks.temporaryBytes).toBeLessThanOrEqual(TEMPORARY_BYTES);
  } finally {
    await cgReader.close();
    warmCgs.pool.close();
    warmCgs.store.close();
  }

  // Session 3 (warm continuous 24 MiB sequential read): must batch OPFS PARTIAL hits with <= 16 opens.
  harness.resetCounters();
  const warmSeq = createSessionStack(2 * 1024 * 1024, archiveFetchPolicy);
  const seqReader = new RangeReader("warm-seq", makeObject(payload.byteLength), warmSeq.pool);
  try {
    const buf = new Uint8Array(BLOCK_BYTES);
    for (let block = 0; block < blockCount; block++) {
      await seqReader.readInto(block * BLOCK_BYTES, buf);
      assertBlockSample(buf, block);
    }
    expect(http.getCalls()).toBe(0);
    expect(harness.getReadSingleCalls()).toBe(1);
    expect(harness.getReadManyCalls()).toBeGreaterThan(0);
    expect(harness.getOpenHandles()).toBeLessThanOrEqual(16);
    expect(harness.getDataLocks()).toBeLessThanOrEqual(16);
    expect(warmSeq.pool.peaks.temporaryBytes).toBeLessThanOrEqual(TEMPORARY_BYTES);
  } finally {
    await seqReader.close();
    warmSeq.pool.close();
    warmSeq.store.close();
  }

  // Session 4 (warm scattered random probes): must stay single-block without wasteful OPFS read-ahead.
  harness.resetCounters();
  const warmRand = createSessionStack(2 * 1024 * 1024, archiveFetchPolicy);
  const randReader = new RangeReader("warm-rand", makeObject(payload.byteLength), warmRand.pool);
  try {
    const buf = new Uint8Array(64);
    for (const block of [0, 20, 40, 60, 80]) {
      await randReader.readInto(block * BLOCK_BYTES, buf);
      expect(buf[0]).toBe((block * 13 + 7) & 0xff);
    }
    expect(http.getCalls()).toBe(0);
    expect(warmRand.store.stats.cacheBytes).toBe(5 * BLOCK_BYTES);
    expect(harness.getReadSingleCalls()).toBe(5);
    expect(harness.getReadManyCalls()).toBe(0);
    expect(harness.getOpenHandles()).toBe(5);
  } finally {
    await randReader.close();
    warmRand.pool.close();
    warmRand.store.close();
  }
});

it("detaches evicted optional-write blocks without stalling foreground reads while OPFS flush is paused", async () => {
  const blockCount = 68; // 14 MiB L2 (56 blocks) + 3 MiB evicted spill (12 blocks, within 4 MiB detached cap)
  const payload = makePayload(blockCount);
  let releaseWrite!: () => void;
  let gateActive = true;
  const gatePromise = new Promise<void>(resolve => {releaseWrite = () => {gateActive = false; resolve();};});
  const harness = createPersistentHarness(payload.byteLength, {
    writeGate: () => gateActive ? gatePromise : Promise.resolve(),
  });
  const http = stubRangeFetch(payload, "https://example.test/dsmbl.zip");

  const session = createSessionStack(2 * 1024 * 1024);
  const reader = new RangeReader("non-blocking-evict", makeObject(payload.byteLength), session.pool);
  try {
    const buf = new Uint8Array(BLOCK_BYTES);
    // All 68 blocks must finish WITHOUT waiting for the paused OPFS writeBatch gate.
    const timed = await Promise.race([
      (async () => {
        for (let block = 0; block < blockCount; block++) {
          await reader.readInto(block * BLOCK_BYTES, buf);
          assertBlockSample(buf, block);
        }
        return "COMPLETED";
      })(),
      new Promise<string>(resolve => setTimeout(() => resolve("STALLED"), 250)),
    ]);
    expect(timed).toBe("COMPLETED");

    // Re-reading an evicted block while OPFS writeBatch is STILL paused hits detached RAM with 0 extra HTTP calls.
    const callsBeforeReread = http.getCalls();
    await reader.readInto(0, buf);
    assertBlockSample(buf, 0);
    expect(http.getCalls()).toBe(callsBeforeReread);

    // Unblock OPFS writeBatch and drain cleanly: every block persists with zero leaked credits.
    releaseWrite();
    await session.store.drainOptionalWrites(2000);
    expect(harness.receipts.size).toBe(blockCount);
    expect(session.pool.stats.temporaryBytes).toBe(0);
    expect(session.pool.peaks.temporaryBytes).toBeLessThanOrEqual(TEMPORARY_BYTES);
    expect(session.pool.peaks.cacheWriteBytes).toBeLessThanOrEqual(CACHE_WRITE_BYTES);
  } finally {
    releaseWrite();
    await reader.close();
    session.pool.close();
    session.store.close();
  }
});

it("applies bounded backpressure above the detached spill cap and releases all credits cleanly on close", async () => {
  const blockCount = 80; // 14 MiB L2 + 6 MiB evictions (> 4 MiB detached cap)
  const payload = makePayload(blockCount);
  let releaseFirstBatch!: () => void;
  let paused = true;
  const firstGate = new Promise<void>(resolve => {releaseFirstBatch = () => {paused = false; resolve();};});
  const harness = createPersistentHarness(payload.byteLength, {
    writeGate: () => paused ? firstGate : Promise.resolve(),
  });
  stubRangeFetch(payload, "https://example.test/dsmbl.zip");

  const session = createSessionStack(2 * 1024 * 1024);
  const reader = new RangeReader("hard-pressure", makeObject(payload.byteLength), session.pool);
  try {
    const buf = new Uint8Array(BLOCK_BYTES);
    const streamDone = (async () => {
      for (let block = 0; block < blockCount; block++) {
        await reader.readInto(block * BLOCK_BYTES, buf);
        assertBlockSample(buf, block);
      }
      return "DONE";
    })();
    // Allow burst to reach hard backpressure cleanly without exceeding TEMPORARY_BYTES.
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(session.pool.peaks.temporaryBytes).toBeLessThanOrEqual(TEMPORARY_BYTES);
    // Releasing the paused OPFS batch immediately unblocks remaining foreground reads.
    releaseFirstBatch();
    expect(await streamDone).toBe("DONE");
    await session.store.drainOptionalWrites(2000);
    expect(harness.receipts.size).toBe(blockCount);
    expect(session.pool.stats.temporaryBytes).toBe(0);
    expect(session.pool.peaks.temporaryBytes).toBeLessThanOrEqual(TEMPORARY_BYTES);
  } finally {
    releaseFirstBatch();
    await reader.close();
    session.pool.close();
    session.store.close();
  }
});
