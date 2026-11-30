import {expect, it} from "vitest";
import {configureRuntime} from "../runtime/configure.js";
import {prepareRuntime} from "../runtime/prepare.js";
import {runtimeCatalog} from "../runtime/catalog.js";

const file = (logicalKey: string) => ({name: logicalKey, logicalKey, sizeBytes: 128, sha256: "a".repeat(64)});
const directory = {platformId: "yuris", defaultCoreId: "yuris", allowedCoreIds: ["yuris"]};

it("recognizes a YU-RIS project, preserves original packs and declares GAME_SAVE with both cache modes", () => {
  const files = ["pac/bn.ypf", "pac/sc.ypf", "Game.exe"].map(file);
  const config = configureRuntime({...directory, coreIds: ["yuris"], files});
  expect(config).toEqual({content: {kind: "YURIS_PROJECT"}, cores: {yuris: {options: {textEncoding: "auto"}}}});
  const prepared = prepareRuntime({directory, config, files, fingerprints: {"retrom-runtime/yuris": "b".repeat(64)}});
  expect(prepared.targetId).toBe("yuris");
  expect(prepared.resources[0]).toMatchObject({kind: "FILE_TREE", files: files.map(f => f.logicalKey)});
  expect(prepared.checkpoint).toMatchObject({semantics: "GAME_SAVE"});
  const target = runtimeCatalog().providers.flatMap(p => p.targets).find(t => t.id === "yuris");
  expect(target?.capabilities).toMatchObject({contentLoading: "ON_DEMAND_AND_PRELOAD", standardGamepad: true});
});

it("accepts unpacked ysbin projects and rejects unrelated trees or case collisions", () => {
  const unpacked = ["ysbin/ysc.ybn", "ysbin/ysl.ybn", "Game.exe"].map(file);
  const config = configureRuntime({...directory, coreIds: ["yuris"], files: unpacked});
  expect(prepareRuntime({directory, config, files: unpacked, fingerprints: {"retrom-runtime/yuris": "b".repeat(64)}}).targetId).toBe("yuris");
  expect(() => configureRuntime({...directory, coreIds: ["yuris"], files: ["readme.txt", "Game.exe"].map(file)}))
    .toThrow("RUNTIME_YURIS_PROJECT_INVALID");
  expect(() => configureRuntime({...directory, coreIds: ["yuris"], files: ["pac/bn.ypf", "PAC/BN.YPF"].map(file)}))
    .toThrow("RUNTIME_YURIS_PROJECT_INVALID");
});
