import {expect, it} from "vitest";
import {configureRuntime} from "../runtime/configure.js";
import {prepareRuntime} from "../runtime/prepare.js";
import {runtimeCatalog} from "../runtime/catalog.js";

const file = (logicalKey: string, sizeBytes = 128) => ({name: logicalKey, logicalKey, sizeBytes, sha256: "a".repeat(64)});
const directory = {platformId: "wolf", defaultCoreId: "wolf_web", allowedCoreIds: ["wolf_web"]};
const fingerprints = {"retrom-runtime/wolf": "b".repeat(64)};

it("recognizes single Data.wolf and split Data/*.wolf layouts and declares GAME_SAVE with ON_DEMAND_AND_PRELOAD", () => {
  const singleFiles = ["Data.wolf", "GamePro.exe", "Game.ini", "Font.ttf.wolfx"].map(path => file(path));
  const config = configureRuntime({...directory, coreIds: ["wolf_web"], files: singleFiles});
  expect(config).toEqual({content: {kind: "WOLF_PROJECT"}, cores: {wolf_web: {options: {textEncoding: "auto"}}}});
  const prepared = prepareRuntime({directory, config, files: singleFiles, fingerprints});
  expect(prepared.targetId).toBe("wolf");
  expect(prepared.resources[0]).toMatchObject({kind: "FILE_TREE", files: singleFiles.map(f => f.logicalKey)});
  expect(prepared.checkpoint).toMatchObject({
    semantics: "GAME_SAVE",
    writeFormat: "wolf-save-files-v1-storage-v1",
    readFormats: ["wolf-save-files-v1-storage-v1"],
  });

  const target = runtimeCatalog().providers.flatMap(p => p.targets).find(t => t.id === "wolf");
  expect(target?.capabilities).toMatchObject({
    contentLoading: "ON_DEMAND_AND_PRELOAD",
    checkpoint: true,
    standardGamepad: true,
    requiresThreads: true,
  });

  const splitFiles = ["Data/BasicData.wolf", "Data/MapData.wolf", "Data/BGM.wolf", "Game.exe"].map(path => file(path));
  const splitConfig = configureRuntime({...directory, coreIds: ["wolf_web"], files: splitFiles});
  expect(prepareRuntime({directory, config: splitConfig, files: splitFiles, fingerprints}).targetId).toBe("wolf");

  const big5Prepared = prepareRuntime({
    directory,
    config: {content: {kind: "WOLF_PROJECT"}, cores: {wolf_web: {options: {textEncoding: "big5"}}}},
    files: singleFiles,
    fingerprints,
  });
  expect(big5Prepared.targetOptions).toEqual({textEncoding: "big5"});
  expect(target?.targetOptionsSchema?.properties?.textEncoding).toMatchObject({
    enum: expect.arrayContaining(["big5"]),
  });
});

it("recognizes loose BasicData/Game.dat layouts and unwraps single nested package directories", () => {
  for (const layout of [
    ["Data/BasicData/Game.dat", "Data/MapData/Map000.mps", "Game.exe"],
    ["BasicData/Game.dat", "MapData/Map000.mps"],
    ["Data/BasicData/Game.dat", "Data/BasicData/SysDatabase.dat"],
    ["BasicData/Game.dat", "GamePro.exe"],
    ["Data.wolf", "Data/ExtraFont.ttf", "Game.exe"],
  ]) {
    const files = layout.map(path => file(path));
    const config = configureRuntime({...directory, coreIds: ["wolf_web"], files});
    expect(config.content).toEqual({kind: "WOLF_PROJECT"});
    expect(prepareRuntime({directory, config, files, fingerprints}).targetId).toBe("wolf");
  }

  const nested = ["MyGame/Data.wolf", "MyGame/Game.exe", "MyGame/Game.ini"].map(path => file(path));
  const nestedConfig = configureRuntime({...directory, coreIds: ["wolf_web"], files: nested});
  const nestedPrepared = prepareRuntime({directory, config: nestedConfig, files: nested, fingerprints});
  expect(nestedPrepared.resources[0]?.paths).toEqual({
    "MyGame/Data.wolf": "Data.wolf",
    "MyGame/Game.exe": "Game.exe",
    "MyGame/Game.ini": "Game.ini",
  });
});

it("rejects incomplete, zero-byte, case-colliding, ambiguous, or .retrom-only WOLF packages", () => {
  for (const invalid of [
    ["Game.exe", "Game.ini"].map(path => file(path)),
    ["Data/BGM.wolf", "Game.exe"].map(path => file(path)),
    ["BasicData/Game.dat"].map(path => file(path)),
    [file("Data.wolf", 0), file("Game.exe")],
    ["Data.wolf", "data.wolf", "Game.exe"].map(path => file(path)),
    ["GameA/Data.wolf", "GameB/Data.wolf"].map(path => file(path)),
    [".retrom/patches/chs/Data.wolf", "Readme.txt"].map(path => file(path)),
  ]) {
    expect(() => configureRuntime({...directory, coreIds: ["wolf_web"], files: invalid}))
      .toThrow("RUNTIME_WOLF_PROJECT_INVALID");
  }
});
