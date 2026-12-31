import {defineAdapter, defineTarget} from "../../provider/declarations.js";
import {largeArchiveFetchPolicy, rangePolicy} from "../../provider/content-policies.js";
import {sharedVnCjkFontAssetPath} from "../../provider/lazy-core-asset.js";
import {optionalTranslationContentIO, optionalTranslationInput} from "../../provider/translation-hook.js";
import {contentLimits} from "../../content-io/limits.js";
import {bgiTextEncodings} from "../../bgi/adapter.js";
const files = ["ethornell.mjs", "ethornell-worker.mjs", "ethornell_bg.wasm", "audio-worklet.mjs", "font.ttf"]
  .map(file => `assets/ethornell/${file}`);
export const bgiAdapter = defineAdapter({id: "ethornell-web", kind: "BGI_WEB", abi: "ethornell-host-v1",
  capabilities: {checkpoint: true, frameCounter: true, pause: true, screenshot: true, standardGamepad: true, volume: true},
  checkpoint: {semantics: "GAME_SAVE", writeFormat: "bgi-save-files-v1", readFormats: ["bgi-save-files-v1"]}});
export const bgiTarget = defineTarget({id: "bgi", displayName: "BGI / Ethornell", adapterId: bgiAdapter.id,
  assetPaths: [...files, sharedVnCjkFontAssetPath], coreAssetPaths: files, checkpointMaxBytes: 128 * 1024 * 1024,
  frameMode: "SAME_ORIGIN_BLANK", implementation: {}, inputFilter: true,
  hostKeyboardShortcuts: ["MENU"], nativeSettings: false, requiresThreads: true,
  inputs: [{cardinality: "ONE", kind: "FILE_TREE", optional: false, role: "game"}, optionalTranslationInput],
  contentIO: {game: rangePolicy("SYNC_WORKER", contentLimits.indexedFile), ...optionalTranslationContentIO()},
  fetchPolicy: largeArchiveFetchPolicy,
  targetOptionsSchema: {type: "object", additionalProperties: false, required: ["textEncoding"],
    properties: {
      textEncoding: {type: "string", enum: bgiTextEncodings},
      overlayRoot: {type: "string", format: "safe-path", maxLength: 240},
      overlayFontPath: {type: "string", format: "safe-path", maxLength: 240},
    }},
  videoModes: ["original", "smooth"]});
