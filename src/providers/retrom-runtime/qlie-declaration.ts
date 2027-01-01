import {qlieBrowserAssets, qlieTextEncodings} from "../../qlie/adapter.js";
import {qlieSaveFormat, qlieSaveMaximum} from "../../qlie/checkpoint.js";
import {defineGameSaveArchiveCore} from "./game-save-declaration.js";

const safePathOption = {type: "string", format: "safe-path", maxLength: 240} as const;

export const {adapter: qlieAdapter, target: qlieTarget} = defineGameSaveArchiveCore({
  id: "qlie",
  displayName: "QLIE (CrySirror)",
  adapterId: "qlie-web",
  adapterKind: "QLIE_WEB",
  abi: "qlie-host-v1",
  saveFormat: qlieSaveFormat,
  checkpointMaxBytes: qlieSaveMaximum,
  assetPrefix: "crysirror",
  files: qlieBrowserAssets,
  translation: true,
  videoModes: ["original", "smooth"],
  targetOptionsSchema: {
    type: "object",
    additionalProperties: false,
    required: ["textEncoding"],
    properties: {
      textEncoding: {type: "string", enum: qlieTextEncodings},
      gbkWrappers: {type: "boolean"},
      relaxedRuby: {type: "boolean"},
      overlayRoot: safePathOption,
      overlayFontPath: safePathOption,
    },
  },
});
