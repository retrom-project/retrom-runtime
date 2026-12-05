import {loveSaveFormat, loveSaveMaximum} from "../../love/checkpoint.js";
import {loveEngineVersions} from "../../love/engine-detect.js";
import {defineGameSaveArchiveCore} from "./game-save-declaration.js";

const loveFiles = ["love-bridge.mjs", "love.js", "love.wasm"] as const;

export const {adapter: loveAdapter, target: loveTarget} = defineGameSaveArchiveCore({
  id: "love2d",
  displayName: "LÖVE",
  adapterId: "love-web",
  adapterKind: "LOVE_WEB",
  abi: "love-host-v1",
  saveFormat: loveSaveFormat,
  checkpointMaxBytes: loveSaveMaximum,
  assetPrefix: "love",
  files: loveFiles,
  extraAssetPaths: loveFiles.map(file => `assets/love12/${file}`),
  targetOptionsSchema: {
    type: "object",
    additionalProperties: false,
    required: [],
    properties: {
      engineVersion: {type: "string", enum: loveEngineVersions},
    },
  },
});
