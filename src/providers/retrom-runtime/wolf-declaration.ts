import {filterVideoModes} from "../../provider/canvas-video-filter.js";
import {sharedVnCjkFontAssetPath} from "../../provider/lazy-core-asset.js";
import {wolfBrowserAssets, wolfTextEncodings} from "../../wolf/adapter.js";
import {wolfSaveFormat} from "../../wolf/checkpoint.js";
import {defineGameSaveArchiveCore} from "./game-save-declaration.js";

export const {adapter: wolfAdapter, target: wolfTarget} = defineGameSaveArchiveCore({
  id: "wolf",
  displayName: "WOLF RPG Editor",
  adapterId: "wolf-web",
  adapterKind: "WOLF_WEB",
  abi: "wolf-host-v1",
  saveFormat: wolfSaveFormat,
  assetPrefix: "wolf_web",
  files: wolfBrowserAssets,
  sharedAssetPaths: [sharedVnCjkFontAssetPath],
  textEncodings: wolfTextEncodings,
  resourceOverlay: true,
  videoModes: filterVideoModes,
  translation: true,
});
