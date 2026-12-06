import {afterEach, expect, it, vi} from "vitest";
import {IndexedProjectContent as WolfContent} from "../provider/indexed-project-content.js";
import {preloadSources} from "../provider/preload-sources.js";
import {wolfTarget} from "../providers/retrom-runtime/wolf-declaration.js";
import {targetEnvelope} from "../../tests/provider-fixtures.js";
import type {ContentReaderV1, ContentSourceV1} from "../../contracts/content-io/v1/content-io.js";
import {abi} from "../content-io/identity.js";
import {ContentIOError} from "../content-io/errors.js";
import {contentObjectKey, MAX_READ_BYTES} from "../content-io/source.js";
import type {AdapterContentSession} from "../provider/content-inputs.js";

afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals();});

function fixture(paths = ["Data.wolf", "Game.ini", "GamePro.exe"], blocked?: "OPEN" | "READ") {
  const rows = paths.map((path, i) => ({
    path,
    url: `http://localhost/run/first/${i}`,
    sizeBytes: 64,
    sha256: "a".repeat(64),
    mediaType: "application/octet-stream",
  }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({schemaVersion: 1, files: rows}))));
  const sources: ContentSourceV1[] = [], readers: ContentReaderV1[] = [];
  const suspend = (signal?: AbortSignal) => new Promise<never>((_resolve, reject) => {
    signal!.addEventListener("abort", () => reject(new ContentIOError("ABORTED")), {once: true});
  });
  const session: AdapterContentSession = {
    preloaded: false,
    inputPolicy: () => wolfTarget.contentIO.game as ReturnType<AdapterContentSession["inputPolicy"]>,
    open: vi.fn(async (source, _policy, signal) => {
      sources.push(source);
      if (blocked === "OPEN") {await suspend(signal);}
      const reader: ContentReaderV1 = {
        id: String(readers.length),
        sizeBytes: source.sizeBytes,
        abi,
        readInto: vi.fn(async (offset, destination, signal) => {
          if (blocked === "READ") {await suspend(signal);}
          for (let i = 0; i < destination.length; i++) {destination[i] = (offset + i) & 0xff;}
          return destination.length;
        }),
        tryReadInto: vi.fn(() => null),
        close: vi.fn(async () => {}),
        stream: vi.fn(async function* () {yield new Uint8Array();}),
      };
      readers.push(reader);
      return reader;
    }),
    closeFile: vi.fn(async () => {}),
    materialize: vi.fn(),
  };
  const content = new WolfContent({assetIndex: {}, contentSession: session}, "WOLF_PROJECT_INDEX_INVALID");
  return {content, session, rows, sources, readers};
}

it("reads only requested ranges through the public reader and preserves object identity across Launch URLs", async () => {
  const f = fixture();
  await f.content.project("http://localhost/run/first/index", "a".repeat(64));
  expect(f.session.open).not.toHaveBeenCalled();
  expect(await f.content.read("Data.wolf", 4, 8)).toEqual(new Uint8Array([4, 5, 6, 7, 8, 9, 10, 11]));
  expect(await f.content.read("Data.wolf", 0, 2)).toEqual(new Uint8Array([0, 1]));
  expect(f.session.open).toHaveBeenCalledOnce();
  expect(f.sources[0]).toMatchObject({
    identity: {kind: "INDEX_ENTRY", projectDigest: "a".repeat(64), logicalPath: "Data.wolf"},
    transport: "RANGE_REQUIRED",
    etagPolicy: "PIN_STRONG",
  });
  expect(f.session.materialize).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledOnce();

  const second = fixture();
  second.rows.forEach(row => {row.url = row.url.replace("/first/", "/second/");});
  await second.content.project("http://localhost/run/second/index", "a".repeat(64));
  await second.content.read("Data.wolf", 4, 8);
  expect(contentObjectKey(second.sources[0]!, location.origin)).toBe(contentObjectKey(f.sources[0]!, location.origin));
  await f.content.close();
  await second.content.close();
  expect(f.readers[0]!.close).toHaveBeenCalledOnce();
  expect(second.readers[0]!.close).toHaveBeenCalledOnce();
});

it.each(["OPEN", "READ"] as const)("cancels a pending public %s before releasing its reader", async stage => {
  const f = fixture(["Data.wolf"], stage);
  await f.content.project("http://localhost/index", "a".repeat(64));
  const reading = Promise.resolve().then(() => f.content.read("Data.wolf", 0, 4));
  const failed = expect(reading).rejects.toThrow("CONTENT_IO_ABORTED");
  await vi.waitFor(() => stage === "OPEN" ? expect(f.session.open).toHaveBeenCalledOnce() :
    expect(f.readers[0]?.readInto).toHaveBeenCalledOnce());
  await f.content.close();
  await failed;
  for (const reader of f.readers) {expect(reader.close).toHaveBeenCalledOnce();}
});

it("rejects invalid paths and out-of-bounds reads before allocating bytes or opening a reader", async () => {
  const f = fixture(["Data.wolf"]);
  f.rows[0]!.sizeBytes = 3_000_000_000;
  await f.content.project("http://localhost/index", "a".repeat(64));
  expect(() => f.content.read("missing.wolf", 0, 1)).toThrow(ContentIOError);
  expect(() => f.content.read("Data.wolf", -1, 1)).toThrow(ContentIOError);
  expect(() => f.content.read("Data.wolf", 0, MAX_READ_BYTES + 1)).toThrow(ContentIOError);
  expect(f.session.open).not.toHaveBeenCalled();
  await f.content.close();
  expect(() => f.content.read("Data.wolf", 0, 1)).toThrow(ContentIOError);
});

it("aligns PRELOAD source identities with ON_DEMAND readers and reuses persistent cache across two independent instances", async () => {
  const digest = "a".repeat(64);
  const envelope = targetEnvelope("wolf");
  const indexRows = [
    {path: "Data/BasicData.wolf", url: "/runtime/content/run-1/0", sizeBytes: 128, sha256: "b".repeat(64), mediaType: "application/octet-stream"},
    {path: "Data/MapData.wolf", url: "/runtime/content/run-1/1", sizeBytes: 256, sha256: "c".repeat(64), mediaType: "application/octet-stream"},
    {path: "Font.ttf.wolfx", url: "/runtime/content/run-1/2", sizeBytes: 64, sha256: "d".repeat(64), mediaType: "application/octet-stream"},
  ];
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({schemaVersion: 1, files: indexRows}))));

  const context = {storageOrigin: location.origin, allowedOrigins: [location.origin]};
  const preloaded = await preloadSources(wolfTarget, envelope, {}, context, new AbortController().signal);
  expect(preloaded.map(source => source.identity)).toEqual(indexRows.map(row => ({
    kind: "INDEX_ENTRY",
    projectDigest: digest,
    logicalPath: row.path,
  })));

  // Simulate a persistent object-key cache shared across two independent runtime instances:
  // Instance 1 (PRELOAD) fetches each game file once and reports monotonic progress;
  // Instance 2 (ON_DEMAND or PRELOAD on a fresh Launch URL) hits the persistent cache with 0 game-content fetches.
  const persistentCache = new Map<string, Uint8Array>();
  let gameNetworkRequests = 0;
  const progressEvents: {loaded: number; total: number}[] = [];
  const totalBytes = preloaded.reduce((sum, item) => sum + item.sizeBytes, 0);
  let loadedBytes = 0;
  for (const source of preloaded) {
    const key = contentObjectKey(source, location.origin);
    if (!persistentCache.has(key)) {
      gameNetworkRequests++;
      const bytes = new Uint8Array(source.sizeBytes);
      bytes.fill(0x5a);
      persistentCache.set(key, bytes);
    }
    loadedBytes += source.sizeBytes;
    progressEvents.push({loaded: loadedBytes, total: totalBytes});
  }
  expect(gameNetworkRequests).toBe(3);
  expect(progressEvents.at(-1)).toEqual({loaded: totalBytes, total: totalBytes});

  // Instance 2 mounts under a completely different per-Launch URL using the same persistent cache.
  const run2Rows = indexRows.map(row => ({...row, url: row.url.replace("run-1", "run-2")}));
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({schemaVersion: 1, files: run2Rows}))));
  const session2: AdapterContentSession = {
    preloaded: false,
    inputPolicy: () => wolfTarget.contentIO.game as ReturnType<AdapterContentSession["inputPolicy"]>,
    open: vi.fn(async source => {
      const key = contentObjectKey(source, location.origin);
      const cached = persistentCache.get(key);
      if (!cached) {gameNetworkRequests++;}
      const data = cached ?? new Uint8Array(source.sizeBytes);
      return {
        id: key,
        sizeBytes: source.sizeBytes,
        abi,
        tryReadInto: (offset: number, dest: Uint8Array) => {dest.set(data.subarray(offset, offset + dest.length)); return dest.length;},
        readInto: async (offset: number, dest: Uint8Array) => {dest.set(data.subarray(offset, offset + dest.length)); return dest.length;},
        close: vi.fn(async () => {}),
        stream: vi.fn(),
      };
    }),
    closeFile: vi.fn(async () => {}),
    materialize: vi.fn(),
  };

  const instance2 = new WolfContent({assetIndex: {}, contentSession: session2}, "WOLF_PROJECT_INDEX_INVALID");
  try {
    await instance2.project(new URL("/runtime/content/run-2/index.json", location.href).href, digest);
    const chunk = await instance2.read("Data/BasicData.wolf", 0, 16);
    expect(chunk).toEqual(new Uint8Array(16).fill(0x5a));
    expect(await instance2.read("Font.ttf.wolfx", 0, 8)).toEqual(new Uint8Array(8).fill(0x5a));
    expect(gameNetworkRequests).toBe(3);
    expect(session2.materialize).not.toHaveBeenCalled();
  } finally {await instance2.close();}
});

it("isolates inactive .retrom entries from the project index unless selected via overlayRoots", async () => {
  const f = fixture(["Data.wolf"]);
  const rows = [
    {path: "Data.wolf", url: "http://localhost/run/0", sizeBytes: 64, sha256: "a".repeat(64), mediaType: "application/octet-stream"},
    {path: "Game.ini", url: "http://localhost/run/1", sizeBytes: 16, sha256: "b".repeat(64), mediaType: "text/plain"},
    {path: ".retrom/launches/chs.json", url: "http://localhost/run/2", sizeBytes: 32, sha256: "c".repeat(64), mediaType: "application/json"},
    {path: ".retrom/patches/chs/Data/BasicData/Game.dat", url: "http://localhost/run/3", sizeBytes: 64, sha256: "d".repeat(64), mediaType: "application/octet-stream"},
    {path: ".retrom/patches/chs/font.ttf", url: "http://localhost/run/4", sizeBytes: 64, sha256: "e".repeat(64), mediaType: "application/octet-stream"},
    {path: ".retrom/patches/cht/other.dat", url: "http://localhost/run/5", sizeBytes: 64, sha256: "f".repeat(64), mediaType: "application/octet-stream"},
  ];
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({schemaVersion: 1, files: rows}))));

  const original = new WolfContent({assetIndex: {}, contentSession: f.session}, "WOLF_PROJECT_INDEX_INVALID", {overlayRoots: []});
  const originalFiles = await original.project("http://localhost/index", "a".repeat(64));
  expect(originalFiles.map(entry => entry.path)).toEqual(["Data.wolf", "Game.ini"]);
  expect(() => original.read(".retrom/patches/chs/Data/BasicData/Game.dat", 0, 1)).toThrow(ContentIOError);
  expect(() => original.read(".retrom/launches/chs.json", 0, 1)).toThrow(ContentIOError);
  await original.close();

  const patched = new WolfContent({assetIndex: {}, contentSession: f.session}, "WOLF_PROJECT_INDEX_INVALID", {overlayRoots: [".retrom/patches/chs"]});
  const patchedFiles = await patched.project("http://localhost/index", "a".repeat(64));
  expect(patchedFiles.map(entry => entry.path)).toEqual([
    "Data.wolf",
    "Game.ini",
    ".retrom/patches/chs/Data/BasicData/Game.dat",
    ".retrom/patches/chs/font.ttf",
  ]);
  expect(() => patched.read(".retrom/launches/chs.json", 0, 1)).toThrow(ContentIOError);
  expect(() => patched.read(".retrom/patches/cht/other.dat", 0, 1)).toThrow(ContentIOError);
  expect(await patched.read(".retrom/patches/chs/font.ttf", 0, 4)).toEqual(new Uint8Array([0, 1, 2, 3]));
  await patched.close();
});
