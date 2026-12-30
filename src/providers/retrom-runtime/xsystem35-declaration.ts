import {sharedVnCjkFontAssetPath} from "../../provider/lazy-core-asset.js";
import {xsystem35TextEncodings} from "../../xsystem35/adapter.js";
import {defineTextEncodedArchiveCore} from "./game-save-declaration.js";

export const {adapter: xsystem35Adapter, target: xsystem35Target} = defineTextEncodedArchiveCore({
  id: "xsystem35",
  displayName: "AliceSoft System 3.x",
  adapterId: "xsystem35-web",
  adapterKind: "XSYSTEM35_WEB",
  abi: "xsystem35-host-v1",
  saveFormat: "xsystem35-save-files-v1",
  assetPrefix: "xsystem35",
  files: ["xsystem35-bridge.mjs", "xsystem35.js", "xsystem35.wasm", "font.ttf", "soundfont.sf2"],
  sharedAssetPaths: [sharedVnCjkFontAssetPath],
  textEncodings: xsystem35TextEncodings,
  translation: true,
  videoModes: ["original", "smooth"],
});
