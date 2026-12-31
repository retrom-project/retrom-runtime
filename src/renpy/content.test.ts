import {afterEach, describe, expect, it, vi} from "vitest";
import {contentObjectKey, MAX_READ_BYTES} from "../content-io/source.js";
import {ContentIOError} from "../content-io/errors.js";
import {abi} from "../content-io/identity.js";
import {contentHash} from "../runtime/identity.js";
import {renpyTarget} from "../providers/retrom-runtime/renpy-declaration.js";
import type {AdapterContentSession} from "../provider/content-inputs.js";
import type {ContentReaderV1, ContentSourceV1} from "../../contracts/content-io/v1/content-io.js";
import {hashBytes} from "../runtime/identity.js";
import {renpyDerivedMediaDir, renpyDerivedMediaKind, renpyDerivedMediaManifestPath} from "./media.js";
import distribution from "./distribution.json" with {type: "json"};
import {RenpyContent} from "./content.js";

afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals();});

const baseFiles = [
  {path: "game/archive.rpa", url: "http://localhost/run/first/0", sizeBytes: 10_000_000, sha256: "a".repeat(64), mediaType: "application/octet-stream"},
  {path: "characters/monika.chr", url: "http://localhost/run/first/1", sizeBytes: 12, sha256: "b".repeat(64), mediaType: "application/octet-stream"},
];
const treeDigest = (entries = baseFiles) => contentHash(entries.map(file => ({...file, logicalKey: file.path, name: file.path})), "TREE");

function makeFixture(entries = baseFiles, opts?: {blocked?: "OPEN" | "READ"; cachedBytes?: Uint8Array}) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({schemaVersion: 1, files: entries})));
  vi.stubGlobal("fetch", fetchMock);
  const sources: ContentSourceV1[] = [];
  const readers: ContentReaderV1[] = [];
  const materializedPaths: string[] = [];

  const suspend = (signal?: AbortSignal) => new Promise<never>((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(new ContentIOError("ABORTED")), {once: true});
  });

  const session: AdapterContentSession = {
    preloaded: false,
    inputPolicy: () => renpyTarget.contentIO.game as ReturnType<AdapterContentSession["inputPolicy"]>,
    open: vi.fn(async (source, _policy, signal) => {
      sources.push(source);
      if (opts?.blocked === "OPEN") {await suspend(signal);}
      const reader: ContentReaderV1 = {
        id: String(readers.length),
        sizeBytes: source.sizeBytes,
        abi,
        readInto: vi.fn(async (offset, destination, readSignal) => {
          if (opts?.blocked === "READ") {await suspend(readSignal);}
          for (let i = 0; i < destination.length; i++) {destination[i] = (offset + i) & 0xff;}
          return destination.length;
        }),
        tryReadInto: vi.fn((offset, destination) => {
          if (!opts?.cachedBytes) {return null;}
          destination.set(opts.cachedBytes.subarray(offset, offset + destination.length));
          return destination.length;
        }),
        close: vi.fn(async () => {}),
        stream: vi.fn(async function* () {yield new Uint8Array();}),
      };
      readers.push(reader);
      return reader;
    }),
    closeFile: vi.fn(async () => {}),
    materialize: vi.fn(async (id: string) => {
      materializedPaths.push(id);
      return {kind: "BYTES", bytes: new Uint8Array([1, 2, 3]), receipt: {localSha256: "d".repeat(64)}, release: async () => {}} as never;
    }),
  };

  const assetIndex = Object.fromEntries(
    distribution.browser.map(rel => [`assets/renpy_web/${rel}`, {sizeBytes: 3, sha256: "d".repeat(64)}]),
  );
  const content = new RenpyContent({assetIndex, contentSession: session});
  return {content, session, fetchMock, sources, readers, materializedPaths};
}

describe("RenpyContent bounded Range I/O and engine asset loading", () => {
  it("opens readers lazily, chunks >MAX_READ_BYTES reads, and preserves contentObjectKey across two Launch instances", async () => {
    const firstEntries = [
      {...baseFiles[0], sizeBytes: MAX_READ_BYTES + 100},
      baseFiles[1],
    ];
    const digest = treeDigest(firstEntries);
    const f1 = makeFixture(firstEntries);
    const manifest = await f1.content.load("http://localhost/run/first/index", digest);
    expect(manifest).toHaveLength(2);
    expect(f1.session.open).not.toHaveBeenCalled();

    const small = await f1.content.readRange("game/archive.rpa", 17, 3);
    expect(small).toEqual(Uint8Array.of(17, 18, 19));
    expect(f1.session.open).toHaveBeenCalledOnce();
    expect(f1.sources[0]).toMatchObject({
      identity: {kind: "INDEX_ENTRY", projectDigest: digest, logicalPath: "game/archive.rpa"},
      transport: "RANGE_REQUIRED",
      etagPolicy: "PIN_STRONG",
    });

    const largeLen = MAX_READ_BYTES + 7;
    const large = await f1.content.readRange("game/archive.rpa", 11, largeLen);
    expect(large.byteLength).toBe(largeLen);
    expect(f1.readers[0]!.readInto).toHaveBeenCalledTimes(3);
    expect(f1.fetchMock).toHaveBeenCalledOnce();

    // Second independent runtime instance with a different Launch URL must resolve to identical persistent cache key
    const secondEntries = firstEntries.map(row => ({...row, url: row.url.replace("/first/", "/second/")}));
    const f2 = makeFixture(secondEntries);
    await f2.content.load("http://localhost/run/second/index", digest);
    await f2.content.readRange("game/archive.rpa", 17, 3);
    expect(contentObjectKey(f2.sources[0]!, location.origin)).toBe(contentObjectKey(f1.sources[0]!, location.origin));
    expect(f2.fetchMock).toHaveBeenCalledOnce();

    await f1.content.close();
    await f2.content.close();
    expect(f1.readers[0]!.close).toHaveBeenCalledOnce();
    expect(f2.readers[0]!.close).toHaveBeenCalledOnce();
  });

  it("uses tryReadSync without async readInto when chunk is already cached", async () => {
    const cached = Uint8Array.from({length: 64}, (_, i) => i + 10);
    const entries = [{...baseFiles[1], sizeBytes: 64}];
    const f = makeFixture(entries, {cachedBytes: cached});
    await f.content.load("http://localhost/run/first/index", treeDigest(entries));
    // Reader not opened yet -> tryReadSync returns null
    expect(f.content.tryReadSync("characters/monika.chr", 0, 4)).toBeNull();
    // First readRange opens reader via readInto
    expect(await f.content.readRange("characters/monika.chr", 0, 2)).toEqual(Uint8Array.of(0, 1));
    expect(f.readers[0]!.readInto).toHaveBeenCalledOnce();
    // Once opened, both tryReadSync and readRange serve cached chunks synchronously without additional readInto calls
    expect(f.content.tryReadSync("characters/monika.chr", 5, 3)).toEqual(Uint8Array.of(15, 16, 17));
    expect(await f.content.readRange("characters/monika.chr", 2, 4)).toEqual(Uint8Array.of(12, 13, 14, 15));
    expect(f.readers[0]!.readInto).toHaveBeenCalledOnce();
    await f.content.close();
  });

  it("rejects mismatched digest, case collisions, external origins, and out-of-bounds reads before opening", async () => {
    for (const issue of ["digest", "case", "origin"] as const) {
      const entries = structuredClone(baseFiles);
      if (issue === "digest") {entries[0]!.sha256 = "c".repeat(64);}
      if (issue === "case") {entries.push({...entries[0]!, path: "GAME/ARCHIVE.RPA"});}
      if (issue === "origin") {entries[0]!.url = "https://elsewhere.test/archive.rpa";}
      const f = makeFixture(entries);
      await expect(f.content.load("http://localhost/run/first/index", issue === "digest" ? treeDigest() : treeDigest(entries)))
        .rejects.toThrow();
      expect(f.session.open).not.toHaveBeenCalled();
      await f.content.close();
    }

    const f = makeFixture();
    await f.content.load("http://localhost/run/first/index", treeDigest());
    await expect(f.content.readRange("missing.rpa", 0, 1)).rejects.toThrow(ContentIOError);
    await expect(f.content.readRange("game/archive.rpa", -1, 1)).rejects.toThrow(ContentIOError);
    await expect(f.content.readRange("game/archive.rpa", 10_000_000, 1)).rejects.toThrow(ContentIOError);
    expect(f.session.open).not.toHaveBeenCalled();
    await f.content.close();
  });

  it("cancels pending reads cleanly when closed", async () => {
    const f = makeFixture(baseFiles, {blocked: "READ"});
    await f.content.load("http://localhost/run/first/index", treeDigest());
    const pending = f.content.readRange("game/archive.rpa", 0, 16);
    const rejected = expect(pending).rejects.toThrow("CONTENT_IO_ABORTED");
    await vi.waitFor(() => expect(f.readers[0]?.readInto).toHaveBeenCalledOnce());
    await f.content.close();
    await rejected;
    expect(f.readers[0]!.close).toHaveBeenCalledOnce();
  });

  it("materializes only the selected engine's core assets (renpy8 vs renpy7)", async () => {
    const f8 = makeFixture();
    const assets8 = await f8.content.loadEngineAssets("http://localhost/assets/renpy_web/", "renpy8");
    expect(assets8.engine).toBe("renpy8");
    expect(f8.sources.map(s => s.url).every(u => u.includes("/renpy8/"))).toBe(true);
    expect(f8.sources).toHaveLength(4);
    await f8.content.close();

    const f7 = makeFixture();
    const assets7 = await f7.content.loadEngineAssets("http://localhost/assets/renpy_web/", "renpy7");
    expect(assets7.engine).toBe("renpy7");
    expect(f7.sources.map(s => s.url).every(u => u.includes("/renpy7/"))).toBe(true);
    expect(f7.sources).toHaveLength(7);
    await f7.content.close();
  });

  it("hides .retrom/media/renpy/ from Ren'Py VFS manifest and materializes derived movie Blobs on demand", async () => {
    const clipPath = `${renpyDerivedMediaDir}clip-0001-abcdef012345.mp4`;
    const clipBytes = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]);
    const clipSha = hashBytes(clipBytes);
    const manifestBytes = new TextEncoder().encode(JSON.stringify({
      kind: renpyDerivedMediaKind,
      schemaVersion: 1,
      sourceIdentity: "e".repeat(64),
      records: [{
        key: "video/mv_011.avi",
        sourceSize: 1234,
        sourceSha256: "f".repeat(64),
        output: clipPath,
        mime: "video/mp4",
        width: 1280,
        height: 720,
        durationMs: 5000,
        hasAudio: true,
        sizeBytes: clipBytes.byteLength,
        sha256: clipSha,
      }],
    }));
    const manifestSha = hashBytes(manifestBytes);
    const entries = [
      ...baseFiles,
      {path: renpyDerivedMediaManifestPath, url: "http://localhost/run/first/2", sizeBytes: manifestBytes.byteLength, sha256: manifestSha, mediaType: "application/json"},
      {path: clipPath, url: "http://localhost/run/first/3", sizeBytes: clipBytes.byteLength, sha256: clipSha, mediaType: "video/mp4"},
    ];
    const releaseBlob = vi.fn(async () => {});
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({schemaVersion: 1, files: entries})));
    vi.stubGlobal("fetch", fetchMock);
    const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:http://localhost/derived-1");
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const session: AdapterContentSession = {
      preloaded: false,
      inputPolicy: (_role, member) => (member === "movie"
        ? renpyTarget.contentMembers!.game!.movie
        : renpyTarget.contentIO.game) as ReturnType<AdapterContentSession["inputPolicy"]>,
      open: vi.fn(async source => ({
        id: source.url,
        sizeBytes: source.sizeBytes,
        abi,
        readInto: vi.fn(async (offset, dest) => {
          dest.set(manifestBytes.subarray(offset, offset + dest.length));
          return dest.length;
        }),
        tryReadInto: vi.fn(() => null),
        close: vi.fn(async () => {}),
        stream: vi.fn(async function* () {yield new Uint8Array();}),
      })),
      closeFile: vi.fn(async () => {}),
      materialize: vi.fn(async () => ({
        kind: "BLOB",
        blob: new Blob([clipBytes], {type: "video/mp4"}),
        receipt: {localSha256: clipSha},
        release: releaseBlob,
      }) as never),
    };
    const content = new RenpyContent({assetIndex: {}, contentSession: session});
    const manifest = await content.load("http://localhost/run/first/index", treeDigest(entries));
    expect(manifest.map(e => e.path)).toEqual(["game/archive.rpa", "characters/monika.chr"]);

    const derived = await content.loadDerivedMedia();
    expect(derived?.keys()).toEqual(["video/mv_011.avi"]);
    expect(session.materialize).not.toHaveBeenCalled();

    const reqId = derived!.request("video/mv_011.avi");
    await vi.waitFor(() => expect(derived!.poll(reqId)).toBe(1));
    expect(derived!.getReadyUrl("video/mv_011.avi")).toBe("url:blob:http://localhost/derived-1");
    expect(createUrl).toHaveBeenCalledOnce();

    await content.close();
    expect(revokeUrl).toHaveBeenCalledWith("blob:http://localhost/derived-1");
    expect(releaseBlob).toHaveBeenCalledOnce();
  });
});
