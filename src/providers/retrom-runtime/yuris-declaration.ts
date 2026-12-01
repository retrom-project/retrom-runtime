import {defineAdapter, defineTarget} from "../../provider/declarations.js";
import {archiveFetchPolicy, rangePolicy} from "../../provider/content-policies.js";
import {contentLimits} from "../../content-io/limits.js";
import {yurisTextEncodings} from "../../yuris/adapter.js";

const files = ["yuris.mjs", "yuris-worker.mjs", "yuris_bg.wasm", "audio-worklet.mjs", "font.ttf"]
  .map(file => `assets/yuris/${file}`);

export const yurisAdapter = defineAdapter({
  id: "yuris-web",
  kind: "YURIS_WEB",
  abi: "yuris-host-v1",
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
    writeFormat: "yuris-save-files-v1",
    readFormats: ["yuris-save-files-v1"],
  },
});

export const yurisTarget = defineTarget({
  id: "yuris",
  displayName: "YU-RIS",
  adapterId: yurisAdapter.id,
  assetPaths: files,
  coreAssetPaths: files,
  checkpointMaxBytes: 128 * 1024 * 1024,
  frameMode: "SAME_ORIGIN_BLANK",
  implementation: {},
  inputFilter: true,
  hostKeyboardShortcuts: ["PAUSE", "MENU"],
  nativeSettings: false,
  requiresThreads: true,
  inputs: [{cardinality: "ONE", kind: "FILE_TREE", optional: false, role: "game"}],
  contentIO: {game: rangePolicy("SYNC_WORKER", contentLimits.indexedFile)},
  fetchPolicy: archiveFetchPolicy,
  targetOptionsSchema: {
    type: "object",
    additionalProperties: false,
    required: ["textEncoding"],
    properties: {textEncoding: {type: "string", enum: yurisTextEncodings}},
  },
  videoModes: ["original", "pixel", "smooth"],
});
