import {createAliceSoftSaveCodec} from "../alicesoft/archive-core.js";
import type {FileSaveSnapshot} from "../provider/file-save-codec.js";

export const xsystem35SaveFormat = "xsystem35-save-files-v1";
export const xsystem35SaveMaximum = 128 * 1024 * 1024;
export type Xsystem35Snapshot = FileSaveSnapshot & {format: "xsystem35-save-files"};

const nonProgressPattern = /(?:^|\/)(?:.*\.msgskip|msgskip(?:flag)?\.(?:asd|sav|dat)|config\.(?:asd|sav|dat))$/u;
const saveExtensionPattern = /\.(?:asd|sav|dat)$/u;

const codec = createAliceSoftSaveCodec({
  format: "xsystem35-save-files",
  maximum: xsystem35SaveMaximum,
  invalid: "XSYSTEM35_CHECKPOINT_INVALID",
  noSave: "XSYSTEM35_NO_SAVE",
  progress: (path, size) => size > 0 && !nonProgressPattern.test(path) && saveExtensionPattern.test(path),
});

export const encodeXsystem35Save = codec.encode;
export const decodeXsystem35Save = codec.decode;
