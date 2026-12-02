import {expect, it} from "vitest";
import {configureRuntime} from "../runtime/configure.js";
import {prepareRuntime} from "../runtime/prepare.js";
import {runtimeCatalog} from "../runtime/catalog.js";

const file = (logicalKey: string) => ({name: logicalKey, logicalKey, sizeBytes: 128, sha256: "a".repeat(64)});
const directory = {platformId: "cmvs", defaultCoreId: "cmvs", allowedCoreIds: ["cmvs"]};

it("recognizes CMVS/CVNS projects, preserves original packs and declares GAME_SAVE with both cache modes", () => {
  for (const startScript of ["data/pack/start.ps3", "data/pack/start.ps2", "data/pack/start.pss"]) {
    const files = [startScript, "data/pack/script.cpz", "data/pack/cg.cpz", "cmvs64.exe"].map(file);
    const config = configureRuntime({...directory, coreIds: ["cmvs"], files});
    expect(config).toEqual({
      content: {kind: "CMVS_PROJECT"},
      cores: {cmvs: {options: {textEncoding: "auto", engineProfile: "auto"}}},
    });
    const prepared = prepareRuntime({directory, config, files, fingerprints: {"retrom-runtime/cmvs": "b".repeat(64)}});
    expect(prepared.targetId).toBe("cmvs");
    expect(prepared.resources[0]).toMatchObject({kind: "FILE_TREE", files: files.map(f => f.logicalKey)});
    expect(prepared.checkpoint).toMatchObject({semantics: "GAME_SAVE"});
  }
  const target = runtimeCatalog().providers.flatMap(p => p.targets).find(t => t.id === "cmvs");
  expect(target?.capabilities).toMatchObject({
    contentLoading: "ON_DEMAND_AND_PRELOAD",
    requiresThreads: true,
    standardGamepad: true,
  });
});

it("rejects missing required files, ambiguous start scripts and case collisions", () => {
  expect(() => configureRuntime({...directory, coreIds: ["cmvs"], files: ["data/pack/start.ps3", "cmvs.exe"].map(file)}))
    .toThrow("RUNTIME_CMVS_PROJECT_INVALID");
  expect(() => configureRuntime({...directory, coreIds: ["cmvs"], files: ["data/pack/script.cpz", "cmvs.exe"].map(file)}))
    .toThrow("RUNTIME_CMVS_PROJECT_INVALID");
  expect(() => configureRuntime({...directory, coreIds: ["cmvs"], files: ["data/pack/start.ps3", "data/pack/start.ps2", "data/pack/script.cpz"].map(file)}))
    .toThrow("RUNTIME_CMVS_PROJECT_INVALID");
  expect(() => configureRuntime({...directory, coreIds: ["cmvs"], files: ["data/pack/start.ps3", "data/pack/script.cpz", "DATA/PACK/SCRIPT.CPZ"].map(file)}))
    .toThrow("RUNTIME_CMVS_PROJECT_INVALID");
});
