import distribution from "../../catsystem2/distribution.json" with {type: "json"};
import {catsystem2CheckpointFormat, catsystem2CheckpointLimit} from "../../catsystem2/adapter.js";
import {contentLimits} from "../../content-io/limits.js";
import {eagerPolicy, rangePolicy} from "../../provider/content-policies.js";
import {defineAdapter, defineTarget} from "../../provider/declarations.js";

const assets = distribution.browser.map(path => `assets/catsystem2_web/${path}`);

export const catsystem2Adapter = defineAdapter({
  id: "catsystem2-web", kind: "CATSYSTEM2_WEB", abi: "catsystem2-web-standalone",
  capabilities: {checkpoint: true, frameCounter: true, pause: false, screenshot: true, standardGamepad: true, volume: false},
  checkpoint: {semantics: "INSTANT", writeFormat: catsystem2CheckpointFormat, readFormats: [catsystem2CheckpointFormat]},
});

export const catsystem2Target = defineTarget({
  id: "catsystem2", displayName: "CatSystem2", adapterId: catsystem2Adapter.id,
  assetPaths: assets, coreAssetPaths: assets, checkpointMaxBytes: catsystem2CheckpointLimit,
  frameMode: "SAME_ORIGIN_BLANK", implementation: {}, inputFilter: true,
  hostKeyboardShortcuts: ["MENU"], nativeSettings: false, requiresThreads: false,
  inputs: [{cardinality: "ONE", kind: "FILE_TREE", optional: false, role: "game"}],
  contentIO: {game: rangePolicy("ASYNC", contentLimits.indexedFile)},
  contentMembers: {game: {movie: eagerPolicy(contentLimits.indexedFile, {mode: "ON_OPEN", result: "BLOB"})}},
  targetOptionsSchema: {type: "object", additionalProperties: false, required: [], properties: {}},
  videoModes: ["original", "pixel", "smooth"],
});
