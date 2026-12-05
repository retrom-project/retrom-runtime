import {afterEach, expect, it, vi} from "vitest";
import {IndexedProjectContent as LoveContent} from "../provider/indexed-project-content.js";
import {preloadSources} from "../provider/preload-sources.js";
import {loveTarget} from "../providers/retrom-runtime/love-declaration.js";
import {abi} from "../content-io/identity.js";
import type {AdapterContentSession} from "../provider/content-inputs.js";
import {targetEnvelope} from "../../tests/provider-fixtures.js";

afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals();});

it("mounts a cold LÖVE project tree without downloading audio, textures or .love archives upfront", async () => {
  const rows = [
    {path: "conf.lua", sizeBytes: 512},
    {path: "main.lua", sizeBytes: 2048},
    {path: "assets/atlas.png", sizeBytes: 16 * 1024 * 1024},
    {path: "audio/bgm.ogg", sizeBytes: 64 * 1024 * 1024},
    {path: "fonts/ui.ttf", sizeBytes: 8 * 1024 * 1024},
  ].map(entry => ({
    ...entry,
    sha256: "a".repeat(64),
    url: `http://localhost/game/${entry.path}`,
    mediaType: "application/octet-stream",
  }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({schemaVersion: 1, files: rows}))));
  let current = 0;
  const session: AdapterContentSession = {
    preloaded: false,
    inputPolicy: () => loveTarget.contentIO.game as ReturnType<AdapterContentSession["inputPolicy"]>,
    open: vi.fn(async source => ({
      id: String(current++),
      sizeBytes: source.sizeBytes,
      abi,
      close: vi.fn(async () => {}),
      readInto: vi.fn(async (_offset, destination) => destination.length),
      tryReadInto: vi.fn(() => null),
      stream: vi.fn(),
    })),
    closeFile: vi.fn(async () => {}),
    materialize: vi.fn(),
  };
  const content = new LoveContent({assetIndex: {}, contentSession: session}, "LOVE_PROJECT_INDEX_INVALID");
  try {
    const files = await content.project("http://localhost/game/index.json", "b".repeat(64));
    expect(files.map(file => file.path)).toEqual(rows.map(file => file.path));
    expect(session.open).not.toHaveBeenCalled();
    expect(session.materialize).not.toHaveBeenCalled();
    expect(loveTarget.fetchPolicy).toEqual({networkWindowBytes: 262144, smallFileThresholdBytes: 262144});
  } finally {await content.close();}
});

it("supports on-demand Range reads on a single root .love archive without materializing the archive", async () => {
  const rows = [{
    path: "mit-demo.love",
    sizeBytes: 128 * 1024 * 1024,
    sha256: "c".repeat(64),
    url: "http://localhost/game/mit-demo.love",
    mediaType: "application/octet-stream",
  }];
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({schemaVersion: 1, files: rows}))));
  const readInto = vi.fn(async (_offset: number, destination: Uint8Array) => {
    destination.fill(0x50);
    return destination.length;
  });
  const session: AdapterContentSession = {
    preloaded: false,
    inputPolicy: () => loveTarget.contentIO.game as ReturnType<AdapterContentSession["inputPolicy"]>,
    open: vi.fn(async source => ({
      id: "0",
      sizeBytes: source.sizeBytes,
      abi,
      close: vi.fn(async () => {}),
      readInto,
      tryReadInto: vi.fn(() => null),
      stream: vi.fn(),
    })),
    closeFile: vi.fn(async () => {}),
    materialize: vi.fn(),
  };
  const content = new LoveContent({assetIndex: {}, contentSession: session}, "LOVE_PROJECT_INDEX_INVALID");
  try {
    const files = await content.project("http://localhost/game/index.json", "d".repeat(64));
    expect(files).toEqual([{path: "mit-demo.love", sizeBytes: 128 * 1024 * 1024}]);
    expect(session.open).not.toHaveBeenCalled();
    const tail = await content.read("mit-demo.love", 128 * 1024 * 1024 - 22, 22);
    expect(tail.byteLength).toBe(22);
    expect(readInto).toHaveBeenCalledWith(128 * 1024 * 1024 - 22, expect.any(Uint8Array), expect.any(AbortSignal));
    expect(session.materialize).not.toHaveBeenCalled();
  } finally {await content.close();}
});

it("preloads only game tree entries during PRELOAD without downloading unselected love11/love12 engine assets", async () => {
  const rows = [
    {path: "conf.lua", sizeBytes: 64},
    {path: "main.lua", sizeBytes: 256},
  ].map(entry => ({
    ...entry,
    sha256: "a".repeat(64),
    url: `http://localhost/game/${entry.path}`,
    mediaType: "application/octet-stream",
  }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({schemaVersion: 1, files: rows}))));
  const envelope = targetEnvelope("love2d");
  const assetIndex = Object.fromEntries(loveTarget.coreAssetPaths.map(path => [path, {sha256: "e".repeat(64), sizeBytes: 1024}]));
  const sources = await preloadSources(
    loveTarget,
    {...envelope, resources: [{role: "game", ordinal: 0, kind: "FILE_TREE", indexUrl: "http://localhost/game/index.json", contentDigest: "f".repeat(64)}]},
    assetIndex,
    {storageOrigin: location.origin, allowedOrigins: [location.origin, "http://localhost"]},
    new AbortController().signal,
  );
  expect(sources.map(source => source.purpose)).toEqual(["GAME", "GAME"]);
  expect(sources.some(source => source.url.includes("/assets/love/") || source.url.includes("/assets/love12/"))).toBe(false);
});
