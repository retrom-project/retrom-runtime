import {discRangeFetchPolicy, rangePolicy} from "../../provider/content-policies.js";
import {contentLimits as limits} from "../../content-io/limits.js";
import {defineAdapter, defineTarget} from "../../provider/declarations.js";

export const dolphinAdapter = defineAdapter({
  id: "dolphin-web", kind: "DOLPHIN_WEB", abi: "dolphin-host-v1",
  capabilities: {checkpoint: true, pause: true, screenshot: true, standardGamepad: true, frameCounter: true, volume: true},
  checkpoint: {semantics: "INSTANT", writeFormat: "dolphin-state-v1", readFormats: ["dolphin-state-v1"]},
});

export const dolphinTarget = defineTarget({
  hostKeyboardShortcuts: ["MENU"],
  id: "dolphin-gamecube", displayName: "Dolphin (Nintendo GameCube)", adapterId: dolphinAdapter.id,
  checkpointMaxBytes: 268435456, frameMode: "SAME_ORIGIN_BLANK", requiresThreads: true,
  contentIO: {
    game: rangePolicy("POLLING", limits.indexedFile),
  },
  fetchPolicy: discRangeFetchPolicy,
  inputs: [
    {role: "game", kind: "SEEKABLE_BLOB", cardinality: "ONE", optional: false},
  ],
  targetOptionsSchema: {
    type: "object", additionalProperties: false,
    properties: {
      renderer: {type: "string", enum: ["auto", "software", "webgpu"]},
    },
    required: [],
  },
  implementation: {}, inputFilter: true, nativeSettings: false,
  videoModes: ["original", "pixel", "smooth"],
  coreAssetPaths: [
    "assets/dolphin/dolphin-core-upstream.js",
    "assets/dolphin/dolphin-core-upstream.wasm",
    "assets/dolphin/dolphin-worker.mjs",
    "assets/dolphin/dolphin-audio-worklet.mjs",
    "assets/dolphin/dolphin-retrom.mjs",
  ],
  assetPaths: [
    "dolphin-core-upstream.js",
    "dolphin-core-upstream.wasm",
    "dolphin-worker.mjs",
    "dolphin-audio-worklet.mjs",
    "dolphin-retrom.mjs",
  ].map(file => `assets/dolphin/${file}`),
});
