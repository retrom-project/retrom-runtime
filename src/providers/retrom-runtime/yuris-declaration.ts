import {sharedVnCjkFontAssetPath} from "../../provider/lazy-core-asset.js";
import {yurisTextEncodings} from "../../yuris/adapter.js";
import {defineTextEncodedArchiveCore} from "./game-save-declaration.js";

export const {adapter: yurisAdapter, target: yurisTarget} = defineTextEncodedArchiveCore({
  id: "yuris",
  displayName: "YU-RIS",
  adapterId: "yuris-web",
  adapterKind: "YURIS_WEB",
  abi: "yuris-host-v1",
  saveFormat: "yuris-save-files-v1",
  assetPrefix: "yuris",
  files: ["yuris.mjs", "yuris-worker.mjs", "yuris_bg.wasm", "audio-worklet.mjs", "font.ttf"],
  sharedAssetPaths: [sharedVnCjkFontAssetPath],
  textEncodings: yurisTextEncodings,
  resourceOverlay: true,
  translation: true,
  videoModes: ["original", "smooth"],
});
