import {fileSaveCodec, type FileSaveSnapshot} from "../provider/file-save-codec.js";

export const fvpSaveFormat = "rfvp-save-files-v1";
export const fvpSaveMaximum = 128 * 1024 * 1024;
export type FvpSnapshot = FileSaveSnapshot & {format: "rfvp-save-files"};

const codec = fileSaveCodec({
  format: "rfvp-save-files",
  maximum: fvpSaveMaximum,
  decodedMaximum: 64 * 1024 * 1024,
  deletions: false,
  invalid: "RFVP_CHECKPOINT_INVALID",
  noSave: "RFVP_NO_SAVE",
  progress: (path, size) => /(?:^|\/)(?:rfvp_s|s)\d+\.bin$/u.test(path) && size > 0,
});

export const encodeFvpSave = codec.encode;
export const decodeFvpSave = (bytes: Uint8Array, identity: string) =>
  codec.decode(bytes, identity) as FvpSnapshot;
