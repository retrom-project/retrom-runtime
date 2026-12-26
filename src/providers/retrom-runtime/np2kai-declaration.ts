import {discRangeFetchPolicy, rangePolicy} from "../../provider/content-policies.js";
import {filterVideoModes} from "../../provider/canvas-video-filter.js";
import {contentLimits as limits} from "../../content-io/limits.js";
import {defineAdapter, defineTarget} from "../../provider/declarations.js";
export const np2kaiAdapter = defineAdapter({id: "np2kai-web", kind: "NP2KAI_WEB", abi: "np2kai-host-v1",
  capabilities: {checkpoint: true, pause: true, screenshot: true, standardGamepad: true, frameCounter: true, volume: true},
  checkpoint: {semantics: "INSTANT", writeFormat: "np2kai-state-v1", readFormats: ["np2kai-state-v1"]},
});
export const np2kaiTarget = defineTarget({
  hostKeyboardShortcuts: ["PAUSE", "MENU"],
  id: "np2kai-pc98", displayName: "PC-98 (Neko Project II Kai)", adapterId: np2kaiAdapter.id,
  checkpointMaxBytes: 402653184, frameMode: "SAME_ORIGIN_BLANK", requiresThreads: false,
  contentIO: {game: rangePolicy("ASYNC", limits.np2kaiDisk, {writes: "SESSION_OVERLAY"})},
  fetchPolicy: discRangeFetchPolicy,
  inputs: [{role: "game", kind: "SEEKABLE_BLOB", cardinality: "ONE", optional: false}],
  targetOptionsSchema: {type: "object", additionalProperties: false, properties: {}, required: []},
  implementation: {}, inputFilter: true, nativeSettings: false,
  videoModes: filterVideoModes,
  coreAssetPaths: ["assets/np2kai/np2kai.mjs", "assets/np2kai/np2kai.wasm"],
  assetPaths: ["font.bmp", "np2kai-register.mjs", "np2kai.mjs", "np2kai.wasm"].map(file => `assets/np2kai/${file}`),
});
