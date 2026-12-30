import {defineAdapter, defineTarget} from "../../provider/declarations.js";
import {archiveFetchPolicy, rangePolicy} from "../../provider/content-policies.js";
import {sharedVnCjkFontAssetPath} from "../../provider/lazy-core-asset.js";
import {optionalTranslationContentIO, optionalTranslationInput} from "../../provider/translation-hook.js";
import {contentLimits} from "../../content-io/limits.js";

const files = ["artemis.mjs", "artemis.wasm", "font.ttf"].map(file => `assets/artemis/${file}`);

export const artemisAdapter = defineAdapter({
  id: "artemis-web",
  kind: "ARTEMIS_WEB",
  abi: "artemis-host-v1",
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
    writeFormat: "artemis-save-files-v1",
    readFormats: ["artemis-save-files-v1"],
  },
});

export const artemisTarget = defineTarget({
  id: "artemis",
  displayName: "Artemis Engine",
  adapterId: artemisAdapter.id,
  assetPaths: [...files, sharedVnCjkFontAssetPath],
  coreAssetPaths: files,
  checkpointMaxBytes: 128 * 1024 * 1024,
  frameMode: "SAME_ORIGIN_BLANK",
  implementation: {},
  inputFilter: true,
  hostKeyboardShortcuts: ["MENU"],
  nativeSettings: false,
  requiresThreads: false,
  inputs: [{cardinality: "ONE", kind: "FILE_TREE", optional: false, role: "game"}, optionalTranslationInput],
  contentIO: {game: rangePolicy("ASYNC", contentLimits.indexedFile), ...optionalTranslationContentIO()},
  fetchPolicy: archiveFetchPolicy,
  targetOptionsSchema: {type: "object", additionalProperties: false, required: [], properties: {}},
  videoModes: ["original", "smooth"],
});
