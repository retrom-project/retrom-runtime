import {afterEach, expect, it, vi} from "vitest";
import {IndexedProjectContent as QlieContent} from "../provider/indexed-project-content.js";
import {qlieTarget} from "../providers/retrom-runtime/qlie-declaration.js";
import type {ContentReaderV1, ContentSourceV1} from "../../contracts/content-io/v1/content-io.js";
import {abi} from "../content-io/identity.js";
import {ContentIOError} from "../content-io/errors.js";
import {contentObjectKey, MAX_READ_BYTES} from "../content-io/source.js";
import type {AdapterContentSession} from "../provider/content-inputs.js";

afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals();});

function fixture(count = 3, blocked?: "OPEN" | "READ") {
  const rows = Array.from({length: count}, (_, i) => ({
    path: `GameData/data${i}.pack`,
    url: `http://localhost/run/first/${i}`,
    sizeBytes: 32,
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
    inputPolicy: () => qlieTarget.contentIO.game as ReturnType<AdapterContentSession["inputPolicy"]>,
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
  const content = new QlieContent({assetIndex: {}, contentSession: session}, "QLIE_PROJECT_INDEX_INVALID");
  return {content, session, rows, sources, readers};
}

it("reads requested pack ranges through Content I/O and keeps object identity stable across Launch URLs", async () => {
  const f = fixture();
  await f.content.project("http://localhost/run/first/index", "a".repeat(64));
  expect(f.session.open).not.toHaveBeenCalled();
  expect(await f.content.read("GameData/data1.pack", 4, 3)).toEqual(new Uint8Array([4, 5, 6]));
  expect(await f.content.read("GameData/data1.pack", 0, 2)).toEqual(new Uint8Array([0, 1]));
  expect(f.session.open).toHaveBeenCalledOnce();
  expect(f.sources[0]).toMatchObject({
    identity: {kind: "INDEX_ENTRY", projectDigest: "a".repeat(64), logicalPath: "GameData/data1.pack"},
    transport: "RANGE_REQUIRED",
    etagPolicy: "PIN_STRONG",
  });
  expect(f.session.materialize).not.toHaveBeenCalled();
  const second = fixture();
  second.rows.forEach(row => {row.url = row.url.replace("/first/", "/second/");});
  await second.content.project("http://localhost/run/second/index", "a".repeat(64));
  await second.content.read("GameData/data1.pack", 4, 3);
  expect(contentObjectKey(second.sources[0]!, location.origin)).toBe(contentObjectKey(f.sources[0]!, location.origin));
  await f.content.close();
  await second.content.close();
  expect(f.readers[0]!.close).toHaveBeenCalledOnce();
  expect(second.readers[0]!.close).toHaveBeenCalledOnce();
});

it.each(["OPEN", "READ"] as const)("aborts pending %s and releases readers cleanly on close", async stage => {
  const f = fixture(1, stage);
  await f.content.project("http://localhost/index", "a".repeat(64));
  const reading = Promise.resolve().then(() => f.content.read("GameData/data0.pack", 0, 4));
  const failed = expect(reading).rejects.toThrow("CONTENT_IO_ABORTED");
  await vi.waitFor(() => stage === "OPEN" ? expect(f.session.open).toHaveBeenCalledOnce() :
    expect(f.readers[0]?.readInto).toHaveBeenCalledOnce());
  await f.content.close();
  await failed;
  for (const reader of f.readers) {expect(reader.close).toHaveBeenCalledOnce();}
});

it("rejects unknown paths, out-of-bounds ranges, and post-close reads before opening readers", async () => {
  const f = fixture(1);
  f.rows[0]!.sizeBytes = 5_000_000_000;
  await f.content.project("http://localhost/index", "a".repeat(64));
  expect(() => f.content.read("missing.pack", 0, 1)).toThrow(ContentIOError);
  expect(() => f.content.read("GameData/data0.pack", -1, 1)).toThrow(ContentIOError);
  expect(() => f.content.read("GameData/data0.pack", 0, MAX_READ_BYTES + 1)).toThrow(ContentIOError);
  expect(f.session.open).not.toHaveBeenCalled();
  await f.content.close();
  expect(() => f.content.read("GameData/data0.pack", 0, 1)).toThrow(ContentIOError);
});

it("isolates .retrom/ patches and launches unless explicitly selected via overlayRoots", async () => {
  const rows = [
    {path: "GameData/data0.pack", url: "http://localhost/run/0", sizeBytes: 64, sha256: "a".repeat(64), mediaType: "application/octet-stream"},
    {path: ".retrom/patches/chs/GameData/data9.pack", url: "http://localhost/run/1", sizeBytes: 64, sha256: "b".repeat(64), mediaType: "application/octet-stream"},
    {path: ".retrom/patches/other/font.ttf", url: "http://localhost/run/2", sizeBytes: 64, sha256: "c".repeat(64), mediaType: "application/octet-stream"},
    {path: ".retrom/launches/chs.json", url: "http://localhost/run/3", sizeBytes: 64, sha256: "d".repeat(64), mediaType: "application/json"},
  ];
  const f = fixture(0);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({schemaVersion: 1, files: rows}))));

  const original = new QlieContent({assetIndex: {}, contentSession: f.session}, "QLIE_PROJECT_INDEX_INVALID", {overlayRoots: []});
  const originalFiles = await original.project("http://localhost/index", "a".repeat(64));
  expect(originalFiles.map(item => item.path)).toEqual(["GameData/data0.pack"]);
  expect(() => original.read(".retrom/patches/chs/GameData/data9.pack", 0, 4)).toThrow(ContentIOError);
  expect(() => original.read(".retrom/launches/chs.json", 0, 4)).toThrow(ContentIOError);
  await original.close();

  const patched = new QlieContent(
    {assetIndex: {}, contentSession: f.session},
    "QLIE_PROJECT_INDEX_INVALID",
    {overlayRoots: [".retrom/patches/chs"]},
  );
  const patchedFiles = await patched.project("http://localhost/index", "a".repeat(64));
  expect(patchedFiles.map(item => item.path)).toEqual([
    "GameData/data0.pack",
    ".retrom/patches/chs/GameData/data9.pack",
  ]);
  expect(() => patched.read(".retrom/patches/other/font.ttf", 0, 4)).toThrow(ContentIOError);
  expect(() => patched.read(".retrom/launches/chs.json", 0, 4)).toThrow(ContentIOError);
  await patched.close();
});
