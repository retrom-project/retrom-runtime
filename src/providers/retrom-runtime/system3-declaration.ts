import {sharedVnCjkFontAssetPath} from "../../provider/lazy-core-asset.js";
import {defineGameSaveArchiveCore} from "./game-save-declaration.js";

export const {adapter: system3Adapter, target: system3Target} = defineGameSaveArchiveCore({
  id: "system3",
  displayName: "AliceSoft System 1-3",
  adapterId: "system3-web",
  adapterKind: "SYSTEM3_WEB",
  abi: "system3-host-v1",
  saveFormat: "system3-save-files-v1",
  assetPrefix: "system3",
  files: ["system3-bridge.mjs", "system3.js", "system3.wasm", "font.ttf"],
  sharedAssetPaths: [sharedVnCjkFontAssetPath],
  translation: true,
  videoModes: ["original", "smooth"],
});
