import {expect, it} from "vitest";
import {configureRuntime} from "../runtime/configure.js";
import {prepareRuntime} from "../runtime/prepare.js";
import {runtimeCatalog} from "../runtime/catalog.js";

const file = (logicalKey: string) => ({name: logicalKey, logicalKey, sizeBytes: 128, sha256: "a".repeat(64)});
const directory = {platformId: "artemis", defaultCoreId: "artemis", allowedCoreIds: ["artemis"]};

it("recognizes multi-volume PFS and extracted Artemis projects with GAME_SAVE and ON_DEMAND_AND_PRELOAD", () => {
  const files = ["Game.pfs", "Game.pfs.000", "Game_chs.pfs.025", "movie/op.dat"].map(file);
  const config = configureRuntime({...directory, coreIds: ["artemis"], files});
  expect(config).toEqual({content: {kind: "ARTEMIS_PROJECT"}});
  const prepared = prepareRuntime({directory, config, files, fingerprints: {"retrom-runtime/artemis": "b".repeat(64)}});
  expect(prepared.targetId).toBe("artemis");
  expect(prepared.resources[0]).toMatchObject({kind: "FILE_TREE", files: files.map(f => f.logicalKey)});
  expect(prepared.checkpoint).toMatchObject({semantics: "GAME_SAVE"});
  const target = runtimeCatalog().providers.flatMap(p => p.targets).find(t => t.id === "artemis");
  expect(target?.capabilities).toMatchObject({contentLoading: "ON_DEMAND_AND_PRELOAD", standardGamepad: true});

  const extracted = ["system.ini", "script/boot.iet"].map(file);
  expect(configureRuntime({...directory, coreIds: ["artemis"], files: extracted})).toEqual({
    content: {kind: "ARTEMIS_PROJECT"},
  });
});

it("rejects projects lacking any root .pfs archive or system.ini", () => {
  expect(() => configureRuntime({...directory, coreIds: ["artemis"], files: ["readme.txt", "data/file.bin"].map(file)}))
    .toThrow("RUNTIME_ARTEMIS_PROJECT_INVALID");
});
