// @vitest-environment node
import {afterEach, expect, it, vi} from "vitest";
import {BlockPool, type BlockObject} from "../block-pool.js";
import {DEFAULT_FETCH_POLICY, fetchWindow} from "../fetch-policy.js";
import {BLOCK_BYTES} from "../source.js";
import {WindowLoader} from "../window-loader.js";
import {PersistentBacking, localDigest} from "./backing.js";
import {ContentLocks} from "./locks.js";
import {ContentStoreManager} from "./manager.js";
import {ContentMetadata} from "./metadata.js";
import {OPFSStore, type SyncAccess} from "./opfs.js";
import {StoreSelector} from "./selector.js";
import {ContentGC} from "./gc.js";
import type {Backing, BlockReceipt, GenerationRecord} from "./types.js";
import {fileSaveCodec} from "../../provider/file-save-codec.js";

afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals();});

it("OPFSStore.writeBatch and readMany reuse a single SyncAccessHandle and flush once", async () => {
  const storage = new Uint8Array(3 * BLOCK_BYTES);
  const openCount = {value: 0}, flushCount = {value: 0}, closeCount = {value: 0};
  const makeHandle = (): SyncAccess => {
    openCount.value++;
    return {
      read: (bytes, {at}) => {bytes.set(storage.subarray(at, at + bytes.length)); return bytes.length;},
      write: (bytes, {at}) => {storage.set(bytes, at); return bytes.length;},
      flush: () => {flushCount.value++;},
      close: () => {closeCount.value++;},
    };
  };
  const fileHandle = {createSyncAccessHandle: vi.fn(async () => makeHandle())};
  const dirHandle = {getFileHandle: vi.fn(async () => fileHandle)};
  const objectsDir = {getDirectoryHandle: vi.fn(async () => dirHandle)};
  const root = {getDirectoryHandle: vi.fn(async () => objectsDir)} as unknown as FileSystemDirectoryHandle;
  const store = new OPFSStore(root);
  const key = "a".repeat(64), gen = "00000000-0000-4000-8000-000000000000";
  const b0 = new Uint8Array(BLOCK_BYTES).fill(11);
  const b1 = new Uint8Array(BLOCK_BYTES).fill(22);
  const b2 = new Uint8Array(123).fill(33);
  const mk = (index: number, bytes: Uint8Array): BlockReceipt => ({
    objectKey: key, generation: gen, index, length: bytes.length, localSha256: localDigest(bytes),
    etag: null, provenance: "RANGE_VALIDATED", sourceAssurance: "TRUSTED_IMMUTABLE_INDEX",
    backend: "OPFS", location: store.location(key, gen), commitRevision: 1,
  });
  const r0 = mk(0, b0), r1 = mk(1, b1), r2 = mk(2, b2);
  await store.writeBatch(key, gen, async put => {
    put(r0, b0); put(r1, b1); put(r2, b2);
  });
  expect(openCount.value).toBe(1);
  expect(flushCount.value).toBe(1);
  expect(closeCount.value).toBe(1);

  const read = await store.readMany([r0, r1, r2], false);
  expect(openCount.value).toBe(2);
  expect(closeCount.value).toBe(2);
  expect(read.map(v => v instanceof Uint8Array ? v[0] : -1)).toEqual([11, 22, 33]);
});

it("PersistentBacking skips lock and metadata reads for blocks absent from knownBlocks", async () => {
  const key = "a".repeat(64), gen = "00000000-0000-4000-8000-000000000000";
  const bytes = new Uint8Array([7, 8, 9]);
  const object: BlockObject = {key, state: {generation: gen, pinnedEtag: null, revoked: false}, source: {
    identity: {kind: "INDEX_ENTRY", projectDigest: "b".repeat(64), logicalPath: "pac/vo.ypf"},
    sizeBytes: 3 * BLOCK_BYTES, url: "https://example.test/vo.ypf", purpose: "GAME",
    transport: "RANGE_REQUIRED", etagPolicy: "PIN_STRONG", contentLengthPolicy: "EXACT_IF_PRESENT",
  }};
  const generation: GenerationRecord = {objectKey: key, generation: gen, backend: "OPFS", state: "PARTIAL",
    pinnedEtag: null, completionAssurance: null, localSha256: null, committedBytes: 0, revision: 0, retiredAtMs: null};
  const metadata = new ContentMetadata({onversionchange: null} as IDBDatabase);
  const blockSpy = vi.spyOn(metadata, "block").mockResolvedValue(undefined);
  vi.spyOn(metadata, "generation").mockResolvedValue(generation);
  vi.spyOn(metadata, "update").mockImplementation(async (_k, _g, _r, change) => {
    change(generation); generation.revision++; return {...generation};
  });
  const locks = new ContentLocks();
  const lockSpy = vi.spyOn(locks, "data").mockImplementation(async (_k, _s, action) => action());
  const data = {backend: "OPFS" as const, location: () => "loc", read: vi.fn(async () => bytes), write: vi.fn(async () => {}), remove: async () => {}};
  const backing = new PersistentBacking({metadata, locks, data}, {
    generation, object: {key, ...generation, identity: object.source.identity, sizeBytes: object.source.sizeBytes,
      purpose: "GAME", sourceOrigin: "https://example.test", lastAccessMs: 0}}, object);
  backing.initKnownBlocks([]);
  const signal = new AbortController().signal;
  expect(await backing.read(0, signal)).toBeNull();
  expect((await backing.readMany([0, 1, 2], signal)).size).toBe(0);
  expect(lockSpy).not.toHaveBeenCalled();
  expect(blockSpy).not.toHaveBeenCalled();

  await backing.write(1, bytes, signal);
  expect(backing.hasKnownBlock(0)).toBe(false);
  expect(backing.hasKnownBlock(1)).toBe(true);
});

it("WindowLoader returns immediately in OPTIONAL mode while background batch write drains cleanly", async () => {
  const sizeBytes = 2 * BLOCK_BYTES;
  const payload = Uint8Array.from({length: sizeBytes}, (_, i) => i % 251);
  const object: BlockObject = {key: "c".repeat(64), state: {generation: crypto.randomUUID(), pinnedEtag: null, revoked: false}, source: {
    identity: {kind: "INDEX_ENTRY", projectDigest: "d".repeat(64), logicalPath: "pac/cg.ypf"},
    sizeBytes, url: "https://example.test/cg.ypf", purpose: "GAME",
    transport: "RANGE_REQUIRED", etagPolicy: "PIN_STRONG", contentLengthPolicy: "EXACT_IF_PRESENT",
  }};
  let releaseFlush!: () => void;
  const flushGate = new Promise<void>(resolve => {releaseFlush = resolve;});
  const written: number[] = [];
  const generation: GenerationRecord = {objectKey: object.key, generation: crypto.randomUUID(), backend: "OPFS", state: "PARTIAL",
    pinnedEtag: null, completionAssurance: null, localSha256: null, committedBytes: 0, revision: 0, retiredAtMs: null};
  const backingRecord: Backing = {generation, object: {key: object.key, ...generation, identity: object.source.identity,
    sizeBytes, purpose: "GAME", sourceOrigin: "https://example.test", lastAccessMs: 0}};
  const metadata = new ContentMetadata({onversionchange: null} as IDBDatabase);
  vi.spyOn(metadata, "attach").mockResolvedValue(backingRecord);
  vi.spyOn(metadata, "generation").mockImplementation(async () => ({...generation}));
  vi.spyOn(metadata, "generations").mockResolvedValue([]);
  vi.spyOn(metadata, "block").mockResolvedValue(undefined);
  vi.spyOn(metadata, "update").mockImplementation(async (_k, _g, _r, change) => {
    change(generation); generation.revision++; return {...generation};
  });
  const locks = new ContentLocks();
  vi.spyOn(locks, "data").mockImplementation(async (_k, _s, action) => action());
  vi.spyOn(locks, "use").mockResolvedValue(() => {});
  vi.spyOn(ContentGC.prototype, "collect").mockResolvedValue(0);
  let batchCalls = 0;
  vi.spyOn(StoreSelector.prototype, "select").mockResolvedValue({metadata, locks, data: {
    backend: "OPFS", location: () => "loc",
    read: async () => new Uint8Array(0),
    write: async () => {},
    writeBatch: async (_k, _g, writer) => {
      batchCalls++;
      await writer(receipt => {written.push(receipt.index);});
      await flushGate;
    },
    remove: async () => {},
  }});
  vi.stubGlobal("fetch", vi.fn(async () => {
    const response = new Response(payload, {status: 206, headers: {
      ETag: '"v1"', "Content-Length": String(sizeBytes), "Content-Range": `bytes 0-${sizeBytes - 1}/${sizeBytes}`,
    }});
    Object.defineProperty(response, "url", {value: object.source.url});
    return response;
  }));

  const pool = new BlockPool();
  const store = new ContentStoreManager("https://example.test", pool.credits, undefined, undefined, "OPTIONAL");
  const loader = new WindowLoader(store, pool.cache, (entry, index) => pool.key(entry, index));
  try {
    await store.prepare(object);
    const win = fetchWindow(sizeBytes, 0, {...DEFAULT_FETCH_POLICY, smallFileThresholdBytes: 0, networkWindowBytes: sizeBytes});
    const bytes = await loader.load(object, win, new AbortController().signal);
    expect(bytes.length).toBe(sizeBytes);
    // Populate L2 cache as BlockPool.acquire does synchronously after loader.load returns.
    for (let n = 0; n < win.blockCount; n++) {
      pool.cache.put(pool.key(object, n), bytes.subarray(n * BLOCK_BYTES, (n + 1) * BLOCK_BYTES));
    }
    // Load returned BEFORE the slow OPFS flush completed!
    expect(store.stats.optionalWrites).toBe(1);
    releaseFlush();
    await store.drainOptionalWrites(2000);
    expect(store.stats.optionalWrites).toBe(0);
    expect(batchCalls).toBe(1);
    expect(written).toEqual([0, 1]);
  } finally {pool.close(); store.close();}
});

it("fileSaveCodec validates base64 entries identically for valid and malformed strings", () => {
  const codec = fileSaveCodec({
    format: "test-save", maximum: 1024 * 1024, decodedMaximum: 1024 * 1024, deletions: false,
    invalid: "INVALID", noSave: "NO_SAVE", progress: () => true,
  });
  const make = (data: string) => ({format: "test-save", version: 1 as const, scope: "s", files: [{path: "a.sd", data}]});
  for (const valid of ["", "AAAA", "ab==", "abc=", "AZaz09+/"]) {
    const encoded = codec.encode(make(valid), "s");
    expect(codec.decode(encoded, "s").files[0]!.data).toBe(valid);
  }
  for (const bad of ["a", "ab", "abc", "====", "a===", "ab=c", "a=bc", "ab=+", "!!!!", "ab==cd=="]) {
    expect(() => codec.encode(make(bad), "s")).toThrow("INVALID");
  }
});

it("OPFSStore.readMany maps missing file NotFoundError to per-receipt errors so PersistentBacking marks receipts corrupt without degrading", async () => {
  const key = "e".repeat(64), gen = "00000000-0000-4000-8000-000000000001";
  const objectsDir = {getDirectoryHandle: vi.fn(async () => {throw new DOMException("missing", "NotFoundError");})};
  const root = {getDirectoryHandle: vi.fn(async () => objectsDir)} as unknown as FileSystemDirectoryHandle;
  const opfs = new OPFSStore(root);
  const bytes = new Uint8Array(BLOCK_BYTES).fill(7);
  const mk = (index: number): BlockReceipt => ({
    objectKey: key, generation: gen, index, length: bytes.length, localSha256: localDigest(bytes),
    etag: null, provenance: "RANGE_VALIDATED", sourceAssurance: "TRUSTED_IMMUTABLE_INDEX",
    backend: "OPFS", location: opfs.location(key, gen), commitRevision: 1,
  });
  const r0 = mk(0), r1 = mk(1);
  const rawReads = await opfs.readMany([r0, r1], false);
  expect(rawReads).toHaveLength(2);
  expect(rawReads.every(v => v instanceof DOMException && v.name === "NotFoundError")).toBe(true);

  const object: BlockObject = {key, state: {generation: gen, pinnedEtag: null, revoked: false}, source: {
    identity: {kind: "INDEX_ENTRY", projectDigest: "f".repeat(64), logicalPath: "pac/bg.ypf"},
    sizeBytes: 2 * BLOCK_BYTES, url: "https://example.test/bg.ypf", purpose: "GAME",
    transport: "RANGE_REQUIRED", etagPolicy: "PIN_STRONG", contentLengthPolicy: "EXACT_IF_PRESENT",
  }};
  const generation: GenerationRecord = {objectKey: key, generation: gen, backend: "OPFS", state: "PARTIAL",
    pinnedEtag: null, completionAssurance: null, localSha256: null, committedBytes: 2 * BLOCK_BYTES, revision: 1, retiredAtMs: null};
  const metadata = new ContentMetadata({onversionchange: null} as IDBDatabase);
  vi.spyOn(metadata, "generation").mockImplementation(async () => ({...generation}));
  vi.spyOn(metadata, "block").mockImplementation(async (_k, _g, idx) => idx === 0 ? r0 : idx === 1 ? r1 : undefined);
  const deleted: number[] = [];
  vi.spyOn(metadata, "update").mockImplementation(async (_k, _g, _r, change, block) => {
    change(generation); generation.revision++;
    if (block && "deleteIndex" in block) {deleted.push(block.deleteIndex);}
    return {...generation};
  });
  const locks = new ContentLocks();
  vi.spyOn(locks, "data").mockImplementation(async (_k, _s, action) => action());
  let corruptCount = 0;
  const backing = new PersistentBacking({metadata, locks, data: opfs}, {
    generation, object: {key, ...generation, identity: object.source.identity, sizeBytes: object.source.sizeBytes,
      purpose: "GAME", sourceOrigin: "https://example.test", lastAccessMs: 0}}, object, () => {corruptCount++;});
  backing.initKnownBlocks([0, 1]);
  const found = await backing.readMany([0, 1], new AbortController().signal);
  expect(found.size).toBe(0);
  expect(corruptCount).toBe(2);
  expect(deleted).toEqual([0, 1]);
  expect(backing.hasKnownBlock(0)).toBe(false);
  expect(backing.hasKnownBlock(1)).toBe(false);
});

it("PersistentBacking.writeMany reads each new block once and rewrites corrupt existing blocks", async () => {
  const key = "1".repeat(64), gen = "00000000-0000-4000-8000-000000000002";
  const b0 = new Uint8Array(BLOCK_BYTES).fill(42);
  const b1 = new Uint8Array(BLOCK_BYTES).fill(99);
  const object: BlockObject = {key, state: {generation: gen, pinnedEtag: null, revoked: false}, source: {
    identity: {kind: "INDEX_ENTRY", projectDigest: "2".repeat(64), logicalPath: "pac/se.ypf"},
    sizeBytes: 2 * BLOCK_BYTES, url: "https://example.test/se.ypf", purpose: "GAME",
    transport: "RANGE_REQUIRED", etagPolicy: "PIN_STRONG", contentLengthPolicy: "EXACT_IF_PRESENT",
  }};
  const generation: GenerationRecord = {objectKey: key, generation: gen, backend: "OPFS", state: "PARTIAL",
    pinnedEtag: null, completionAssurance: null, localSha256: null, committedBytes: BLOCK_BYTES, revision: 1, retiredAtMs: null};
  const staleReceipt: BlockReceipt = {
    objectKey: key, generation: gen, index: 0, length: BLOCK_BYTES, localSha256: localDigest(b0),
    etag: null, provenance: "RANGE_VALIDATED", sourceAssurance: "TRUSTED_IMMUTABLE_INDEX",
    backend: "OPFS", location: "loc", commitRevision: 1,
  };
  const metadata = new ContentMetadata({onversionchange: null} as IDBDatabase);
  vi.spyOn(metadata, "generation").mockImplementation(async () => ({...generation}));
  vi.spyOn(metadata, "block").mockImplementation(async (_k, _g, idx) => idx === 0 ? staleReceipt : undefined);
  vi.spyOn(metadata, "update").mockImplementation(async (_k, _g, _r, change) => {
    change(generation); generation.revision++; return {...generation};
  });
  const locks = new ContentLocks();
  vi.spyOn(locks, "data").mockImplementation(async (_k, _s, action) => action());
  const written: number[] = [];
  let corruptCount = 0;
  const data = {
    backend: "OPFS" as const, location: () => "loc",
    read: vi.fn(async () => {throw new DOMException("gone", "NotFoundError");}),
    write: vi.fn(async () => {}),
    writeBatch: vi.fn(async (_k: string, _g: string, writer: (put: (r: BlockReceipt, b: Uint8Array<ArrayBuffer>) => void) => Promise<void>) => {
      await writer(receipt => {written.push(receipt.index);});
    }),
    remove: async () => {},
  };
  const backing = new PersistentBacking({metadata, locks, data}, {
    generation, object: {key, ...generation, identity: object.source.identity, sizeBytes: object.source.sizeBytes,
      purpose: "GAME", sourceOrigin: "https://example.test", lastAccessMs: 0}}, object, () => {corruptCount++;});
  backing.initKnownBlocks([0]);
  const reads = [0, 0];
  await backing.writeMany([
    {index: 0, length: b0.length, read: async () => {reads[0]!++; return {bytes: b0, release: () => {}}; }},
    {index: 1, length: b1.length, read: async () => {reads[1]!++; return {bytes: b1, release: () => {}}; }},
  ], new AbortController().signal);
  expect(corruptCount).toBe(1);
  expect(written).toEqual([0, 1]);
  expect(reads[1]).toBe(1); // New block read exactly once (no redundant double slice).
  expect(backing.hasKnownBlock(0)).toBe(true);
  expect(backing.hasKnownBlock(1)).toBe(true);
});

it("WindowLoader persists synchronously while store.materializing() is active in OPTIONAL mode", async () => {
  const sizeBytes = 2 * BLOCK_BYTES;
  const payload = Uint8Array.from({length: sizeBytes}, (_, i) => (i * 7) % 251);
  const object: BlockObject = {key: "3".repeat(64), state: {generation: crypto.randomUUID(), pinnedEtag: null, revoked: false}, source: {
    identity: {kind: "INDEX_ENTRY", projectDigest: "4".repeat(64), logicalPath: "pac/mat.ypf"},
    sizeBytes, url: "https://example.test/mat.ypf", purpose: "GAME",
    transport: "RANGE_REQUIRED", etagPolicy: "PIN_STRONG", contentLengthPolicy: "EXACT_IF_PRESENT",
  }};
  const written: number[] = [];
  const generation: GenerationRecord = {objectKey: object.key, generation: crypto.randomUUID(), backend: "OPFS", state: "PARTIAL",
    pinnedEtag: null, completionAssurance: null, localSha256: null, committedBytes: 0, revision: 0, retiredAtMs: null};
  const backingRecord: Backing = {generation, object: {key: object.key, ...generation, identity: object.source.identity,
    sizeBytes, purpose: "GAME", sourceOrigin: "https://example.test", lastAccessMs: 0}};
  const metadata = new ContentMetadata({onversionchange: null} as IDBDatabase);
  vi.spyOn(metadata, "attach").mockResolvedValue(backingRecord);
  vi.spyOn(metadata, "generation").mockImplementation(async () => ({...generation}));
  vi.spyOn(metadata, "generations").mockResolvedValue([]);
  vi.spyOn(metadata, "block").mockResolvedValue(undefined);
  vi.spyOn(metadata, "update").mockImplementation(async (_k, _g, _r, change) => {
    change(generation); generation.revision++; return {...generation};
  });
  const locks = new ContentLocks();
  vi.spyOn(locks, "data").mockImplementation(async (_k, _s, action) => action());
  vi.spyOn(locks, "use").mockResolvedValue(() => {});
  vi.spyOn(ContentGC.prototype, "collect").mockResolvedValue(0);
  vi.spyOn(StoreSelector.prototype, "select").mockResolvedValue({metadata, locks, data: {
    backend: "OPFS", location: () => "loc",
    read: async () => new Uint8Array(0),
    write: async () => {},
    writeBatch: async (_k, _g, writer) => {await writer(receipt => {written.push(receipt.index);});},
    remove: async () => {},
  }});
  vi.stubGlobal("fetch", vi.fn(async () => {
    const response = new Response(payload, {status: 206, headers: {
      ETag: '"v1"', "Content-Length": String(sizeBytes), "Content-Range": `bytes 0-${sizeBytes - 1}/${sizeBytes}`,
    }});
    Object.defineProperty(response, "url", {value: object.source.url});
    return response;
  }));

  const pool = new BlockPool();
  const store = new ContentStoreManager("https://example.test", pool.credits, undefined, undefined, "OPTIONAL");
  const loader = new WindowLoader(store, pool.cache, (entry, index) => pool.key(entry, index));
  const releaseMat = store.materializing();
  try {
    await store.prepare(object);
    const win = fetchWindow(sizeBytes, 0, {...DEFAULT_FETCH_POLICY, smallFileThresholdBytes: 0, networkWindowBytes: sizeBytes});
    await loader.load(object, win, new AbortController().signal);
    expect(store.stats.optionalWrites).toBe(0);
    expect(written).toEqual([0, 1]);
  } finally {releaseMat(); pool.close(); store.close();}
});
