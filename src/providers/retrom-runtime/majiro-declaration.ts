import {majiroBrowserAssets, majiroTextEncodings} from "../../majiro/adapter.js";
import {majiroSaveFormat, majiroSaveMaximum} from "../../majiro/checkpoint.js";
import {defineGameSaveArchiveCore} from "./game-save-declaration.js";

export const {adapter: majiroAdapter, target: majiroTarget} = defineGameSaveArchiveCore({
  id: "majiro",
  displayName: "Majiro (Tyranor-Next-Majiro)",
  adapterId: "majiro-web",
  adapterKind: "MAJIRO_WEB",
  abi: "majiro-host-v1",
  saveFormat: majiroSaveFormat,
  checkpointMaxBytes: majiroSaveMaximum,
  assetPrefix: "majiro",
  files: majiroBrowserAssets,
  textEncodings: majiroTextEncodings,
  resourceOverlay: true,
  translation: true,
  videoModes: ["original", "smooth"],
});
