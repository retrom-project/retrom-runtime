import {expect, it} from "vitest";
import {configureRuntime} from "../runtime/configure.js";
import {prepareRuntime} from "../runtime/prepare.js";
import {projectLaunchOptions} from "../runtime/kirikiri-patches.js";
import {runtimeCatalog} from "../runtime/catalog.js";
import {livenyanDerivedMediaDir, livenyanDerivedMediaManifestPath} from "./media.js";

const file = (logicalKey: string) => ({name: logicalKey, logicalKey, sizeBytes: 128, sha256: "a".repeat(64)});
const directory = {platformId: "livemaker", defaultCoreId: "livenyan", allowedCoreIds: ["livenyan"]};

it("recognizes a LiveMaker project by structure and declares GAME_SAVE with original video mode", () => {
  const files = ["Diana.exe", "live.dll", "readme.txt"].map(file);
  const config = configureRuntime({...directory, coreIds: ["livenyan"], files});
  expect(config).toEqual({content: {kind: "LIVEMAKER_PROJECT"}, cores: {livenyan: {options: {textEncoding: "auto"}}}});
  const prepared = prepareRuntime({directory, config, files, fingerprints: {"retrom-runtime/livemaker": "b".repeat(64)}});
  expect(prepared.targetId).toBe("livemaker");
  expect(prepared.resources[0]).toMatchObject({kind: "FILE_TREE", files: files.map(f => f.logicalKey)});
  expect(prepared.checkpoint).toMatchObject({semantics: "GAME_SAVE"});
  const target = runtimeCatalog().providers.flatMap(p => p.targets).find(t => t.id === "livemaker");
  expect(target?.capabilities).toMatchObject({contentLoading: "ON_DEMAND_AND_PRELOAD", standardGamepad: true, requiresThreads: true});
  expect(target?.capabilities.videoModes).toEqual(["original", "smooth"]);
});

it("accepts vf-dat, split-dat with loose files, and loose-dir live.lpb while rejecting unrelated files or case collisions", () => {
  const vfDat = ["game.dat", "dakishime100.exe", "live.dll"].map(file);
  expect(configureRuntime({...directory, coreIds: ["livenyan"], files: vfDat}).content).toEqual({kind: "LIVEMAKER_PROJECT"});

  const split = ["game.dat", "game.001", "game.002", "game.003", "f9813355d5bcd1affa10824/db.tsv"].map(file);
  const splitConfig = configureRuntime({...directory, coreIds: ["livenyan"], files: split});
  expect(splitConfig.content).toEqual({kind: "LIVEMAKER_PROJECT"});
  const splitPrepared = prepareRuntime({directory, config: splitConfig, files: split, fingerprints: {"retrom-runtime/livemaker": "b".repeat(64)}});
  expect(splitPrepared.resources[0]).toMatchObject({kind: "FILE_TREE", files: split.map(f => f.logicalKey)});

  const extracted = ["live.lpb", "00000001.lsb", "live.dll"].map(file);
  expect(configureRuntime({...directory, coreIds: ["livenyan"], files: extracted}).content).toEqual({kind: "LIVEMAKER_PROJECT"});

  expect(() => configureRuntime({...directory, coreIds: ["livenyan"], files: ["readme.txt", "cover.png"].map(file)}))
    .toThrow("RUNTIME_LIVEMAKER_PROJECT_INVALID");
  expect(() => configureRuntime({...directory, coreIds: ["livenyan"], files: ["Live.dll", "live.dll"].map(file)}))
    .toThrow("RUNTIME_LIVEMAKER_PROJECT_INVALID");
});

it("includes .retrom/media/livemaker/ in prepareRuntime without triggering launch schemes or leaking patches", () => {
  const mediaClip = `${livenyanDerivedMediaDir}clip-0001-0123456789ab.mp4`;
  const files = [
    "SubDir/game.exe",
    "SubDir/live.dll",
    `SubDir/${livenyanDerivedMediaManifestPath}`,
    `SubDir/${mediaClip}`,
  ].map(file);
  const config = configureRuntime({...directory, coreIds: ["livenyan"], files});
  expect(config).toEqual({content: {kind: "LIVEMAKER_PROJECT"}, cores: {livenyan: {options: {textEncoding: "auto"}}}});
  expect(projectLaunchOptions({files, configuration: config})).toEqual({items: [], selectedId: ""});

  const prepared = prepareRuntime({directory, config, files, fingerprints: {"retrom-runtime/livemaker": "b".repeat(64)}});
  expect(prepared.resources[0]?.files).toEqual([
    "SubDir/game.exe",
    "SubDir/live.dll",
    `SubDir/${livenyanDerivedMediaManifestPath}`,
    `SubDir/${mediaClip}`,
  ]);
  expect(prepared.resources[0]?.paths).toEqual({
    "SubDir/game.exe": "game.exe",
    "SubDir/live.dll": "live.dll",
    [`SubDir/${livenyanDerivedMediaManifestPath}`]: livenyanDerivedMediaManifestPath,
    [`SubDir/${mediaClip}`]: mediaClip,
  });
});
