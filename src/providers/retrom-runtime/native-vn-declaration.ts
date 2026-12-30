import {defineAdapter, defineTarget, type TargetOptionsSchema} from "../../provider/declarations.js";
import {archiveFetchPolicy, eagerPolicy, rangePolicy} from "../../provider/content-policies.js";
import {contentLimits} from "../../content-io/limits.js";
import {sharedVnCjkFontAssetPath} from "../../provider/lazy-core-asset.js";
import type {NativeVnCore} from "../../native-vn/adapter.js";

function nativeVn(core: NativeVnCore, id: string, displayName: string) {
  const adapter = defineAdapter({
    id: core + "-web", kind: "SOFTPAL_WEB", abi: core + "-host-v1",
    capabilities: {checkpoint: true, frameCounter: true, pause: true, screenshot: true, standardGamepad: true, volume: true},
    checkpoint: {semantics: "GAME_SAVE", writeFormat: core + "-save-files-v1", readFormats: [core + "-save-files-v1"]},
  });
  const assets = [core + ".mjs", core + "-engine.mjs", core + ".wasm", "font.ttf"].map(file => "assets/" + core + "/" + file);
  const overlayProperties: TargetOptionsSchema["properties"] = {
    overlayRoot: {type: "string", format: "safe-path", maxLength: 240},
    overlayFontPath: {type: "string", format: "safe-path", maxLength: 240},
  };
  const options: TargetOptionsSchema = {
    type: "object" as const, additionalProperties: false, required: ["language", "textEncoding"],
    properties: {...overlayProperties, textEncoding: {type: "string" as const, enum: ["gbk", "sjis", "utf8"]},
      language: {type: "string" as const, enum: ["cn", "jp", "tc"]},
      soundApi: {type: "string" as const, enum: ["auto", "combined", "preloaded"]}},
  };
  const target = defineTarget({
    id, displayName, adapterId: adapter.id, assetPaths: [...assets, sharedVnCjkFontAssetPath], coreAssetPaths: assets,
    checkpointMaxBytes: 128 * 1024 * 1024, frameMode: "SAME_ORIGIN_BLANK", implementation: {},
    inputFilter: true, hostKeyboardShortcuts: ["MENU"], nativeSettings: false, requiresThreads: false,
    inputs: [
      {cardinality: "ONE", kind: "FILE_TREE", optional: false, role: "game"},
      {cardinality: "ONE", kind: "ROM_BLOB", optional: true, role: "translation"},
    ],
    contentIO: {
      game: rangePolicy("ASYNC", contentLimits.indexedFile),
      translation: eagerPolicy(contentLimits.translationFile),
    }, fetchPolicy: archiveFetchPolicy,
    targetOptionsSchema: options, videoModes: ["original", "smooth"],
  });
  return {adapter, target};
}
export const softpal = nativeVn("softpal", "softpal", "SoftPAL / sena-rs");
