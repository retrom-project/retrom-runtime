import {nexasBrowserAssets, nexasTextEncodings} from "../../nexas/adapter.js";
import {nexasSaveFormat, nexasSaveMaximum} from "../../nexas/checkpoint.js";
import {sharedVnCjkFontAssetPath} from "../../provider/lazy-core-asset.js";
import {defineGameSaveArchiveCore} from "./game-save-declaration.js";

export const {adapter: opennexasAdapter, target: nexasTarget} = defineGameSaveArchiveCore({
  id: "nexas",
  displayName: "NeXAS (OpenNeXAS)",
  adapterId: "opennexas-web",
  adapterKind: "NEXAS_WEB",
  abi: "nexas-host-v1",
  saveFormat: nexasSaveFormat,
  checkpointMaxBytes: nexasSaveMaximum,
  assetPrefix: "opennexas",
  files: nexasBrowserAssets,
  sharedAssetPaths: [sharedVnCjkFontAssetPath],
  textEncodings: nexasTextEncodings,
  resourceOverlay: true,
  translation: true,
  videoModes: ["original", "smooth"],
});
