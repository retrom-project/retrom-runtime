import {createSaveFileValidator, isSafeRelativeSavePath, nativeFileSaveCodec, type SaveFile} from "../provider/native-file-save.js";

export const saveFormat = "vmrp-game-save-v1";
export const maximumSaveBytes = 8 * 1024 * 1024;
export const maximumSaveFiles = 256;
export type {SaveFile};

export function isSavePath(path: string): boolean {
  return isSafeRelativeSavePath(path);
}

export const {encodeSave, decodeSave} = nativeFileSaveCodec({
  maximumBytes: maximumSaveBytes,
  maximumFiles: maximumSaveFiles,
  errorCode: "VMRP_SAVE_INVALID",
  validateFiles: createSaveFileValidator({
    maximumBytes: maximumSaveBytes,
    maximumFiles: maximumSaveFiles,
    errorCode: "VMRP_SAVE_INVALID",
    isSavePath,
  }),
});
