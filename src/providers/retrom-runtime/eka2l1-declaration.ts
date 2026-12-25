import {defineAdapter, defineTarget} from "../../provider/declarations.js";
import {archiveFetchPolicy, eagerPolicy, rangePolicy, runtimeGamePolicy} from "../../provider/content-policies.js";
import {contentLimits as limits} from "../../content-io/limits.js";
import {eka2l1CoreAssetFiles} from "../../eka2l1/core.js";
import {eka2l1VideoModes} from "../../eka2l1/display.js";
import {maximumSaveBytes, saveFormat} from "../../eka2l1/save.js";
import {standardRenderResolutions} from "../../provider/render-resolution.js";

const assets = eka2l1CoreAssetFiles.map(name => `assets/eka2l1/${name}`);

export const eka2l1Adapter = defineAdapter({
  id: "eka2l1-web",
  kind: "EKA2L1_WEB",
  abi: "eka2l1-host-v1",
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

export const eka2l1Target = defineTarget({
  hostKeyboardShortcuts: ["PAUSE", "MENU"],
  id: "eka2l1",
  displayName: "Symbian S60 (EKA2L1)",
  adapterId: "eka2l1-web",
  coreAssetPaths: assets,
  assetPaths: assets,
  checkpointMaxBytes: maximumSaveBytes,
  frameMode: "SAME_ORIGIN_BLANK",
  inputFilter: true,
  contentIO: {
    game: runtimeGamePolicy("eka2l1"),
    external: eagerPolicy(limits.symbianFirmware, {result: "BLOB"}),
    rom: rangePolicy("WASMFS", limits.symbianFirmware),
    rofs: rangePolicy("WASMFS", limits.symbianFirmware),
  },
  fetchPolicy: archiveFetchPolicy,
  inputs: [
    {role: "game", kind: "ROM_BLOB", cardinality: "ONE", optional: false},
    {role: "external", kind: "EXTERNAL_FILE_SET", cardinality: "ONE", optional: true},
    {role: "rom", kind: "SEEKABLE_BLOB", cardinality: "ONE", optional: false},
    {role: "rofs", kind: "SEEKABLE_BLOB", cardinality: "ONE", optional: true},
  ],
  implementation: {},
  nativeSettings: false,
  requiresThreads: true,
  videoModes: eka2l1VideoModes,
  renderResolutions: standardRenderResolutions,
  targetOptionsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      deviceProfile: {type: "string", enum: ["s60v3", "s60v5"]},
      opencRuntime: {type: "boolean"},
      qtRuntime: {type: "boolean"},
      rotation: {type: "string", enum: ["0", "180", "270", "90"]},
    },
    required: [],
  },
});
