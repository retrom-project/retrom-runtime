import {describe, expect, it} from "vitest";
import {configureRuntime} from "../runtime/configure.js";
import {prepareRuntime} from "../runtime/prepare.js";
import {runtimeCatalog} from "../runtime/catalog.js";
import {validateLoveFiles} from "../runtime/configuration.js";
import type {RuntimeContentFile} from "../runtime/types.js";
import {loveSaveFormat, loveSaveMaximum} from "./checkpoint.js";

const digest = "a".repeat(64);
const fingerprint = "b".repeat(64);
const file = (logicalKey: string, sizeBytes = 64): RuntimeContentFile => ({
  logicalKey,
  name: logicalKey,
  sha256: digest,
  sizeBytes,
});

// Tiny owned MIT LÖVE project layout (no third-party game assets).
const ownedMainLuaFixture: RuntimeContentFile[] = [
  file("conf.lua", 128),
  file("main.lua", 256),
  file("assets/palette.txt", 32),
];

const ownedLoveArchiveFixture: RuntimeContentFile[] = [
  file("mit-demo.love", 1024),
  file("README.txt", 48),
];

describe("LÖVE runtime catalog, validation and preparation", () => {
  it("declares love2d platform, love core, LOVE_PROJECT ZIP_STORE binding and ON_DEMAND_AND_PRELOAD Target", () => {
    const catalog = runtimeCatalog();
    expect(catalog.platforms).toContainEqual({id: "love2d", displayName: "LÖVE"});
    expect(catalog.cores).toContainEqual({id: "love", displayName: "LÖVE (love.js)", platformIds: ["love2d"]});
    expect(catalog.bindings).toContainEqual({
      coreId: "love",
      providerId: "retrom-runtime",
      targetId: "love2d",
      platformIds: ["love2d"],
      contentKinds: ["LOVE_PROJECT"],
      storageLayout: "ZIP_STORE",
    });
    const provider = catalog.providers.find(item => item.providerId === "retrom-runtime");
    const target = provider?.targets.find(item => item.id === "love2d");
    expect(target).toMatchObject({
      id: "love2d",
      displayName: "LÖVE",
      capabilities: {
        checkpoint: true,
        contentLoading: "ON_DEMAND_AND_PRELOAD",
        frameCounter: true,
        frameMode: "SAME_ORIGIN_BLANK",
        inputFilter: true,
        nativeSettings: false,
        pause: true,
        requiresThreads: true,
        screenshot: true,
        standardGamepad: true,
        volume: true,
      },
      checkpoint: {
        semantics: "GAME_SAVE",
        writeFormat: `${loveSaveFormat}-storage-v1`,
        readFormats: [`${loveSaveFormat}-storage-v1`],
        maxBytes: loveSaveMaximum,
      },
      inputs: [{cardinality: "ONE", kind: "FILE_TREE", optional: false, role: "game"}],
      targetOptionsSchema: {type: "object", additionalProperties: false, required: [], properties: {}},
    });
  });

  it("configures and prepares a root main.lua project tree and a single root .love archive", () => {
    for (const files of [ownedMainLuaFixture, ownedLoveArchiveFixture, [file("MAIN.LUA", 64)], [file("Demo.LOVE", 512)]]) {
      const config = configureRuntime({platformId: "love2d", coreIds: ["love"], files});
      expect(config).toEqual({content: {kind: "LOVE_PROJECT"}});
      const prepared = prepareRuntime({
        directory: {platformId: "love2d", defaultCoreId: "love", allowedCoreIds: ["love"]},
        config,
        files,
        fingerprints: {"retrom-runtime/love2d": fingerprint},
      });
      expect(prepared.targetId).toBe("love2d");
      expect(prepared.coreId).toBe("love");
      expect(prepared.targetOptions).toEqual({});
      expect(prepared.checkpoint).toEqual({
        semantics: "GAME_SAVE",
        writeFormat: `${loveSaveFormat}-storage-v1`,
        readFormats: [`${loveSaveFormat}-storage-v1`],
        maxBytes: loveSaveMaximum,
      });
      expect(prepared.resources).toEqual([{
        role: "game",
        kind: "FILE_TREE",
        ordinal: 0,
        files: files.map(item => item.logicalKey),
        paths: Object.fromEntries(files.map(item => [item.logicalKey, item.logicalKey])),
      }]);
    }
  });

  it("rejects empty trees, missing root entries, ambiguous root .love files, zero-byte entries and case-folded duplicates", () => {
    for (const invalidFiles of [
      [],
      [file("conf.lua", 64), file("assets/sprite.png", 128)],
      [file("sub/main.lua", 128)],
      [file("sub/game.love", 512)],
      [file("main.lua", 0)],
      [file("demo.love", 0)],
      [file("a.love", 512), file("b.love", 512)],
      [file("a.love", 0), file("b.love", 512)],
      [file("main.lua", 64), file("Main.lua", 64)],
      [file("main.lua", 64), file("assets/tile.png", 32), file("assets/TILE.PNG", 32)],
    ]) {
      expect(() => validateLoveFiles(invalidFiles)).toThrow("RUNTIME_LOVE_PROJECT_INVALID");
    }
    expect(() => configureRuntime({platformId: "love2d", coreIds: ["love"], files: [file("sub/main.lua", 64)]}))
      .toThrow("RUNTIME_LOVE_PROJECT_INVALID");
    expect(() => prepareRuntime({
      directory: {platformId: "love2d", defaultCoreId: "love", allowedCoreIds: ["love"]},
      config: {content: {kind: "LOVE_PROJECT"}, cores: {love: {options: {unknownFlag: true}}}},
      files: ownedMainLuaFixture,
      fingerprints: {"retrom-runtime/love2d": fingerprint},
    })).toThrow("RUNTIME_OPTIONS_INVALID");
  });
});
