import {expect, it} from "vitest";
import {configureRuntime} from "../runtime/configure.js";
import {prepareRuntime} from "../runtime/prepare.js";
import {runtimeCatalog} from "../runtime/catalog.js";

const file = (logicalKey: string) => ({name: logicalKey, logicalKey, sizeBytes: 128, sha256: "a".repeat(64)});
const directory = {platformId: "shiina", defaultCoreId: "openshiina", allowedCoreIds: ["openshiina"]};

it("recognizes a ShiinaRio project by structure and declares GAME_SAVE with both cache modes", () => {
  const files = ["RIO.INI", "GAME_S.WAR", "GAME_G.WAR", "GAME.EXE"].map(file);
  const config = configureRuntime({...directory, coreIds: ["openshiina"], files});
  expect(config).toEqual({content: {kind: "SHIINA_PROJECT"}, cores: {openshiina: {options: {textEncoding: "auto"}}}});
  const prepared = prepareRuntime({directory, config, files, fingerprints: {"retrom-runtime/shiina": "b".repeat(64)}});
  expect(prepared.targetId).toBe("shiina");
  expect(prepared.resources[0]).toMatchObject({kind: "FILE_TREE", files: files.map(f => f.logicalKey)});
  expect(prepared.checkpoint).toMatchObject({semantics: "GAME_SAVE"});
  const target = runtimeCatalog().providers.flatMap(p => p.targets).find(t => t.id === "shiina");
  expect(target?.capabilities).toMatchObject({contentLoading: "ON_DEMAND_AND_PRELOAD", standardGamepad: true, requiresThreads: true});
});

it("accepts lowercase RIO.ini and nested roots while rejecting missing INI, missing WAR, or case collisions", () => {
  const lowercase = ["RIO.ini", "AYAL_T0.WAR", "Ayakasi.exe"].map(file);
  const config = configureRuntime({...directory, coreIds: ["openshiina"], files: lowercase});
  expect(prepareRuntime({directory, config, files: lowercase, fingerprints: {"retrom-runtime/shiina": "b".repeat(64)}}).targetId).toBe("shiina");

  const nested = ["Game/RIO.INI", "Game/DATA_S.war"].map(file);
  expect(configureRuntime({...directory, coreIds: ["openshiina"], files: nested}).content).toEqual({kind: "SHIINA_PROJECT"});

  expect(() => configureRuntime({...directory, coreIds: ["openshiina"], files: ["GAME_S.WAR", "GAME.EXE"].map(file)}))
    .toThrow("RUNTIME_SHIINA_PROJECT_INVALID");
  expect(() => configureRuntime({...directory, coreIds: ["openshiina"], files: ["RIO.INI", "GAME.EXE"].map(file)}))
    .toThrow("RUNTIME_SHIINA_PROJECT_INVALID");
  expect(() => configureRuntime({...directory, coreIds: ["openshiina"], files: ["RIO.INI", "rio.ini", "GAME_S.WAR"].map(file)}))
    .toThrow("RUNTIME_SHIINA_PROJECT_INVALID");
});
