import {ai5TextEncodings} from "../../ai5/adapter.js";
import {ai5SaveFormat} from "../../ai5/checkpoint.js";
import {sharedVnCjkFontAssetPath} from "../../provider/lazy-core-asset.js";
import {defineGameSaveArchiveCore} from "./game-save-declaration.js";

export const {adapter: ai5Adapter, target: ai5Target} = defineGameSaveArchiveCore({
  id: "ai5",
  displayName: "AI5WIN (AI5-SDL2)",
  adapterId: "ai5-web",
  adapterKind: "AI5_WEB",
  abi: "ai5-host-v1",
  saveFormat: ai5SaveFormat,
  assetPrefix: "ai5",
  files: ["ai5-bridge.mjs", "ai5.js", "ai5.wasm", "font.ttf"],
  sharedAssetPaths: [sharedVnCjkFontAssetPath],
  textEncodings: ai5TextEncodings,
  resourceOverlay: true,
  textCodepage: true,
  translation: true,
  videoModes: ["original", "smooth"],
});
