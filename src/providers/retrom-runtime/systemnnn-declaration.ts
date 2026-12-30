import {defineAdapter, defineTarget, type TargetOptionsSchema} from "../../provider/declarations.js";
import {archiveFetchPolicy, rangePolicy} from "../../provider/content-policies.js";
import {contentLimits} from "../../content-io/limits.js";
import {optionalTranslationContentIO, optionalTranslationInput} from "../../provider/translation-hook.js";
import {sharedVnCjkFontAssetPath} from "../../provider/lazy-core-asset.js";
import {systemnnnTextEncodings} from "../../systemnnn/adapter.js";

const systemnnnAssetFiles = [
  "assets/systemnnn/systemnnn.mjs",
  "assets/systemnnn/systemnnn-worker.mjs",
  "assets/systemnnn/systemnnn.wasm",
  "assets/systemnnn/audio-worklet.mjs",
  "assets/systemnnn/font.ttf",
] as const;

const systemnnnOptionsSchema: TargetOptionsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["textEncoding"],
  properties: {textEncoding: {type: "string", enum: systemnnnTextEncodings}},
};

export const systemnnnAdapter = defineAdapter({
  id: "systemnnn-web",
  kind: "SYSTEMNNN_WEB",
  abi: "systemnnn-host-v1",
  capabilities: {
    checkpoint: true,
    frameCounter: true,
    pause: true,
    screenshot: true,
    standardGamepad: true,
    volume: true,
  },
  checkpoint: {
    semantics: "GAME_SAVE",
    writeFormat: "systemnnn-save-files-v1",
    readFormats: ["systemnnn-save-files-v1"],
  },
});

export const systemnnnTarget = defineTarget({
  id: "systemnnn",
  displayName: "SystemNNN",
  adapterId: systemnnnAdapter.id,
  assetPaths: [...systemnnnAssetFiles, sharedVnCjkFontAssetPath],
  coreAssetPaths: [...systemnnnAssetFiles],
  checkpointMaxBytes: 128 * 1024 * 1024,
  frameMode: "SAME_ORIGIN_BLANK",
  hostKeyboardShortcuts: ["MENU"],
  implementation: {},
  inputFilter: true,
  nativeSettings: false,
  requiresThreads: true,
  targetOptionsSchema: systemnnnOptionsSchema,
  videoModes: ["original", "smooth"],
  inputs: [{cardinality: "ONE", kind: "FILE_TREE", optional: false, role: "game"}, optionalTranslationInput],
  contentIO: {game: rangePolicy("SYNC_WORKER", contentLimits.indexedFile), ...optionalTranslationContentIO()},
  fetchPolicy: archiveFetchPolicy,
});
