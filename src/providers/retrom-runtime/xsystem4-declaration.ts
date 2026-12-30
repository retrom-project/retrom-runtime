import {sharedVnCjkFontAssetPath} from "../../provider/lazy-core-asset.js";
import {xsystem4TextEncodings} from "../../xsystem4/adapter.js";
import {defineTextEncodedArchiveCore} from "./game-save-declaration.js";

export const {adapter: xsystem4Adapter, target: xsystem4Target} = defineTextEncodedArchiveCore({
  id: "xsystem4",
  displayName: "AliceSoft System 4",
  adapterId: "xsystem4-web",
  adapterKind: "XSYSTEM4_WEB",
  abi: "xsystem4-host-v1",
  saveFormat: "xsystem4-save-files-v1",
  assetPrefix: "xsystem4",
  files: ["xsystem4-bridge.mjs", "xsystem4.js", "xsystem4.wasm", "font.ttf"],
  sharedAssetPaths: [sharedVnCjkFontAssetPath],
  textEncodings: xsystem4TextEncodings,
  translation: true,
  videoModes: ["original", "smooth"],
});
