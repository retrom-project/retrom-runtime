import {fileSaveCodec, type FileSaveSnapshot} from "../provider/file-save-codec.js";
export const yurisSaveFormat = "yuris-save-files-v1";
export const yurisSaveMaximum = 128 * 1024 * 1024;
export type YurisSnapshot = FileSaveSnapshot & {format: "yuris-save-files"};
const codec = fileSaveCodec({format: "yuris-save-files", maximum: yurisSaveMaximum, decodedMaximum: 64 * 1024 * 1024, deletions: false,
  invalid: "YURIS_CHECKPOINT_INVALID", noSave: "YURIS_NO_SAVE",
  progress: (path, size) => /(?:^|\/)(?:save|qsave|asave|schs)\d+\.sd$/u.test(path) && size > 64});
export const encodeYurisSave = codec.encode;
export const decodeYurisSave = (bytes: Uint8Array, identity: string) => codec.decode(bytes, identity) as YurisSnapshot;
