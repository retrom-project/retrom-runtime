import {discRangeFetchPolicy, rangePolicy} from "../../provider/content-policies.js";
import {contentLimits as limits} from "../../content-io/limits.js";
import {defineAdapter, defineTarget} from "../../provider/declarations.js";

export const dolphinAdapter = defineAdapter({
  id: "dolphin-web", kind: "DOLPHIN_WEB", abi: "dolphin-host-v1",
  capabilities: {checkpoint: true, pause: true, screenshot: true, standardGamepad: true, frameCounter: true, volume: true},
  checkpoint: {semantics: "INSTANT", writeFormat: "dolphin-state-v1", readFormats: ["dolphin-state-v1"]},
});

const dolphinCoreAssetPaths = [
  "assets/dolphin/dolphin-core-upstream.js",
  "assets/dolphin/dolphin-core-upstream.wasm",
  "assets/dolphin/dolphin-worker.mjs",
  "assets/dolphin/dolphin-audio-worklet.mjs",
  "assets/dolphin/dolphin-retrom.mjs",
] as const;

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
  coreAssetPaths: [...dolphinCoreAssetPaths],
  assetPaths: [...dolphinCoreAssetPaths],
});

export const dolphinWiiTarget = defineTarget({
  hostKeyboardShortcuts: ["MENU"],
  id: "dolphin-wii", displayName: "Dolphin (Nintendo Wii)", adapterId: dolphinAdapter.id,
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
      wiiController: {
        type: "string",
        enum: ["classic", "wiimote", "wiimote-motionplus", "wiimote-motionplus-nunchuk", "wiimote-nunchuk", "wiimote-nunchuk-motion", "wiimote-sideways"],
      },
    },
    required: [],
  },
  implementation: {}, inputFilter: true, nativeSettings: false,
  videoModes: ["original", "pixel", "smooth"],
  coreAssetPaths: [...dolphinCoreAssetPaths],
  assetPaths: [...dolphinCoreAssetPaths],
});
