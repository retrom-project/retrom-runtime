import {openshiinaBrowserAssets, openshiinaTextEncodings} from "../../openshiina/adapter.js";
import {openshiinaSaveFormat} from "../../openshiina/checkpoint.js";
import {sharedVnCjkFontAssetPath} from "../../provider/lazy-core-asset.js";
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
  sharedAssetPaths: [sharedVnCjkFontAssetPath],
  textEncodings: openshiinaTextEncodings,
  resourceOverlay: true,
  translation: true,
  videoModes: ["original", "smooth"],
});
