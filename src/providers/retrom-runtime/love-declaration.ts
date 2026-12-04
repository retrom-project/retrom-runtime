import {loveSaveFormat, loveSaveMaximum} from "../../love/checkpoint.js";
import {defineGameSaveArchiveCore} from "./game-save-declaration.js";

export const {adapter: loveAdapter, target: loveTarget} = defineGameSaveArchiveCore({
  id: "love2d",
  displayName: "LÖVE",
  adapterId: "love-web",
  adapterKind: "LOVE_WEB",
  abi: "love-host-v1",
  saveFormat: loveSaveFormat,
  checkpointMaxBytes: loveSaveMaximum,
  assetPrefix: "love",
  files: ["love-bridge.mjs", "love.js", "love.wasm"],
});
