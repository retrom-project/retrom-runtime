import {defineAdapter, defineTarget} from "../../provider/declarations.js";
import {archiveFetchPolicy, eagerPolicy, rangePolicy} from "../../provider/content-policies.js";
import {optionalTranslationContentIO, optionalTranslationInput} from "../../provider/translation-hook.js";
import {contentLimits} from "../../content-io/limits.js";
import distribution from "../../renpy/distribution.json" with {type: "json"};
import {renpyEngineVersions} from "../../renpy/engine-detect.js";
import {renpyGameSaveFormat, renpyGameSaveLimit} from "../../renpy/game-save.js";

const assets = distribution.browser.map(path => `assets/renpy_web/${path}`);

export const renpyAdapter = defineAdapter({
  id: "renpy-web",
  kind: "RENPY_WEB",
  abi: "renpy-web-v1",
  capabilities: {
    checkpoint: true,
    frameCounter: true,
    pause: false,
    screenshot: true,
    standardGamepad: true,
    volume: true,
  },
  checkpoint: {
    semantics: "GAME_SAVE",
    writeFormat: renpyGameSaveFormat,
    readFormats: [renpyGameSaveFormat],
  },
});

export const renpyTarget = defineTarget({
  id: "renpy",
  displayName: "Ren'Py",
  adapterId: renpyAdapter.id,
  assetPaths: assets,
  coreAssetPaths: assets,
  checkpointMaxBytes: renpyGameSaveLimit,
  frameMode: "SAME_ORIGIN_BLANK",
  implementation: {},
  inputFilter: true,
  hostKeyboardShortcuts: ["MENU"],
  nativeSettings: false,
  requiresThreads: false,
  inputs: [{cardinality: "ONE", kind: "FILE_TREE", optional: false, role: "game"}, optionalTranslationInput],
  contentIO: {game: rangePolicy("ASYNC", contentLimits.indexedFile), ...optionalTranslationContentIO()},
  contentMembers: {game: {movie: eagerPolicy(contentLimits.indexedFile, {mode: "ON_OPEN", result: "BLOB"})}},
  fetchPolicy: archiveFetchPolicy,
  targetOptionsSchema: {
    type: "object",
    additionalProperties: false,
    required: ["engineVersion"],
    properties: {
      engineVersion: {type: "string", enum: renpyEngineVersions},
    },
  },
  videoModes: ["original", "smooth"],
});
