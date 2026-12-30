import {defineAdapter, defineTarget, type TargetOptionsSchema, type VideoMode} from "../../provider/declarations.js";
import {archiveFetchPolicy, rangePolicy} from "../../provider/content-policies.js";
import {contentLimits} from "../../content-io/limits.js";
import {optionalTranslationContentIO, optionalTranslationInput} from "../../provider/translation-hook.js";

type GameSaveArchiveCoreSpec = Readonly<{
  id: string;
  displayName: string;
  adapterId: string;
  adapterKind: string;
  abi: string;
  saveFormat: string;
  checkpointMaxBytes?: number;
  assetPrefix: string;
  files: readonly string[];
  extraAssetPaths?: readonly string[];
  sharedAssetPaths?: readonly string[];
  textEncodings?: readonly string[];
  resourceOverlay?: boolean;
  textCodepage?: boolean;
  translation?: boolean;
  targetOptionsSchema?: TargetOptionsSchema;
  videoModes?: readonly VideoMode[];
}>;

const emptyOptionsSchema: TargetOptionsSchema = {
  type: "object",
  additionalProperties: false,
  required: [],
  properties: {},
};

/** Shared declaration factory for threaded archive-backed GAME_SAVE cores. */
export function defineGameSaveArchiveCore<const Spec extends GameSaveArchiveCoreSpec>(spec: Spec) {
  const coreAssetPaths = [
    ...spec.files.map(file => `assets/${spec.assetPrefix}/${file}`),
    ...(spec.extraAssetPaths ?? []),
  ];
  const assetPaths = [
    ...coreAssetPaths,
    ...(spec.sharedAssetPaths ?? []),
  ];
  const adapter = defineAdapter({
    id: spec.adapterId,
    kind: spec.adapterKind,
    abi: spec.abi,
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
      writeFormat: spec.saveFormat,
      readFormats: [spec.saveFormat],
    },
  });
  const overlayProperties: TargetOptionsSchema["properties"] = spec.resourceOverlay
    ? {
      overlayRoot: {type: "string", format: "safe-path", maxLength: 240},
      overlayFontPath: {type: "string", format: "safe-path", maxLength: 240},
      ...(spec.textCodepage ? {textCodepagePath: {type: "string", format: "safe-path", maxLength: 240}} : {}),
    }
    : {};
  const targetOptionsSchema: TargetOptionsSchema = spec.targetOptionsSchema ?? (spec.textEncodings
    ? {
      type: "object",
      additionalProperties: false,
      required: ["textEncoding"],
      properties: {
        textEncoding: {type: "string", enum: spec.textEncodings},
        ...overlayProperties,
      },
    }
    : spec.resourceOverlay
      ? {type: "object", additionalProperties: false, required: [], properties: overlayProperties}
      : emptyOptionsSchema);
  const target = defineTarget({
    id: spec.id,
    displayName: spec.displayName,
    adapterId: adapter.id,
    assetPaths,
    coreAssetPaths,
    checkpointMaxBytes: spec.checkpointMaxBytes ?? 128 * 1024 * 1024,
    frameMode: "SAME_ORIGIN_BLANK",
    implementation: {},
    inputFilter: true,
    hostKeyboardShortcuts: ["MENU"],
    nativeSettings: false,
    requiresThreads: true,
    inputs: [
      {cardinality: "ONE", kind: "FILE_TREE", optional: false, role: "game"},
      ...(spec.translation ? [optionalTranslationInput] : []),
    ],
    contentIO: {
      game: rangePolicy("SYNC_WORKER", contentLimits.indexedFile),
      ...(spec.translation ? optionalTranslationContentIO() : {}),
    },
    fetchPolicy: archiveFetchPolicy,
    targetOptionsSchema,
    videoModes: spec.videoModes ?? ["original", "pixel", "smooth"],
  });
  return {adapter, target};
}

export const defineTextEncodedArchiveCore = defineGameSaveArchiveCore;
