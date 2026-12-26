import {defineAdapter, defineTarget} from "../../provider/declarations.js";
import {filterVideoModes} from "../../provider/canvas-video-filter.js";
import {runtimeGamePolicy} from "../../provider/content-policies.js";
import {vmrpCoreAssetFiles, vmrpMemoryProfiles} from "../../vmrp/core.js";
import {maximumSaveBytes, saveFormat} from "../../vmrp/save.js";

const assets = vmrpCoreAssetFiles.map(name => `assets/vmrp/${name}`);

export const vmrpAdapter = defineAdapter({
  id: "vmrp-web",
  kind: "VMRP_WEB",
  abi: "vmrp-host-v1",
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
    writeFormat: saveFormat,
    readFormats: [saveFormat],
  },
});

export const vmrpTarget = defineTarget({
  hostKeyboardShortcuts: ["PAUSE", "MENU"],
  id: "vmrp",
  displayName: "Mythroad (VMRP)",
  adapterId: "vmrp-web",
  coreAssetPaths: assets,
  assetPaths: assets,
  checkpointMaxBytes: maximumSaveBytes,
  frameMode: "SAME_ORIGIN_BLANK",
  inputFilter: true,
  contentIO: {game: runtimeGamePolicy("vmrp")},
  inputs: [{role: "game", kind: "ROM_BLOB", cardinality: "ONE", optional: false}],
  implementation: {},
  nativeSettings: false,
  requiresThreads: false,
  videoModes: filterVideoModes,
  targetOptionsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      memoryProfile: {type: "string", enum: [...vmrpMemoryProfiles]},
    },
    required: [],
  },
});
