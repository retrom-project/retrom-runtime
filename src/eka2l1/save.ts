import {createSaveFileValidator, isSafeRelativeSavePath, nativeFileSaveCodec, type SaveFile} from "../provider/native-file-save.js";

export const saveFormat = "eka2l1-game-save-v1";
export const maximumSaveBytes = 32 * 1024 * 1024;
export const maximumSaveFiles = 512;
export type {SaveFile};

export function isSavePath(path: string): boolean {
  if (!isSafeRelativeSavePath(path)) {return false;}
  const segments = path.split("/");
  return segments.length >= 2 && (segments[0] === "c" || segments[0] === "e");
}

export const {encodeSave, decodeSave} = nativeFileSaveCodec({
  maximumBytes: maximumSaveBytes,
  maximumFiles: maximumSaveFiles,
  errorCode: "EKA2L1_SAVE_INVALID",
  validateFiles: createSaveFileValidator({
    maximumBytes: maximumSaveBytes,
    maximumFiles: maximumSaveFiles,
    errorCode: "EKA2L1_SAVE_INVALID",
    isSavePath,
  }),
});
