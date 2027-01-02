import {afterEach, expect, it, vi} from "vitest";
import {IndexedProjectContent as NexasContent} from "../provider/indexed-project-content.js";
import {nexasTarget} from "../providers/retrom-runtime/opennexas-declaration.js";
import type {ContentReaderV1, ContentSourceV1} from "../../contracts/content-io/v1/content-io.js";
import {abi} from "../content-io/identity.js";
import {ContentIOError} from "../content-io/errors.js";
import {contentObjectKey, MAX_READ_BYTES} from "../content-io/source.js";
import type {AdapterContentSession} from "../provider/content-inputs.js";

afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals();});

function buildFixture(names = ["Config.pac", "Script.pac", "Visual.pac"], blocked?: "OPEN" | "READ") {
  const entries = names.map((path, idx) => ({
    path,
    url: `http://localhost/launch/one/${idx}`,
    sizeBytes: 16,
    sha256: "d".repeat(64),
    mediaType: "application/octet-stream",
  }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({schemaVersion: 1, files: entries}))));
  const openedSources: ContentSourceV1[] = [];
  const createdReaders: ContentReaderV1[] = [];
  const hang = (signal?: AbortSignal) => new Promise<never>((_resolve, reject) => {
    signal!.addEventListener("abort", () => reject(new ContentIOError("ABORTED")), {once: true});
  });
  const session: AdapterContentSession = {
    preloaded: false,
    inputPolicy: () => nexasTarget.contentIO.game as ReturnType<AdapterContentSession["inputPolicy"]>,
    open: vi.fn(async (source, _policy, signal) => {
      openedSources.push(source);
      if (blocked === "OPEN") {await hang(signal);}
      const reader: ContentReaderV1 = {
        id: `r-${createdReaders.length}`,
        sizeBytes: source.sizeBytes,
        abi,
        readInto: vi.fn(async (offset, dst, signal) => {
          if (blocked === "READ") {await hang(signal);}
          for (let i = 0; i < dst.length; i++) {dst[i] = (offset + i) & 0xff;}
          return dst.length;
        }),
        tryReadInto: vi.fn(() => null),
        close: vi.fn(async () => {}),
        stream: vi.fn(async function* () {yield new Uint8Array();}),
      };
      createdReaders.push(reader);
      return reader;
    }),
    closeFile: vi.fn(async () => {}),
    materialize: vi.fn(),
  };
  const content = new NexasContent({assetIndex: {}, contentSession: session}, "NEXAS_PROJECT_INDEX_INVALID");
  return {content, session, entries, openedSources, createdReaders};
}

it("serves bounded Range reads on demand and keeps stable object identity across Launch URLs", async () => {
  const first = buildFixture();
  await first.content.project("http://localhost/launch/one/index.json", "e".repeat(64));
  expect(first.session.open).not.toHaveBeenCalled();
  expect(await first.content.read("Script.pac", 4, 4)).toEqual(new Uint8Array([4, 5, 6, 7]));
  expect(await first.content.read("Script.pac", 0, 2)).toEqual(new Uint8Array([0, 1]));
  expect(first.session.open).toHaveBeenCalledOnce();
  expect(first.openedSources[0]).toMatchObject({
    identity: {kind: "INDEX_ENTRY", projectDigest: "e".repeat(64), logicalPath: "Script.pac"},
    transport: "RANGE_REQUIRED",
    etagPolicy: "PIN_STRONG",
  });
  expect(first.session.materialize).not.toHaveBeenCalled();

  const second = buildFixture();
  second.entries.forEach(entry => {entry.url = entry.url.replace("/one/", "/two/");});
  await second.content.project("http://localhost/launch/two/index.json", "e".repeat(64));
  await second.content.read("Script.pac", 4, 4);
  expect(contentObjectKey(second.openedSources[0]!, location.origin))
    .toBe(contentObjectKey(first.openedSources[0]!, location.origin));
  await first.content.close();
  await second.content.close();
  expect(first.createdReaders[0]!.close).toHaveBeenCalledOnce();
  expect(second.createdReaders[0]!.close).toHaveBeenCalledOnce();
});

it.each(["OPEN", "READ"] as const)("aborts pending %s and releases readers on close", async stage => {
  const f = buildFixture(["Script.pac"], stage);
  await f.content.project("http://localhost/index.json", "e".repeat(64));
  const pending = Promise.resolve().then(() => f.content.read("Script.pac", 0, 4));
  const rejected = expect(pending).rejects.toThrow("CONTENT_IO_ABORTED");
  await vi.waitFor(() => stage === "OPEN"
    ? expect(f.session.open).toHaveBeenCalledOnce()
    : expect(f.createdReaders[0]?.readInto).toHaveBeenCalledOnce());
  await f.content.close();
  await rejected;
  for (const reader of f.createdReaders) {expect(reader.close).toHaveBeenCalledOnce();}
});

it("rejects unknown paths, out-of-bounds reads, and post-close reads before opening a reader", async () => {
  const f = buildFixture(["Voice.pac"]);
  f.entries[0]!.sizeBytes = 4_000_000_000;
  await f.content.project("http://localhost/index.json", "e".repeat(64));
  expect(() => f.content.read("Nonexistent.pac", 0, 1)).toThrow(ContentIOError);
  expect(() => f.content.read("Voice.pac", -1, 1)).toThrow(ContentIOError);
  expect(() => f.content.read("Voice.pac", 0, MAX_READ_BYTES + 1)).toThrow(ContentIOError);
  expect(f.session.open).not.toHaveBeenCalled();
  await f.content.close();
  expect(() => f.content.read("Voice.pac", 0, 1)).toThrow(ContentIOError);
});

it("hides inactive .retrom entries and reveals only the active overlay root", async () => {
  const f = buildFixture(["Script.pac"]);
  const entries = [
    {path: "Config.pac", url: "http://localhost/f/0", sizeBytes: 16, sha256: "a".repeat(64), mediaType: "application/octet-stream"},
    {path: "Script.pac", url: "http://localhost/f/1", sizeBytes: 16, sha256: "b".repeat(64), mediaType: "application/octet-stream"},
    {path: ".retrom/launches/zh.json", url: "http://localhost/f/2", sizeBytes: 16, sha256: "c".repeat(64), mediaType: "application/json"},
    {path: ".retrom/patches/zh/Update.pac", url: "http://localhost/f/3", sizeBytes: 16, sha256: "d".repeat(64), mediaType: "application/octet-stream"},
    {path: ".retrom/patches/en/Update.pac", url: "http://localhost/f/4", sizeBytes: 16, sha256: "e".repeat(64), mediaType: "application/octet-stream"},
  ];
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({schemaVersion: 1, files: entries}))));

  const unpatched = new NexasContent({assetIndex: {}, contentSession: f.session}, "NEXAS_PROJECT_INDEX_INVALID", {overlayRoots: []});
  expect((await unpatched.project("http://localhost/index.json", "a".repeat(64))).map(row => row.path))
    .toEqual(["Config.pac", "Script.pac"]);
  expect(() => unpatched.read(".retrom/patches/zh/Update.pac", 0, 4)).toThrow(ContentIOError);
  expect(() => unpatched.read(".retrom/launches/zh.json", 0, 4)).toThrow(ContentIOError);
  await unpatched.close();

  const patched = new NexasContent({assetIndex: {}, contentSession: f.session}, "NEXAS_PROJECT_INDEX_INVALID", {overlayRoots: [".retrom/patches/zh"]});
  expect((await patched.project("http://localhost/index.json", "a".repeat(64))).map(row => row.path))
    .toEqual(["Config.pac", "Script.pac", ".retrom/patches/zh/Update.pac"]);
  expect(() => patched.read(".retrom/patches/en/Update.pac", 0, 4)).toThrow(ContentIOError);
  expect(await patched.read(".retrom/patches/zh/Update.pac", 0, 4)).toEqual(new Uint8Array([0, 1, 2, 3]));
  await patched.close();
});
