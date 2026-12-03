import {fileSaveCodec, type FileSaveSnapshot} from "../provider/file-save-codec.js";
export const realliveSaveFormat = "reallive-save-files-v1";
export const realliveSaveMaximum = 128 * 1024 * 1024;
export type RealLiveSnapshot = FileSaveSnapshot & {format: "reallive-save-files"};
const codec = fileSaveCodec({format: "reallive-save-files", maximum: realliveSaveMaximum, decodedMaximum: realliveSaveMaximum,
  invalid: "REALLIVE_CHECKPOINT_INVALID", noSave: "REALLIVE_NO_SAVE",
  progress: (path, size) => /^savedata_rs\/save\d+\.sav$/u.test(path) && size > 0});
export const encodeRealLiveSave = codec.encode;
export const decodeRealLiveSave = (bytes: Uint8Array, identity: string) => codec.decode(bytes, identity) as RealLiveSnapshot;
