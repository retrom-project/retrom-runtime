import {afterEach, expect, it, vi} from "vitest";
import {wasmEnvelope} from "../../tests/provider-fixtures.js";
import {retromRuntimeProviderDefinition} from "../providers/retrom-runtime/catalog.js";
import {preloadSources} from "./preload-sources.js";
import {fetchMetadataJson} from "./metadata.js";
import {rangePolicy} from "./content-policies.js";
import {fileContentSource} from "./content-inputs.js";
import {contentObjectKey} from "../content-io/source.js";
import {mameArcadeTarget} from "../providers/retrom-runtime/mame-declaration.js";

vi.mock("./metadata.js", async original => ({...await original<typeof import("./metadata.js")>(), fetchMetadataJson: vi.fn()}));
afterEach(() => vi.resetAllMocks());
const target = {...retromRuntimeProviderDefinition.targets.find(value => value.id === "wasm4")!,
  contentIO: {game: rangePolicy("ASYNC", 1024 * 1024)}};
const context = {storageOrigin: location.origin, allowedOrigins: [location.origin]};
const signal = new AbortController().signal;

it("preloads arcade media into the same persistent object used by the game reader", async () => {
  const declaration = mameArcadeTarget;
  const policy = declaration.contentIO.media;
  if (!("bridge" in policy)) {throw new Error("Expected managed media");}
  const file = {logicalName: "disk.chd", virtualPath: "sample/disk.chd", sha256: "f".repeat(64),
    sizeBytes: 25_630_931, url: "/media/disk.chd"};
  const envelope = wasmEnvelope();
  envelope.resources = [{kind: "EXTERNAL_FILE_SET", role: "media", ordinal: 0, files: [file]}];
  const [preloaded] = await preloadSources(declaration, envelope, {}, context, signal);
  const readerSource = fileContentSource(file, policy);
  expect(preloaded.purpose).toBe("GAME");
  expect(contentObjectKey(preloaded, context.storageOrigin)).toBe(contentObjectKey(readerSource, context.storageOrigin));
});

it("prepares every indexed member using the same project identity as the lazy reader", async () => {
  const envelope = wasmEnvelope();
  envelope.resources = [{kind: "FILE_TREE", role: "game", ordinal: 0, indexUrl: "/project/index.json", contentDigest: "b".repeat(64)}];
  vi.mocked(fetchMetadataJson).mockResolvedValue({schemaVersion: 1, files: [
    {path: "start.dat", sizeBytes: 3, url: "start.dat"}, {path: "later/level.dat", sizeBytes: 5, url: "later/level.dat"},
  ]});
  const sources = await preloadSources(target, envelope, {}, context, signal);
  expect(sources.map(source => source.identity)).toEqual([
    {kind: "INDEX_ENTRY", projectDigest: "b".repeat(64), logicalPath: "start.dat"},
    {kind: "INDEX_ENTRY", projectDigest: "b".repeat(64), logicalPath: "later/level.dat"},
  ]);
  expect(sources.map(source => source.url)).toEqual([`${location.origin}/project/start.dat`, `${location.origin}/project/later/level.dat`]);
});

it("uses the verified projected index identity for preloads without changing complete game identity", async () => {
  const envelope = wasmEnvelope();
  const resource = {kind: "FILE_TREE" as const, role: "game", ordinal: 0, indexUrl: "/project/index.json",
    contentDigest: "b".repeat(64), indexDigest: "c".repeat(64)};
  envelope.resources = [resource];
  vi.mocked(fetchMetadataJson).mockResolvedValue({schemaVersion: 1, files: [{path: "scene.int", sizeBytes: 3, url: "scene.int"}]});
  const [source] = await preloadSources(target, envelope, {}, context, signal);
  expect(source.identity).toEqual({kind: "INDEX_ENTRY", projectDigest: "c".repeat(64), logicalPath: "scene.int"});
  expect(resource.contentDigest).toBe("b".repeat(64));
});

it.each([
  {path: "../escape", sizeBytes: 3, url: "a"},
  {path: "a", sizeBytes: 3, url: "https://untrusted.test/a"},
  {path: "a", sizeBytes: 1024 * 1024 + 1, url: "a"},
])("rejects an unsafe or oversized project member before preparing content", async file => {
  const envelope = wasmEnvelope();
  envelope.resources = [{kind: "FILE_TREE", role: "game", ordinal: 0, indexUrl: "/project/index.json", contentDigest: "b".repeat(64)}];
  vi.mocked(fetchMetadataJson).mockResolvedValue({schemaVersion: 1, files: [file]});
  await expect(preloadSources(target, envelope, {}, context, signal)).rejects.toThrow("SOURCE_INVALID");
});

it("uses the firmware and parent cache identities and includes declared lazy core data", async () => {
  const envelope = wasmEnvelope();
  envelope.resources = [
    {kind: "EXTERNAL_FILE_SET", role: "parent", ordinal: 0, files: [{logicalName: "parent.zip", virtualPath: "parent.zip", sha256: "c".repeat(64), sizeBytes: 3, url: "/parent"}]},
    {kind: "BIOS_BUNDLE", role: "bios", ordinal: 1,
      files: [{logicalName: "bios.bin", virtualPath: "bios.bin", sha256: "d".repeat(64), sizeBytes: 4, url: "/bios"}]},
  ];
  const declaration = {...target, assetPaths: ["data/engine.dat"], preloadAssetPaths: ["data/engine.dat"],
    contentIO: {...target.contentIO, parent: target.contentIO.game, bios: target.contentIO.game}};
  const sources = await preloadSources(declaration, envelope, {"data/engine.dat": {sha256: "e".repeat(64), sizeBytes: 5}}, context, signal);
  expect(sources.map(source => [source.purpose, source.identity])).toEqual([
    ["GAME", {kind: "FILE_SHA256", sha256: "c".repeat(64)}],
    ["FIRMWARE", {kind: "FILE_SHA256", sha256: "d".repeat(64)}],
    ["CORE_ASSET", {kind: "FILE_SHA256", sha256: "e".repeat(64)}],
  ]);
});

it("excludes NW.js and Electron desktop wrapper binaries when preloading isolated browser targets", async () => {
  const isolatedTarget = retromRuntimeProviderDefinition.targets.find(value => value.id === "rpgmaker-mz")!;
  const envelope = wasmEnvelope();
  envelope.resources = [{kind: "NATIVE_WEB", role: "game", ordinal: 0, indexUrl: "/project/index.json", contentDigest: "b".repeat(64), entryUrl: "/project/index.html", entryFile: "index.html", bridgeUrl: "/bridge.js", origin: "https://isolated.test"}];
  vi.mocked(fetchMetadataJson).mockResolvedValue({schemaVersion: 1, files: [
    {path: "index.html", sizeBytes: 100, url: "index.html"},
    {path: "js/main.js", sizeBytes: 200, url: "js/main.js"},
    {path: "data/System.json", sizeBytes: 300, url: "data/System.json"},
    {path: "Game.exe", sizeBytes: 1024, url: "Game.exe"},
    {path: "nw.dll", sizeBytes: 2048, url: "nw.dll"},
    {path: "icudtl.dat", sizeBytes: 4096, url: "icudtl.dat"},
    {path: "v8_context_snapshot.bin", sizeBytes: 4096, url: "v8_context_snapshot.bin"},
    {path: "nw_100_percent.pak", sizeBytes: 512, url: "nw_100_percent.pak"},
    {path: "locales/en-US.pak", sizeBytes: 512, url: "locales/en-US.pak"},
    {path: "swiftshader/libEGL.dll", sizeBytes: 512, url: "swiftshader/libEGL.dll"},
  ]});
  const sources = await preloadSources(isolatedTarget, envelope, {}, context, signal);
  expect(sources.map(source => source.identity)).toEqual([
    {kind: "INDEX_ENTRY", projectDigest: "b".repeat(64), logicalPath: "index.html"},
    {kind: "INDEX_ENTRY", projectDigest: "b".repeat(64), logicalPath: "js/main.js"},
    {kind: "INDEX_ENTRY", projectDigest: "b".repeat(64), logicalPath: "data/System.json"},
  ]);

  const nonIsolatedSources = await preloadSources(target, envelope, {}, context, signal);
  expect(nonIsolatedSources).toHaveLength(10);
});
