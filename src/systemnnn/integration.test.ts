import {expect, it} from "vitest";
import {configureRuntime} from "../runtime/configure.js";
import {prepareRuntime} from "../runtime/prepare.js";
import {runtimeCatalog} from "../runtime/catalog.js";

const file = (logicalKey: string) => ({name: logicalKey, logicalKey, sizeBytes: 128, sha256: "a".repeat(64)});
const directory = {platformId: "systemnnn", defaultCoreId: "systemnnn", allowedCoreIds: ["systemnnn"]};

it("recognizes a SystemNNN project, preserves original archives and declares GAME_SAVE with both cache modes", () => {
  const files = ["spt/sys.spt", "init/game.xtx", "dwq/bg.gpk", "Game.exe"].map(file);
  const config = configureRuntime({...directory, coreIds: ["systemnnn"], files});
  expect(config).toEqual({content: {kind: "SYSTEMNNN_PROJECT"}, cores: {systemnnn: {options: {textEncoding: "auto"}}}});
  const prepared = prepareRuntime({directory, config, files, fingerprints: {"retrom-runtime/systemnnn": "b".repeat(64)}});
  expect(prepared.targetId).toBe("systemnnn");
  expect(prepared.resources[0]).toMatchObject({kind: "FILE_TREE", files: files.map(f => f.logicalKey)});
  expect(prepared.checkpoint).toMatchObject({semantics: "GAME_SAVE"});
  const target = runtimeCatalog().providers.flatMap(p => p.targets).find(t => t.id === "systemnnn");
  expect(target?.capabilities).toMatchObject({contentLoading: "ON_DEMAND_AND_PRELOAD", standardGamepad: true});
});

it("accepts encrypted init2 projects and rejects unrelated trees or case collisions", () => {
  const encrypted = ["spt/sys.spt", "init2/game.fxf", "Game.exe"].map(file);
  const config = configureRuntime({...directory, coreIds: ["systemnnn"], files: encrypted});
  expect(prepareRuntime({directory, config, files: encrypted, fingerprints: {"retrom-runtime/systemnnn": "b".repeat(64)}}).targetId).toBe("systemnnn");
  expect(() => configureRuntime({...directory, coreIds: ["systemnnn"], files: ["readme.txt", "Game.exe"].map(file)}))
    .toThrow("RUNTIME_SYSTEMNNN_PROJECT_INVALID");
  expect(() => configureRuntime({...directory, coreIds: ["systemnnn"], files: ["spt/sys.spt", "SPT/SYS.SPT", "init/game.xtx"].map(file)}))
    .toThrow("RUNTIME_SYSTEMNNN_PROJECT_INVALID");
});
