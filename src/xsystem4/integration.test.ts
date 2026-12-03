import {expect, it} from "vitest";
import {configureRuntime} from "../runtime/configure.js";
import {prepareRuntime} from "../runtime/prepare.js";
import {runtimeCatalog} from "../runtime/catalog.js";

const file = (logicalKey: string) => ({name: logicalKey, logicalKey, sizeBytes: 128, sha256: "a".repeat(64)});
const directory = {platformId: "xsystem4", defaultCoreId: "xsystem4", allowedCoreIds: ["xsystem4"]};

it("recognizes a System 4 project, preserves archives/overlays and declares GAME_SAVE with both cache modes", () => {
  const files = ["System40.ini", "Game.ain", "GameGA.ald", "NSPic/cg100.QNT", "System40.exe"].map(file);
  const config = configureRuntime({...directory, coreIds: ["xsystem4"], files});
  expect(config).toEqual({content: {kind: "XSYSTEM4_PROJECT"}, cores: {xsystem4: {options: {textEncoding: "auto"}}}});
  const prepared = prepareRuntime({directory, config, files, fingerprints: {"retrom-runtime/xsystem4": "b".repeat(64)}});
  expect(prepared.targetId).toBe("xsystem4");
  expect(prepared.resources[0]).toMatchObject({kind: "FILE_TREE", files: files.map(f => f.logicalKey)});
  expect(prepared.checkpoint).toMatchObject({semantics: "GAME_SAVE"});
  const target = runtimeCatalog().providers.flatMap(p => p.targets).find(t => t.id === "xsystem4");
  expect(target?.capabilities).toMatchObject({contentLoading: "ON_DEMAND_AND_PRELOAD", standardGamepad: true, requiresThreads: true});
});

it("accepts AliceStart.ini or standalone .ain projects and rejects unrelated trees or case collisions", () => {
  const aliceStart = ["AliceStart.ini", "Rance.ain", "RanceGA.afa"].map(file);
  const config = configureRuntime({...directory, coreIds: ["xsystem4"], files: aliceStart});
  expect(prepareRuntime({directory, config, files: aliceStart, fingerprints: {"retrom-runtime/xsystem4": "b".repeat(64)}}).targetId).toBe("xsystem4");
  const ainOnly = ["Game.ain", "GameBA.ald"].map(file);
  expect(configureRuntime({...directory, coreIds: ["xsystem4"], files: ainOnly}).content).toEqual({kind: "XSYSTEM4_PROJECT"});
  expect(() => configureRuntime({...directory, coreIds: ["xsystem4"], files: ["readme.txt", "Game.exe"].map(file)}))
    .toThrow("RUNTIME_XSYSTEM4_PROJECT_INVALID");
  expect(() => configureRuntime({...directory, coreIds: ["xsystem4"], files: ["System40.ini", "system40.ini"].map(file)}))
    .toThrow("RUNTIME_XSYSTEM4_PROJECT_INVALID");
});
