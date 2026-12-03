import {createAliceSoftSaveCodec} from "../alicesoft/archive-core.js";
import type {FileSaveSnapshot} from "../provider/file-save-codec.js";

export const system3SaveFormat = "system3-save-files-v1";
export const system3SaveMaximum = 128 * 1024 * 1024;
export type System3Snapshot = FileSaveSnapshot & {format: "system3-save-files"};

const nonProgressPattern = /(?:^|\/)(?:msgskip\.dat|config\.(?:dat|sav))$/u;
const saveExtensionPattern = /\.(?:dat|sav|asd)$/u;

const codec = createAliceSoftSaveCodec({
  format: "system3-save-files",
  maximum: system3SaveMaximum,
  invalid: "SYSTEM3_CHECKPOINT_INVALID",
  noSave: "SYSTEM3_NO_SAVE",
  progress: (path, size) => size > 0 && !nonProgressPattern.test(path) && saveExtensionPattern.test(path),
});

export const encodeSystem3Save = codec.encode;
export const decodeSystem3Save = codec.decode;
