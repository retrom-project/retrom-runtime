import {describe, expect, it} from "vitest";
import {configureRuntime} from "../runtime/configure.js";
import {prepareRuntime} from "../runtime/prepare.js";
import {runtimeCatalog} from "../runtime/catalog.js";
import {validateLoveFiles} from "../runtime/configuration.js";
import type {RuntimeContentFile} from "../runtime/types.js";
import {love as loveParameters} from "../providers/retrom-runtime/target-parameters.js";
import {loveTarget} from "../providers/retrom-runtime/love-declaration.js";
import {targetEnvelope} from "../../tests/provider-fixtures.js";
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
  it("declares love2d platform, love core, dual-engine core assets, engineVersion option and ON_DEMAND_AND_PRELOAD Target", () => {
    const catalog = runtimeCatalog();
    expect(catalog.platforms).toContainEqual({id: "love2d", displayName: "LÖVE"});
    expect(catalog.cores).toContainEqual({id: "love", displayName: "LÖVE (love.js)", platformIds: ["love2d"]});
    expect(catalog.bindings).toContainEqual(expect.objectContaining({
      coreId: "love",
      providerId: "retrom-runtime",
      targetId: "love2d",
      platformIds: ["love2d"],
      contentKinds: ["LOVE_PROJECT"],
      storageLayout: "ZIP_STORE",
      controlGuide: expect.objectContaining({summary: expect.any(String)}),
    }));
    const provider = catalog.providers.find(item => item.providerId === "retrom-runtime");
    const target = provider?.targets.find(item => item.id === "love2d");
    expect(target).toMatchObject({
      id: "love2d",
      displayName: "LÖVE",
      assetPaths: [
        "assets/content-io/sync-client.mjs",
        "assets/content-io/worker.mjs",
        "assets/love/love-bridge.mjs",
        "assets/love/love.js",
        "assets/love/love.wasm",
        "assets/love12/love-bridge.mjs",
        "assets/love12/love.js",
        "assets/love12/love.wasm",
      ],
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
      targetOptionsSchema: {
        type: "object",
        additionalProperties: false,
        required: [],
        properties: {engineVersion: {type: "string", enum: ["auto", "love11", "love12"]}},
      },
    });
    expect(loveTarget.coreAssetPaths).toEqual([
      "assets/love/love-bridge.mjs",
      "assets/love/love.js",
      "assets/love/love.wasm",
      "assets/love12/love-bridge.mjs",
      "assets/love12/love.js",
      "assets/love12/love.wasm",
    ]);
    expect("preloadAssetPaths" in loveTarget).toBe(false);
  });

  it("configures default engineVersion=auto and prepares both new and existing empty-options LOVE_PROJECT configs", () => {
    for (const files of [ownedMainLuaFixture, ownedLoveArchiveFixture, [file("MAIN.LUA", 64)], [file("Demo.LOVE", 512)]]) {
      const config = configureRuntime({platformId: "love2d", coreIds: ["love"], files});
      expect(config).toEqual({content: {kind: "LOVE_PROJECT"}, cores: {love: {options: {engineVersion: "auto"}}}});
      const prepared = prepareRuntime({
        directory: {platformId: "love2d", defaultCoreId: "love", allowedCoreIds: ["love"]},
        config,
        files,
        fingerprints: {"retrom-runtime/love2d": fingerprint},
      });
      expect(prepared.targetId).toBe("love2d");
      expect(prepared.coreId).toBe("love");
      expect(prepared.targetOptions).toEqual({engineVersion: "auto"});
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

    // Existing 11.5 game configs without engineVersion stay 100% compatible.
    const legacyPrepared = prepareRuntime({
      directory: {platformId: "love2d", defaultCoreId: "love", allowedCoreIds: ["love"]},
      config: {content: {kind: "LOVE_PROJECT"}},
      files: ownedMainLuaFixture,
      fingerprints: {"retrom-runtime/love2d": fingerprint},
    });
    expect(legacyPrepared.targetOptions).toEqual({});

    for (const engineVersion of ["auto", "love11", "love12"] as const) {
      const explicit = prepareRuntime({
        directory: {platformId: "love2d", defaultCoreId: "love", allowedCoreIds: ["love"]},
        config: {content: {kind: "LOVE_PROJECT"}, cores: {love: {options: {engineVersion}}}},
        files: ownedMainLuaFixture,
        fingerprints: {"retrom-runtime/love2d": fingerprint},
      });
      expect(explicit.targetOptions).toEqual({engineVersion});
    }
  });

  it("extracts love target parameters with default and explicit engineVersion and rejects invalid options", () => {
    const autoEnvelope = targetEnvelope("love2d");
    expect(loveParameters(autoEnvelope)).toMatchObject({
      engineVersion: "auto",
      runtimeBaseURL: autoEnvelope.runtime.runtimeBaseUrl,
    });
    const omittedEnvelope = {...autoEnvelope, targetOptions: {}};
    expect(loveParameters(omittedEnvelope)).toMatchObject({engineVersion: "auto"});
    expect(loveParameters({...autoEnvelope, targetOptions: {engineVersion: "love11"}})).toMatchObject({engineVersion: "love11"});
    expect(loveParameters({...autoEnvelope, targetOptions: {engineVersion: "love12"}})).toMatchObject({engineVersion: "love12"});
    expect(() => loveParameters({...autoEnvelope, targetOptions: {engineVersion: "love99"}}))
      .toThrow("PROVIDER_LAUNCH_REQUEST_INVALID");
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
    expect(() => prepareRuntime({
      directory: {platformId: "love2d", defaultCoreId: "love", allowedCoreIds: ["love"]},
      config: {content: {kind: "LOVE_PROJECT"}, cores: {love: {options: {engineVersion: "love10"}}}},
      files: ownedMainLuaFixture,
      fingerprints: {"retrom-runtime/love2d": fingerprint},
    })).toThrow("RUNTIME_OPTIONS_INVALID");
  });
});
