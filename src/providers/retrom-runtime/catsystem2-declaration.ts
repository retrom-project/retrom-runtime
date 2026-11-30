import distribution from "../../catsystem2/distribution.json" with {type: "json"};
import {catsystem2GameSaveFormat, catsystem2GameSaveLimit} from "../../catsystem2/game-save.js";
import {contentLimits} from "../../content-io/limits.js";
import {BLOCK_BYTES} from "../../content-io/source.js";
import {eagerPolicy, rangePolicy} from "../../provider/content-policies.js";
import {defineAdapter, defineTarget} from "../../provider/declarations.js";

const assets = distribution.browser.map(path => `assets/catsystem2_web/${path}`);

export const catsystem2Adapter = defineAdapter({
  id: "catsystem2-web", kind: "CATSYSTEM2_WEB", abi: "catsystem2-web-standalone",
  capabilities: {checkpoint: true, frameCounter: true, pause: false, screenshot: true, standardGamepad: true, volume: false},
  checkpoint: {semantics: "GAME_SAVE", writeFormat: catsystem2GameSaveFormat, readFormats: [catsystem2GameSaveFormat]},
});

export const catsystem2Target = defineTarget({
  id: "catsystem2", displayName: "CatSystem2", adapterId: catsystem2Adapter.id,
  assetPaths: assets, coreAssetPaths: assets, checkpointMaxBytes: catsystem2GameSaveLimit,
  frameMode: "SAME_ORIGIN_BLANK", implementation: {}, inputFilter: true,
  hostKeyboardShortcuts: ["MENU"], nativeSettings: false, requiresThreads: false,
  inputs: [{cardinality: "ONE", kind: "FILE_TREE", optional: false, role: "game"}],
  contentIO: {game: rangePolicy("ASYNC", contentLimits.indexedFile)},
  contentMembers: {game: {movie: eagerPolicy(contentLimits.indexedFile, {mode: "ON_OPEN", result: "BLOB"})}},
  fetchPolicy: {smallFileThresholdBytes: BLOCK_BYTES, networkWindowBytes: BLOCK_BYTES},
  targetOptionsSchema: {type: "object", additionalProperties: false, required: [], properties: {}},
  videoModes: ["original", "pixel", "smooth"],
});
