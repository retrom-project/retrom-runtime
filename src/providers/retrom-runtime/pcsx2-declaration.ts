import {discRangeFetchPolicy, eagerPolicy, rangePolicy} from "../../provider/content-policies.js";
import {contentLimits as limits} from "../../content-io/limits.js";
import {defineAdapter, defineTarget} from "../../provider/declarations.js";

export const pcsx2Adapter = defineAdapter({
  id: "pcsx2-web", kind: "PCSX2_WEB", abi: "pcsx2-host-v1",
  capabilities: {checkpoint: true, pause: true, screenshot: true, standardGamepad: true, frameCounter: true, volume: true},
  checkpoint: {semantics: "INSTANT", writeFormat: "pcsx2-state-v1", readFormats: ["pcsx2-state-v1"]},
});

export const pcsx2Target = defineTarget({
  hostKeyboardShortcuts: ["MENU"],
  id: "pcsx2-ps2", displayName: "PCSX2 (PlayStation 2)", adapterId: pcsx2Adapter.id,
  checkpointMaxBytes: 268435456, frameMode: "SAME_ORIGIN_BLANK", requiresThreads: true,
  contentIO: {
    game: rangePolicy("POLLING", limits.indexedFile),
    external: eagerPolicy(limits.firmwareFile),
  },
  fetchPolicy: discRangeFetchPolicy,
  inputs: [
    {role: "game", kind: "SEEKABLE_BLOB", cardinality: "ONE", optional: false},
    {role: "external", kind: "EXTERNAL_FILE_SET", cardinality: "ONE", optional: false},
  ],
  targetOptionsSchema: {
    type: "object", additionalProperties: false,
    properties: {
      renderer: {type: "string", enum: ["auto", "software", "webgpu"]},
      upscale: {type: "integer", minimum: 1, maximum: 2},
      eeCycleRate: {type: "integer", minimum: -3, maximum: 0},
      biosRegion: {type: "string", enum: ["auto", "cn", "us"]},
    },
    required: [],
  },
  implementation: {}, inputFilter: true, nativeSettings: false,
  videoModes: ["original", "pixel", "smooth"],
  coreAssetPaths: ["assets/pcsx2/pcsx2-wasm.js", "assets/pcsx2/pcsx2-wasm.wasm", "assets/pcsx2/pcsx2-wasm.data", "assets/pcsx2/pcsx2-retrom.mjs"],
  assetPaths: ["pcsx2-wasm.js", "pcsx2-wasm.wasm", "pcsx2-wasm.data", "pcsx2-retrom.mjs"]
    .map(file => `assets/pcsx2/${file}`),
});
