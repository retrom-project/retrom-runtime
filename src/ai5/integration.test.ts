import {expect, it} from "vitest";
import {configureRuntime} from "../runtime/configure.js";
import {prepareRuntime} from "../runtime/prepare.js";
import {runtimeCatalog} from "../runtime/catalog.js";

const file = (logicalKey: string) => ({name: logicalKey, logicalKey, sizeBytes: 128, sha256: "a".repeat(64)});
const directory = {platformId: "ai5win", defaultCoreId: "ai5", allowedCoreIds: ["ai5"]};

it("recognizes an AI5WIN project by structure and declares GAME_SAVE with both cache modes", () => {
  const files = ["AI5WIN.INI", "MES.ARC", "DATA.ARC", "VOICE.ARC", "AI5WIN.EXE"].map(file);
  const config = configureRuntime({...directory, coreIds: ["ai5"], files});
  expect(config).toEqual({content: {kind: "AI5WIN_PROJECT"}, cores: {ai5: {options: {textEncoding: "auto"}}}});
  const prepared = prepareRuntime({directory, config, files, fingerprints: {"retrom-runtime/ai5": "b".repeat(64)}});
  expect(prepared.targetId).toBe("ai5");
  expect(prepared.resources[0]).toMatchObject({kind: "FILE_TREE", files: files.map(f => f.logicalKey)});
  expect(prepared.checkpoint).toMatchObject({semantics: "GAME_SAVE"});
  const target = runtimeCatalog().providers.flatMap(p => p.targets).find(t => t.id === "ai5");
  expect(target?.capabilities).toMatchObject({contentLoading: "ON_DEMAND_AND_PRELOAD", standardGamepad: true, requiresThreads: true});
});

it("accepts non-default INI names, loose .mes files, and nested directories while rejecting unrelated trees or case collisions", () => {
  const localized = ["AI5CHS.INI", "CHS.ARC", "MES.ARC"].map(file);
  const config = configureRuntime({...directory, coreIds: ["ai5"], files: localized});
  expect(prepareRuntime({directory, config, files: localized, fingerprints: {"retrom-runtime/ai5": "b".repeat(64)}}).targetId).toBe("ai5");

  const looseMes = ["Hanclub.ini", "START.MES"].map(file);
  expect(configureRuntime({...directory, coreIds: ["ai5"], files: looseMes}).content).toEqual({kind: "AI5WIN_PROJECT"});

  const nested = ["ELFIMAGE/AI5WIN.INI", "ELFIMAGE/MES.ARC"].map(file);
  expect(configureRuntime({...directory, coreIds: ["ai5"], files: nested}).content).toEqual({kind: "AI5WIN_PROJECT"});

  expect(() => configureRuntime({...directory, coreIds: ["ai5"], files: ["readme.txt", "AI5WIN.EXE"].map(file)}))
    .toThrow("RUNTIME_AI5WIN_PROJECT_INVALID");
  expect(() => configureRuntime({...directory, coreIds: ["ai5"], files: ["AI5WIN.INI", "readme.txt"].map(file)}))
    .toThrow("RUNTIME_AI5WIN_PROJECT_INVALID");
  expect(() => configureRuntime({...directory, coreIds: ["ai5"], files: ["AI5WIN.INI", "ai5win.ini", "MES.ARC"].map(file)}))
    .toThrow("RUNTIME_AI5WIN_PROJECT_INVALID");
});
