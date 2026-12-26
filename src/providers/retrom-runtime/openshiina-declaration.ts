import {openshiinaBrowserAssets, openshiinaTextEncodings} from "../../openshiina/adapter.js";
import {openshiinaSaveFormat} from "../../openshiina/checkpoint.js";
import {defineGameSaveArchiveCore} from "./game-save-declaration.js";

export const {adapter: openshiinaAdapter, target: shiinaTarget} = defineGameSaveArchiveCore({
  id: "shiina",
  displayName: "ShiinaRio (OpenShiina)",
  adapterId: "openshiina-web",
  adapterKind: "SHIINA_WEB",
  abi: "openshiina-host-v1",
  saveFormat: openshiinaSaveFormat,
  assetPrefix: "openshiina",
  files: openshiinaBrowserAssets,
  textEncodings: openshiinaTextEncodings,
  resourceOverlay: true,
  translation: true,
  videoModes: ["original", "smooth"],
});
