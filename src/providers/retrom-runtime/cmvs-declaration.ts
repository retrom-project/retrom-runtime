import {defineAdapter, defineTarget} from "../../provider/declarations.js";
import {archiveFetchPolicy, rangePolicy} from "../../provider/content-policies.js";
import {contentLimits} from "../../content-io/limits.js";
import {sharedVnCjkFontAssetPath} from "../../provider/lazy-core-asset.js";
import {optionalTranslationContentIO, optionalTranslationInput} from "../../provider/translation-hook.js";
import {cmvsEngineProfiles, cmvsTextEncodings} from "../../cmvs/adapter.js";

const files = ["cmvs.mjs", "cmvs-worker.mjs", "cmvs_bg.wasm", "audio-worklet.mjs", "font.ttf"]
  .map(file => `assets/cmvs/${file}`);

export const cmvsAdapter = defineAdapter({
  id: "cmvs-web",
  kind: "CMVS_WEB",
  abi: "cmvs-host-v1",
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
    writeFormat: "cmvs-save-files-v1",
    readFormats: ["cmvs-save-files-v1"],
  },
});

export const cmvsTarget = defineTarget({
  id: "cmvs",
  displayName: "CMVS / CVNS",
  adapterId: cmvsAdapter.id,
  assetPaths: [...files, sharedVnCjkFontAssetPath],
  coreAssetPaths: files,
  checkpointMaxBytes: 128 * 1024 * 1024,
  frameMode: "SAME_ORIGIN_BLANK",
  implementation: {},
  inputFilter: true,
  hostKeyboardShortcuts: ["MENU"],
  nativeSettings: false,
  requiresThreads: true,
  inputs: [{cardinality: "ONE", kind: "FILE_TREE", optional: false, role: "game"}, optionalTranslationInput],
  contentIO: {game: rangePolicy("SYNC_WORKER", contentLimits.indexedFile), ...optionalTranslationContentIO()},
  fetchPolicy: archiveFetchPolicy,
  targetOptionsSchema: {
    type: "object",
    additionalProperties: false,
    required: ["engineProfile", "textEncoding"],
    properties: {
      textEncoding: {type: "string", enum: cmvsTextEncodings},
      engineProfile: {type: "string", enum: cmvsEngineProfiles},
    },
  },
  videoModes: ["original", "smooth"],
});
