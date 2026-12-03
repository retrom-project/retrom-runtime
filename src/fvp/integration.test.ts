import {expect, it} from "vitest";
import {configureRuntime} from "../runtime/configure.js";
import {prepareRuntime} from "../runtime/prepare.js";
import {runtimeCatalog} from "../runtime/catalog.js";

const file = (logicalKey: string) => ({name: logicalKey, logicalKey, sizeBytes: 128, sha256: "a".repeat(64)});
const directory = {platformId: "fvp", defaultCoreId: "rfvp", allowedCoreIds: ["rfvp"]};

it("recognizes FVP .hcb and .bch projects and declares GAME_SAVE with ON_DEMAND_AND_PRELOAD", () => {
  const files = ["game.hcb", "game_chn.bch", "graph.bin", "bgm.bin", "graph/override"].map(file);
  const config = configureRuntime({...directory, coreIds: ["rfvp"], files});
  expect(config).toEqual({content: {kind: "FVP_PROJECT"}, cores: {rfvp: {options: {textEncoding: "auto"}}}});
  const prepared = prepareRuntime({directory, config, files, fingerprints: {"retrom-runtime/fvp": "b".repeat(64)}});
  expect(prepared.targetId).toBe("fvp");
  expect(prepared.resources[0]).toMatchObject({kind: "FILE_TREE", files: files.map(f => f.logicalKey)});
  expect(prepared.checkpoint).toMatchObject({semantics: "GAME_SAVE"});
  const target = runtimeCatalog().providers.flatMap(p => p.targets).find(t => t.id === "fvp");
  expect(target?.capabilities).toMatchObject({contentLoading: "ON_DEMAND_AND_PRELOAD", standardGamepad: true});
});

it("accepts standalone .bch projects and rejects missing scripts or case collisions", () => {
  const bchOnly = ["patched.bch", "graph.bin"].map(file);
  const config = configureRuntime({...directory, coreIds: ["rfvp"], files: bchOnly});
  expect(prepareRuntime({directory, config, files: bchOnly, fingerprints: {"retrom-runtime/fvp": "b".repeat(64)}}).targetId).toBe("fvp");
  expect(() => configureRuntime({...directory, coreIds: ["rfvp"], files: ["graph.bin", "Game.exe"].map(file)}))
    .toThrow("RUNTIME_FVP_PROJECT_INVALID");
  expect(() => configureRuntime({...directory, coreIds: ["rfvp"], files: ["sub/game.hcb", "graph.bin"].map(file)}))
    .toThrow("RUNTIME_FVP_PROJECT_INVALID");
  expect(() => configureRuntime({...directory, coreIds: ["rfvp"], files: ["game.hcb", "GAME.HCB"].map(file)}))
    .toThrow("RUNTIME_FVP_PROJECT_INVALID");
});
