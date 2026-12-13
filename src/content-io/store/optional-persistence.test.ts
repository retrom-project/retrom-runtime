// @vitest-environment node
import {afterEach, expect, it, vi} from "vitest";
import {BlockPool, type BlockObject} from "../block-pool.js";
import {CACHE_WRITE_BYTES, TEMPORARY_BYTES} from "../fetch-policy.js";
import {RangeReader} from "../range-reader.js";
import {BLOCK_BYTES} from "../source.js";
import {WindowLoader} from "../window-loader.js";
import {arcadeZipFetchPolicy} from "../../provider/content-policies.js";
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

function createPersistentHarness(sizeBytes: number, options: {writeDelayMs?: number; failWriteBatchAt?: number} = {}) {
  const storage = new Uint8Array(sizeBytes);
  const receipts = new Map<number, BlockReceipt>();
  const generations = new Map<string, GenerationRecord>();
  let writeBatchCalls = 0;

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
    if (options.writeDelayMs) {
      await new Promise(resolve => setTimeout(resolve, options.writeDelayMs));
    }
    await baseWriteBatch(key, generation, writer, flush);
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
  vi.spyOn(locks, "data").mockImplementation(async (_k, _s, action) => action());
  vi.spyOn(locks, "use").mockResolvedValue(() => {});
  vi.spyOn(ContentGC.prototype, "collect").mockResolvedValue(0);
  vi.spyOn(StoreSelector.prototype, "select").mockResolvedValue({metadata, locks, data: opfs});
  vi.spyOn(StoreSelector.prototype, "degrade").mockResolvedValue(null);

  return {receipts, getWriteBatchCalls: () => writeBatchCalls};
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

function createSessionStack(l1Bytes: number) {
  const refs: {store?: ContentStoreManager; loader?: WindowLoader} = {};
  const pool: BlockPool = new BlockPool(
    l1Bytes,
    (object, index, signal) => refs.store!.read(object, index, signal),
    undefined,
    (object, signal) => refs.store!.prepare(object, signal),
    {
      policy: arcadeZipFetchPolicy,
      hasLocal: (object, index) => refs.store!.mayHaveLocal(object, index),
      hasPendingEvict: (keys) => refs.store!.hasPendingKeys(keys),
      beforeEvict: (keys, signal) => refs.store!.flushPendingKeys(keys, signal),
      local: (object, index, signal) => refs.store!.local(object, index, signal ?? new AbortController().signal),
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
