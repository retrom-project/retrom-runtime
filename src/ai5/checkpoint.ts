import {fileSaveCodec, type FileSaveSnapshot} from "../provider/file-save-codec.js";

export const ai5SaveFormat = "ai5-save-files-v1";
export const ai5SaveMaximum = 128 * 1024 * 1024;
export type Ai5Snapshot = FileSaveSnapshot & {format: "ai5-save-files"};

const progressSavePattern = /(?:^|\/)(?:flag\d+(?:\.[a-z0-9]+)?|[^/]+\.(?:sav|dat|flg))$/u;

const codec = fileSaveCodec({
  format: "ai5-save-files",
  maximum: ai5SaveMaximum,
  decodedMaximum: 64 * 1024 * 1024,
  deletions: false,
  invalid: "AI5_CHECKPOINT_INVALID",
  noSave: "AI5_NO_SAVE",
  progress: (path, size) => size >= 64 && progressSavePattern.test(path),
});

export const encodeAi5Save = codec.encode;
export const decodeAi5Save = (bytes: Uint8Array, identity: string) =>
  codec.decode(bytes, identity) as Ai5Snapshot;
