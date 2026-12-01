import {afterEach, expect, it, vi} from "vitest";
import {rangePolicy} from "../provider/content-policies.js";
import {contentHash} from "../runtime/identity.js";
import {CatSystem2Content} from "./content.js";
import {BLOCK_BYTES, MAX_READ_BYTES} from "../content-io/source.js";
import {BlockPool, type BlockObject} from "../content-io/block-pool.js";
import {DEFAULT_FETCH_POLICY} from "../content-io/fetch-policy.js";
import {RangeReader} from "../content-io/range-reader.js";
import {ContentIOError} from "../content-io/errors.js";
import {bindTargetContent} from "../provider/target-content.js";
import {catsystem2Target} from "../providers/retrom-runtime/catsystem2-declaration.js";
import type {ContentSourceV1, ManagedInputPolicyV1} from "../../contracts/content-io/v1/content-io.js";

const indexURL = new URL("/api/v1/runs/one/resources/index/game", location.href).href;
const files = [{path: "config/startup.xml", sizeBytes: 24, sha256: "b".repeat(64),
  url: "/api/v1/runs/one/resources/startup", mediaType: "text/xml"},
{path: "game.int", sizeBytes: 10_000_000, sha256: "a".repeat(64),
  url: "/api/v1/runs/one/resources/archive", mediaType: "application/octet-stream"}];
const treeDigest = (entries = files) => contentHash(entries.map(file => ({...file, logicalKey: file.path, name: file.path})), "TREE");

function fixture(entries = files) {
  const fetch = vi.fn(async () => Response.json({schemaVersion: 1, files: entries}));
  vi.stubGlobal("fetch", fetch);
  const policy = rangePolicy("ASYNC", 32 * 1024 * 1024);
  const reader = {sizeBytes: 10_000_000, readInto: vi.fn(async (offset: number, destination: Uint8Array) => {
    destination.fill(offset); return destination.length;
  }), tryReadInto: vi.fn(() => null), close: vi.fn(async () => {})};
  const open = vi.fn(async () => reader as never);
  const content = new CatSystem2Content({assetIndex: {}, contentSession: {open, inputPolicy: () => policy,
    materialize: vi.fn(), closeFile: vi.fn()}});
  return {content, fetch, open, reader};
}

afterEach(() => vi.unstubAllGlobals());

it("validates the tree without reading bytes and reads exact ranges by the PRELOAD-compatible file identity", async () => {
  const f = fixture();
  const mounted = await f.content.load(indexURL, treeDigest());
  expect(f.open).not.toHaveBeenCalled();
  const archive = mounted.get("game.int")!;
  await expect(archive.read(17, 3)).resolves.toEqual(Uint8Array.of(17, 17, 17));
  await expect(archive.read(5, 2)).resolves.toEqual(Uint8Array.of(5, 5));
  expect(f.open).toHaveBeenCalledOnce();
  expect(f.open).toHaveBeenCalledWith(expect.objectContaining({identity: {kind: "INDEX_ENTRY", logicalPath: "game.int",
    projectDigest: treeDigest()}, transport: "RANGE_REQUIRED", purpose: "GAME"}), expect.anything(), expect.anything());
  expect(f.reader.readInto.mock.calls.map(([offset, bytes]) => [offset, bytes.length])).toEqual([[17, 3], [5, 2]]);
  await f.content.close();
  expect(f.reader.close).toHaveBeenCalledOnce();
  await expect(archive.read(1, 1)).rejects.toThrow();
});

it("reads a larger core range in public Content I/O requests while preserving exact bytes", async () => {
  const count = MAX_READ_BYTES + 7;
  const entries = [...files.slice(0, 1), {...files[1], sizeBytes: count + 50}];
  const f = fixture(entries);
  const archive = (await f.content.load(indexURL, treeDigest(entries))).get("game.int")!;
  f.reader.readInto.mockImplementationOnce(async (_offset, destination) => {
    destination.fill(123); return destination.length;
  });
  const bytes = await archive.read(11, count);
  expect(bytes.length).toBe(count);
  expect([bytes[0], bytes[MAX_READ_BYTES - 1], bytes[MAX_READ_BYTES], bytes.at(-1)]).toEqual([123, 123, 11, 11]);
  expect(f.reader.readInto.mock.calls.map(([offset, part]) => [offset, part.length])).toEqual([[11, MAX_READ_BYTES], [MAX_READ_BYTES + 11, 7]]);
  await expect(archive.read(51, count)).rejects.toThrow("CONTENT_IO_BOUNDS");
  await f.content.close();
});

it("stops a large logical read when its caller cancels between bounded requests", async () => {
  const entries = [...files.slice(0, 1), {...files[1], sizeBytes: MAX_READ_BYTES + 10}];
  const f = fixture(entries), controller = new AbortController();
  const archive = (await f.content.load(indexURL, treeDigest(entries))).get("game.int")!;
  f.reader.readInto.mockImplementationOnce(async (_offset, destination) => {
    controller.abort(); return destination.length;
  });
  await expect(archive.read(0, MAX_READ_BYTES + 10, controller.signal)).rejects.toThrow("CONTENT_IO_ABORTED");
  expect(f.reader.readInto).toHaveBeenCalledOnce();
  await f.content.close();
});

it("opens a leased movie on demand for the same ranged object used by project reads and PRELOAD", async () => {
  const movie = {...files[0], path: "intro.mp4", mediaType: "video/mp4"};
  const entries = [movie];
  const digest = treeDigest(entries);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({schemaVersion: 1, files: entries})));
  const blob = new Blob([new Uint8Array(movie.sizeBytes)]);
  const release = vi.fn(async () => {});
  const close = vi.fn(async () => {});
  let openedPolicy: ManagedInputPolicyV1;
  const open = vi.fn(async (_source: ContentSourceV1, policy: ManagedInputPolicyV1) => {
    openedPolicy = policy;
    return {id: "movie", close};
  });
  const materialize = vi.fn(async () => {
    if (openedPolicy.result !== "BLOB") {throw new ContentIOError("SOURCE_INVALID");}
    return {kind: "BLOB", blob, receipt: {localSha256: movie.sha256}, release};
  });
  const content = new CatSystem2Content({assetIndex: {}, contentSession: bindTargetContent(
    {open, materialize, closeFile: vi.fn()} as never, catsystem2Target)});

  const mounted = (await content.load(indexURL, digest)).get(movie.path)!;
  expect(open).not.toHaveBeenCalled();
  const prepared = await mounted.movieBlob("video/mp4");
  expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({identity: {kind: "INDEX_ENTRY",
    projectDigest: digest, logicalPath: movie.path}, transport: "RANGE_REQUIRED", purpose: "GAME"}),
  expect.objectContaining({mode: "ON_OPEN", bridge: "NONE", result: "BLOB"}), expect.any(AbortSignal));
  expect(materialize).toHaveBeenCalledExactlyOnceWith("movie", {kind: "BLOB", maxBytes: movie.sizeBytes}, expect.any(AbortSignal));
  expect(prepared.blob).toMatchObject({type: "video/mp4", size: movie.sizeBytes});
  expect(close).toHaveBeenCalledOnce();
  prepared.release();
  await content.close();
  expect(release).toHaveBeenCalledOnce();
});

it.each(["changed digest", "case collision", "external origin"]) ("rejects an index with %s before opening readers", async issue => {
  const entries = structuredClone(files);
  if (issue === "changed digest") {entries[0].sha256 = "c".repeat(64);}
  if (issue === "case collision") {entries.push({...entries[1], path: "gAmE.INT"});}
  if (issue === "external origin") {entries[0].url = "https://elsewhere.test/game";}
  const f = fixture(entries);
  await expect(f.content.load(indexURL, issue === "changed digest" ? treeDigest() : treeDigest(entries))).rejects.toThrow();
  expect(f.open).not.toHaveBeenCalled();
  await f.content.close();
});

it("probes .int archive headers with a bounded 256 KiB fetch policy instead of 2-5 MiB cold-start amplification", async () => {
  expect(catsystem2Target.fetchPolicy).toEqual({smallFileThresholdBytes: BLOCK_BYTES, networkWindowBytes: BLOCK_BYTES});
  const policy = catsystem2Target.fetchPolicy ?? DEFAULT_FETCH_POLICY;
  const loadedBytes: number[] = [];
  const pool = new BlockPool(0, undefined, undefined, undefined, {
    policy,
    local: async () => null,
    load: async (_object, window) => {loadedBytes.push(window.length); return new Uint8Array(window.length);},
  });
  const sizes = [1024 * 1024, 3 * 1024 * 1024, 5 * 1024 * 1024, 12 * 1024 * 1024];
  const readers = sizes.map((sizeBytes, index) => {
    const object: BlockObject = {
      key: `archive-${index}`,
      state: {generation: "one", pinnedEtag: null, revoked: false},
      source: {
        identity: {kind: "INDEX_ENTRY", projectDigest: "a".repeat(64), logicalPath: `pack${index}.int`},
        sizeBytes, url: `https://example.test/pack${index}.int`, purpose: "GAME",
        transport: "RANGE_REQUIRED", etagPolicy: "PIN_STRONG", contentLengthPolicy: "EXACT_IF_PRESENT",
      },
    };
    return new RangeReader(`r-${index}`, object, pool);
  });
  try {
    for (const reader of readers) {
      await reader.readInto(0, new Uint8Array(8));
      await reader.readInto(8, new Uint8Array(4096));
    }
    for (let i = 0; i < 20; i++) {await Promise.resolve();}
    expect(loadedBytes).toEqual([BLOCK_BYTES, BLOCK_BYTES, BLOCK_BYTES, BLOCK_BYTES]);
    expect(pool.stats.lruBytes).toBe(4 * BLOCK_BYTES);
  } finally {
    await Promise.all(readers.map(reader => reader.close()));
    pool.close();
  }
});
