import {afterEach, expect, it, vi} from "vitest";
import {IndexedProjectContent as OpenShiinaContent} from "../provider/indexed-project-content.js";
import {shiinaTarget} from "../providers/retrom-runtime/openshiina-declaration.js";
import type {ContentReaderV1, ContentSourceV1} from "../../contracts/content-io/v1/content-io.js";
import {abi} from "../content-io/identity.js";
import {ContentIOError} from "../content-io/errors.js";
import {contentObjectKey, MAX_READ_BYTES} from "../content-io/source.js";
import type {AdapterContentSession} from "../provider/content-inputs.js";

afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals();});

function fixture(count = 3, blocked?: "OPEN" | "READ") {
  const rows = Array.from({length: count}, (_, i) => ({
    path: `GAME_${i}.WAR`,
    url: `http://localhost/run/first/${i}`,
    sizeBytes: 3,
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
    inputPolicy: () => shiinaTarget.contentIO.game as ReturnType<AdapterContentSession["inputPolicy"]>,
    open: vi.fn(async (source, _policy, signal) => {
      sources.push(source);
      if (blocked === "OPEN") {await suspend(signal);}
      const reader: ContentReaderV1 = {
        id: String(readers.length),
        sizeBytes: source.sizeBytes,
        abi,
        readInto: vi.fn(async (offset, destination, signal) => {
          if (blocked === "READ") {await suspend(signal);}
          for (let i = 0; i < destination.length; i++) {destination[i] = offset + i;}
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
  const content = new OpenShiinaContent({assetIndex: {}, contentSession: session}, "OPENSHIINA_PROJECT_INDEX_INVALID");
  return {content, session, rows, sources, readers};
}

it("reads only requested ranges through the public reader and preserves identity across Launch URLs", async () => {
  const f = fixture();
  await f.content.project("http://localhost/run/first/index", "a".repeat(64));
  expect(f.session.open).not.toHaveBeenCalled();
  expect(await f.content.read("GAME_1.WAR", 1, 2)).toEqual(new Uint8Array([1, 2]));
  expect(await f.content.read("GAME_1.WAR", 0, 1)).toEqual(new Uint8Array([0]));
  expect(f.session.open).toHaveBeenCalledOnce();
  expect(f.sources[0]).toMatchObject({
    identity: {kind: "INDEX_ENTRY", projectDigest: "a".repeat(64), logicalPath: "GAME_1.WAR"},
    transport: "RANGE_REQUIRED",
    etagPolicy: "PIN_STRONG",
  });
  expect(f.session.materialize).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledOnce();
  const second = fixture();
  second.rows.forEach(row => {row.url = row.url.replace("/first/", "/second/");});
  await second.content.project("http://localhost/run/second/index", "a".repeat(64));
  await second.content.read("GAME_1.WAR", 1, 2);
  expect(contentObjectKey(second.sources[0]!, location.origin)).toBe(contentObjectKey(f.sources[0]!, location.origin));
  await f.content.close();
  await second.content.close();
  expect(f.readers[0]!.close).toHaveBeenCalledOnce();
  expect(second.readers[0]!.close).toHaveBeenCalledOnce();
});

it.each(["OPEN", "READ"] as const)("cancels a pending public %s before releasing its reader", async stage => {
  const f = fixture(1, stage);
  await f.content.project("http://localhost/index", "a".repeat(64));
  const reading = Promise.resolve().then(() => f.content.read("GAME_0.WAR", 0, 1));
  const failed = expect(reading).rejects.toThrow("CONTENT_IO_ABORTED");
  await vi.waitFor(() => stage === "OPEN" ? expect(f.session.open).toHaveBeenCalledOnce() :
    expect(f.readers[0]?.readInto).toHaveBeenCalledOnce());
  await f.content.close();
  await failed;
  for (const reader of f.readers) {expect(reader.close).toHaveBeenCalledOnce();}
});

it("rejects invalid paths and ranges before allocating bytes or opening a reader", async () => {
  const f = fixture(1);
  f.rows[0]!.sizeBytes = 3_000_000_000;
  await f.content.project("http://localhost/index", "a".repeat(64));
  expect(() => f.content.read("missing", 0, 1)).toThrow(ContentIOError);
  expect(() => f.content.read("GAME_0.WAR", -1, 1)).toThrow(ContentIOError);
  expect(() => f.content.read("GAME_0.WAR", 0, MAX_READ_BYTES + 1)).toThrow(ContentIOError);
  expect(f.session.open).not.toHaveBeenCalled();
  await f.content.close();
  expect(() => f.content.read("GAME_0.WAR", 0, 1)).toThrow(ContentIOError);
});

it("keeps a complete preload on the same reader path instead of rematerializing a directory", async () => {
  const f = fixture();
  Object.assign(f.session, {preloaded: true});
  await f.content.project("http://localhost/index", "a".repeat(64));
  expect(f.session.open).not.toHaveBeenCalled();
  expect(await f.content.read("GAME_0.WAR", 1, 1)).toEqual(new Uint8Array([1]));
  expect(f.session.materialize).not.toHaveBeenCalled();
  await f.content.close();
});

it("filters inactive .retrom entries from the project index when overlayRoots filtering is enabled", async () => {
  const f = fixture(1);
  const rows = [
    {path: "RIO.INI", url: "http://localhost/run/0", sizeBytes: 3, sha256: "a".repeat(64), mediaType: "application/octet-stream"},
    {path: "GAME_0.WAR", url: "http://localhost/run/1", sizeBytes: 3, sha256: "b".repeat(64), mediaType: "application/octet-stream"},
    {path: ".retrom/launches/chs.json", url: "http://localhost/run/2", sizeBytes: 3, sha256: "c".repeat(64), mediaType: "application/json"},
    {path: ".retrom/patches/chs/sjs.pk2", url: "http://localhost/run/3", sizeBytes: 3, sha256: "d".repeat(64), mediaType: "application/octet-stream"},
    {path: ".retrom/patches/cht/other.pk2", url: "http://localhost/run/4", sizeBytes: 3, sha256: "e".repeat(64), mediaType: "application/octet-stream"},
  ];
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({schemaVersion: 1, files: rows}))));

  const original = new OpenShiinaContent({assetIndex: {}, contentSession: f.session}, "OPENSHIINA_PROJECT_INDEX_INVALID", {overlayRoots: []});
  const originalFiles = await original.project("http://localhost/index", "a".repeat(64));
  expect(originalFiles.map(entry => entry.path)).toEqual(["RIO.INI", "GAME_0.WAR"]);
  expect(() => original.read(".retrom/patches/chs/sjs.pk2", 0, 1)).toThrow(ContentIOError);
  expect(() => original.read(".retrom/launches/chs.json", 0, 1)).toThrow(ContentIOError);
  await original.close();

  const patched = new OpenShiinaContent({assetIndex: {}, contentSession: f.session}, "OPENSHIINA_PROJECT_INDEX_INVALID", {overlayRoots: [".retrom/patches/chs"]});
  const patchedFiles = await patched.project("http://localhost/index", "a".repeat(64));
  expect(patchedFiles.map(entry => entry.path)).toEqual(["RIO.INI", "GAME_0.WAR", ".retrom/patches/chs/sjs.pk2"]);
  expect(() => patched.read(".retrom/launches/chs.json", 0, 1)).toThrow(ContentIOError);
  expect(() => patched.read(".retrom/patches/cht/other.pk2", 0, 1)).toThrow(ContentIOError);
  expect(await patched.read(".retrom/patches/chs/sjs.pk2", 0, 2)).toEqual(new Uint8Array([0, 1]));
  await patched.close();
});
