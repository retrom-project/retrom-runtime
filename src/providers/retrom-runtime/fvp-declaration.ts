import {fvpTextEncodings} from "../../fvp/adapter.js";
import {sharedVnCjkFontAssetPath} from "../../provider/lazy-core-asset.js";
import {defineTextEncodedArchiveCore} from "./game-save-declaration.js";

export const {adapter: rfvpAdapter, target: fvpTarget} = defineTextEncodedArchiveCore({
  id: "fvp",
  displayName: "FAVORITE FVP",
  adapterId: "rfvp-web",
  adapterKind: "RFVP_WEB",
  abi: "rfvp-host-v1",
  saveFormat: "rfvp-save-files-v1",
  assetPrefix: "rfvp",
  files: ["rfvp.mjs", "rfvp-worker.mjs", "rfvp_bg.wasm", "audio-worklet.mjs", "font.ttf"],
  sharedAssetPaths: [sharedVnCjkFontAssetPath],
  textEncodings: fvpTextEncodings,
  translation: true,
  videoModes: ["original", "smooth"],
});
