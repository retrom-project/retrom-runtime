import {defineAdapter, defineTarget, type TargetDeclaration} from "../../provider/declarations.js";
import {archiveFetchPolicy, rangePolicy} from "../../provider/content-policies.js";
import {sharedVnCjkFontAssetPath} from "../../provider/lazy-core-asset.js";
import {optionalTranslationContentIO, optionalTranslationInput, panCjkFallbackFontAssetPath} from "../../provider/translation-hook.js";
import {contentLimits} from "../../content-io/limits.js";

function siglusFamilyAdapter(id: string, kind: "SIGLUS_WEB" | "REALLIVE_WEB" | "AVG32_WEB", format: string) {
  return defineAdapter({
    id, kind, abi: "siglus-host-v1",
    capabilities: {checkpoint: true, frameCounter: true, pause: true, screenshot: true, standardGamepad: true, volume: true},
    checkpoint: {semantics: "GAME_SAVE", writeFormat: format, readFormats: [format]},
  });
}

function siglusFamilyTarget(
  id: string, displayName: string, adapterId: string,
  targetOptionsSchema: NonNullable<TargetDeclaration["targetOptionsSchema"]>,
  supportsTranslation = false,
) {
  const coreAssetPaths = ["assets/siglus/siglus.mjs", "assets/siglus/siglus_bg.wasm"];
  return defineTarget({
    id, displayName, adapterId,
    assetPaths: [
      ...coreAssetPaths,
      sharedVnCjkFontAssetPath,
      ...(supportsTranslation ? [panCjkFallbackFontAssetPath] : []),
    ],
    coreAssetPaths,
    checkpointMaxBytes: 128 * 1024 * 1024,
    frameMode: "SAME_ORIGIN_BLANK", implementation: {}, inputFilter: true,
    hostKeyboardShortcuts: ["MENU"], nativeSettings: false, requiresThreads: false,
    inputs: supportsTranslation
      ? [{cardinality: "ONE", kind: "FILE_TREE", optional: false, role: "game"}, optionalTranslationInput]
      : [{cardinality: "ONE", kind: "FILE_TREE", optional: false, role: "game"}],
    contentIO: {
      game: rangePolicy("ASYNC", contentLimits.indexedFile),
      ...(supportsTranslation ? optionalTranslationContentIO() : {}),
    },
    fetchPolicy: archiveFetchPolicy,
    targetOptionsSchema,
    videoModes: ["original", "smooth"],
  });
}

export const siglusAdapter = siglusFamilyAdapter("siglus-web", "SIGLUS_WEB", "siglus-save-files-v1");
export const siglusTarget = siglusFamilyTarget("siglus", "SiglusEngine", siglusAdapter.id, {
  type: "object", additionalProperties: false, required: ["language"],
  properties: {language: {type: "string", enum: ["chs", "original"]}},
}, true);

export const realliveAdapter = siglusFamilyAdapter("reallive-web", "REALLIVE_WEB", "reallive-save-files-v1");
export const realliveTarget = siglusFamilyTarget("reallive", "RealLive", realliveAdapter.id, {
  type: "object", additionalProperties: false, required: ["nls"],
  properties: {
    nls: {type: "string", enum: ["auto", "big5", "gbk", "korean", "sjis", "utf8", "western"]},
    overlayRoot: {type: "string", format: "safe-path", maxLength: 240},
    overlayFontPath: {type: "string", format: "safe-path", maxLength: 240},
  },
}, true);

export const avg32Adapter = siglusFamilyAdapter("avg32-web", "AVG32_WEB", "avg32-save-files-v1");
export const avg32Target = siglusFamilyTarget("avg32", "AVG32", avg32Adapter.id, {
  type: "object", additionalProperties: false, required: ["nls"],
  properties: {nls: {type: "string", enum: ["auto", "big5", "gbk", "sjis", "utf8"]}},
});
