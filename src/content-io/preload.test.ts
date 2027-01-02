// @vitest-environment node
import {createHash} from "node:crypto";
import {afterEach, expect, it, vi} from "vitest";
import {ContentPreloader} from "./preload.js";
import {ContentGC} from "./store/gc.js";
import {ContentLocks} from "./store/locks.js";
import {ContentMetadata} from "./store/metadata.js";
import {CacheBlockStore} from "./store/cache-storage.js";
import {OPFSStore} from "./store/opfs.js";
import {StoreSelector} from "./store/selector.js";
import {BLOCK_BYTES} from "./source.js";
import type {Backing, BlockReceipt, GenerationRecord} from "./store/types.js";

afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals();});

it("refuses to download when persistent storage is unavailable", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const loader = new ContentPreloader({storageOrigin: "https://example.test", allowedOrigins: ["https://example.test"]});
  const report = vi.fn();
  try {
    await expect(loader.prepare([{
      identity: {kind: "FILE_SHA256", sha256: "a".repeat(64)}, sizeBytes: 3,
      url: "https://example.test/game", purpose: "GAME", transport: "RANGE_REQUIRED",
      etagPolicy: "EXPECTED_SHA256", contentLengthPolicy: "EXACT_IF_PRESENT",
    }], report)).rejects.toThrow("CONTENT_IO_CACHE_UNAVAILABLE");
    expect(fetcher).not.toHaveBeenCalled();
    expect(report.mock.calls.every(([loaded]) => loaded === 0)).toBe(true);
  } finally {loader.close();}
});

it("cancellation before preparation performs no fetch or completion", async () => {
  const loader = new ContentPreloader({storageOrigin: "https://example.test", allowedOrigins: ["https://example.test"]});
  loader.close();
  await expect(loader.prepare([], vi.fn())).rejects.toThrow("CONTENT_IO_ABORTED");
});

it("OPFSStore.present checks file existence and exact byte size without reading file contents", async () => {
  const key = "a".repeat(64), gen = "00000000-0000-4000-8000-000000000001";
  let fileSize: number | "MISSING" = 1024;
  const fileHandle = {
    getFile: vi.fn(async () => {
      if (fileSize === "MISSING") {throw new DOMException("missing", "NotFoundError");}
      return {size: fileSize} as File;
    }),
  };
  const dirHandle = {getFileHandle: vi.fn(async () => fileHandle)};
  const objectsDir = {getDirectoryHandle: vi.fn(async () => dirHandle)};
  const root = {getDirectoryHandle: vi.fn(async () => objectsDir)} as unknown as FileSystemDirectoryHandle;
  const store = new OPFSStore(root);

  expect(await store.present(key, gen, 0)).toBe(true);
  expect(fileHandle.getFile).not.toHaveBeenCalled();
  expect(await store.present(key, gen, 1024)).toBe(true);
  expect(await store.present(key, gen, 2048)).toBe(false);
  fileSize = "MISSING";
  expect(await store.present(key, gen, 1024)).toBe(false);
});

it("CacheBlockStore.present checks first and last block response headers without reading bodies", async () => {
  const key = "b".repeat(64), gen = "00000000-0000-4000-8000-000000000002";
  const entries = new Map<string, Response>();
  const cache = {match: vi.fn(async (url: string) => entries.get(url))} as unknown as Cache;
  const store = new CacheBlockStore(cache, "https://example.test");
  const size = BLOCK_BYTES + 17;
  const headerResponse = (length: number) => new Response(null, {
    status: 200,
    headers: {"x-content-io-version": "1", "content-length": String(length)},
  });

  expect(await store.present(key, gen, 0)).toBe(true);
  expect(await store.present(key, gen, size)).toBe(false);
  entries.set(store.location(key, gen, 0), headerResponse(BLOCK_BYTES));
  expect(await store.present(key, gen, size)).toBe(false);
  entries.set(store.location(key, gen, 1), headerResponse(17));
  expect(await store.present(key, gen, size)).toBe(true);
});

it.each(["COMPLETE", "PARTIAL"] as const)("re-downloads a stale %s metadata entry whose OPFS data file was cleared", async initialState => {
  const payload = Uint8Array.from({length: 4096}, (_, i) => (i * 19 + 7) & 0xff);
  const digest = createHash("sha256").update(payload).digest("hex");
  const source = {
    identity: {kind: "INDEX_ENTRY" as const, projectDigest: "f".repeat(64), logicalPath: "Bgm.pac"},
    sizeBytes: payload.length,
    url: "https://example.test/Bgm.pac",
    purpose: "GAME" as const,
    transport: "WHOLE_ALLOWED" as const,
    etagPolicy: "PIN_STRONG" as const,
    contentLengthPolicy: "EXACT_IF_PRESENT" as const,
  };
  const staleGenId = "00000000-0000-4000-8000-0000000000aa";
  const generations = new Map<string, GenerationRecord>();
  const receipts = new Map<string, BlockReceipt>();
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  let current: Backing | undefined;

  const metadata = new ContentMetadata({onversionchange: null} as IDBDatabase);
  vi.spyOn(metadata, "attach").mockImplementation(async (key, src, backend) => {
    if (!current) {
      const stale: GenerationRecord = {
        objectKey: key, generation: staleGenId, backend, state: initialState,
        pinnedEtag: "\"stale-etag\"", completionAssurance: initialState === "COMPLETE" ? "TRUSTED_IMMUTABLE_INDEX" : null,
        localSha256: initialState === "COMPLETE" ? digest : null,
        committedBytes: initialState === "COMPLETE" ? payload.length : 1024, revision: 1, retiredAtMs: null,
      };
      generations.set(staleGenId, stale);
      current = {
        generation: stale,
        object: {key, ...stale, identity: src.identity, sizeBytes: src.sizeBytes, purpose: src.purpose, sourceOrigin: "https://example.test", lastAccessMs: 0},
      };
      return structuredClone(current);
    }
    if (current.generation.state !== "QUARANTINED") {return structuredClone(current);}
    const fresh: GenerationRecord = {
      objectKey: key, generation: crypto.randomUUID(), backend, state: "PARTIAL",
      pinnedEtag: null, completionAssurance: null, localSha256: null, committedBytes: 0, revision: 0, retiredAtMs: null,
    };
    generations.set(fresh.generation, fresh);
    current = {
      generation: fresh,
      object: {key, ...fresh, identity: src.identity, sizeBytes: src.sizeBytes, purpose: src.purpose, sourceOrigin: "https://example.test", lastAccessMs: 0},
    };
    return structuredClone(current);
  });
  vi.spyOn(metadata, "generation").mockImplementation(async (_k, genId) => structuredClone(generations.get(genId)));
  vi.spyOn(metadata, "generations").mockImplementation(async () => structuredClone([...generations.values()]));
  vi.spyOn(metadata, "block").mockImplementation(async (_k, genId, idx) => structuredClone(receipts.get(`${genId}:${idx}`)));
  vi.spyOn(metadata, "update").mockImplementation(async (_k, genId, revision, change, block) => {
    const rec = generations.get(genId)!;
    if (rec.revision !== revision || rec.state === "QUARANTINED") {throw new Error("invalid revision");}
    change(rec); rec.revision++;
    if (block && !("deleteIndex" in block)) {receipts.set(`${genId}:${block.index}`, {...block, commitRevision: rec.revision});}
    if (current?.generation.generation === genId) {current.generation = rec; current.object.state = rec.state; current.object.revision = rec.revision;}
    return structuredClone(rec);
  });

  const locks = new ContentLocks();
  vi.spyOn(locks, "data").mockImplementation(async (_k, _s, action) => action());
  vi.spyOn(locks, "use").mockResolvedValue(() => {});
  vi.spyOn(ContentGC.prototype, "collect").mockResolvedValue(0);
  vi.spyOn(StoreSelector.prototype, "select").mockResolvedValue({
    metadata, locks,
    data: {
      backend: "OPFS",
      location: (_k, genId, idx) => `${genId}:${idx}`,
      read: async receipt => {
        const stored = files.get(receipt.generation);
        if (!stored) {throw new DOMException("missing", "NotFoundError");}
        return stored.slice();
      },
      write: async (receipt, bytes) => {files.set(receipt.generation, bytes.slice());},
      remove: async () => {},
      file: async (_k, genId) => {
        const stored = files.get(genId);
        if (!stored) {throw new DOMException("missing", "NotFoundError");}
        return new File([stored], `${genId}.data`);
      },
      present: async (_k, genId, sizeBytes) => {
        const stored = files.get(genId);
        return Boolean(stored && stored.byteLength === sizeBytes);
      },
    },
  });

  const fetchMock = vi.fn(async () => {
    const response = new Response(payload, {status: 200, headers: {"Content-Length": String(payload.length), ETag: "\"fresh-etag\""}});
    Object.defineProperty(response, "url", {value: source.url});
    return response;
  });
  vi.stubGlobal("fetch", fetchMock);

  const loader = new ContentPreloader({storageOrigin: "https://example.test", allowedOrigins: ["https://example.test"]});
  try {
    await loader.prepare([source], () => {});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(generations.get(staleGenId)?.state).toBe("QUARANTINED");
    const active = [...generations.values()].find(g => g.generation !== staleGenId);
    expect(active?.state).toBe("COMPLETE");
    expect(files.get(active!.generation)).toEqual(payload);
    expect(loader.stats.networkBytes).toBe(payload.length);
    expect(loader.stats.cacheHitBytes).toBe(0);
  } finally {loader.close();}
});
