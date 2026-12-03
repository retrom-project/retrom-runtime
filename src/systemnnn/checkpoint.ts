import {fileSaveCodec, type FileSaveSnapshot} from "../provider/file-save-codec.js";

export const systemnnnSaveFormat = "systemnnn-save-files-v1";
export const systemnnnSaveMaximum = 128 * 1024 * 1024;
export type SystemNnnSnapshot = FileSaveSnapshot & {format: "systemnnn-save-files"};

const codec = fileSaveCodec({
  format: "systemnnn-save-files",
  maximum: systemnnnSaveMaximum,
  decodedMaximum: 64 * 1024 * 1024,
  deletions: false,
  invalid: "SYSTEMNNN_CHECKPOINT_INVALID",
  noSave: "SYSTEMNNN_NO_SAVE",
  progress: (path, size) => /(?:^|\/)(?:t?data\d+|quick)\.sav$/u.test(path) && size > 32,
});

export const encodeSystemNnnSave = codec.encode;
export const decodeSystemNnnSave = (bytes: Uint8Array, identity: string) =>
  codec.decode(bytes, identity) as SystemNnnSnapshot;
