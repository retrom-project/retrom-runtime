import {defineAdapter, defineTarget} from "../../provider/declarations.js";
import {archiveFetchPolicy, rangePolicy} from "../../provider/content-policies.js";
import {contentLimits} from "../../content-io/limits.js";
import {optionalTranslationContentIO, optionalTranslationInput} from "../../provider/translation-hook.js";
import {generalMidiSoundfontAssetPath, sharedVnCjkFontAssetPath} from "../../provider/lazy-core-asset.js";
import {livenyanBrowserAssets, livenyanTextEncodings} from "../../livenyan/adapter.js";
import {livenyanSaveFormat, livenyanSaveMaximum} from "../../livenyan/checkpoint.js";

const files = livenyanBrowserAssets.map(file => `assets/livenyan/${file}`);
const safePathOption = {type: "string", format: "safe-path", maxLength: 240} as const;

export const livenyanAdapter = defineAdapter({
  id: "livenyan-web",
  kind: "LIVEMAKER_WEB",
  abi: "livenyan-host-v1",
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
    writeFormat: livenyanSaveFormat,
    readFormats: [livenyanSaveFormat],
  },
});

export const livemakerTarget = defineTarget({
  id: "livemaker",
  displayName: "LiveMaker (livenyan)",
  adapterId: livenyanAdapter.id,
  assetPaths: [...files, generalMidiSoundfontAssetPath, sharedVnCjkFontAssetPath],
  coreAssetPaths: files,
  checkpointMaxBytes: livenyanSaveMaximum,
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
    required: ["textEncoding"],
    properties: {
      overlayRoot: safePathOption,
      overlayFontPath: safePathOption,
      textCodepagePath: safePathOption,
      textEncoding: {type: "string", enum: livenyanTextEncodings},
    },
  },
  videoModes: ["original", "smooth"],
});
