import {n2systemBrowserAssets, n2systemTextEncodings} from "../../n2system/adapter.js";
import {n2systemSaveFormat, n2systemSaveMaximum} from "../../n2system/checkpoint.js";
import {defineGameSaveArchiveCore} from "./game-save-declaration.js";

export const {adapter: n2systemAdapter, target: n2systemTarget} = defineGameSaveArchiveCore({
  id: "n2system",
  displayName: "N2System (CrySirror)",
  adapterId: "n2system-web",
  adapterKind: "N2SYSTEM_WEB",
  abi: "n2system-host-v1",
  saveFormat: n2systemSaveFormat,
  checkpointMaxBytes: n2systemSaveMaximum,
  assetPrefix: "crysirror",
  files: n2systemBrowserAssets,
  textEncodings: n2systemTextEncodings,
  resourceOverlay: true,
  translation: true,
  videoModes: ["original", "smooth"],
});
