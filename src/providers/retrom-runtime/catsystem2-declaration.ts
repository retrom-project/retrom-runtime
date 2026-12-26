import distribution from "../../catsystem2/distribution.json" with {type: "json"};
import {catsystem2GameSaveFormat, catsystem2GameSaveLimit} from "../../catsystem2/game-save.js";
import {contentLimits} from "../../content-io/limits.js";
import {archiveFetchPolicy, eagerPolicy, rangePolicy} from "../../provider/content-policies.js";
import {defineAdapter, defineTarget} from "../../provider/declarations.js";
import {optionalTranslationContentIO, optionalTranslationInput} from "../../provider/translation-hook.js";
import {catSystem2TextEncodings} from "../../catsystem2/options.js";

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
  inputs: [{cardinality: "ONE", kind: "FILE_TREE", optional: false, role: "game"}, optionalTranslationInput],
  contentIO: {game: rangePolicy("ASYNC", contentLimits.indexedFile), ...optionalTranslationContentIO()},
  contentMembers: {game: {movie: eagerPolicy(contentLimits.indexedFile, {mode: "ON_OPEN", result: "BLOB"})}},
  fetchPolicy: archiveFetchPolicy,
  targetOptionsSchema: {type: "object", additionalProperties: false, required: [], properties: {
    textEncoding: {type: "string", enum: [...catSystem2TextEncodings]},
    enginePath: {type: "string", format: "safe-path", maxLength: 240},
    overlayRoot: {type: "string", format: "safe-path", maxLength: 240},
    overlayFontPath: {type: "string", format: "safe-path", maxLength: 240},
    textCodepagePath: {type: "string", format: "safe-path", maxLength: 240},
  }},
  videoModes: ["original", "smooth"],
});
