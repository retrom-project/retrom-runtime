import {nativeFileSaveCodec, type SaveFile} from "../provider/native-file-save.js";

export const saveFormat = "eka2l1-game-save-v1";
export const maximumSaveBytes = 32 * 1024 * 1024;
export const maximumSaveFiles = 512;
export type {SaveFile};

function hasControlChar(segment: string): boolean {
  for (let i = 0; i < segment.length; i++) {
    if (segment.charCodeAt(i) < 0x20) {return true;}
  }
  return false;
}

export function isSavePath(path: string): boolean {
  if (!path || path.length > 240 || path.startsWith("/") || path.endsWith("/") || path.includes("\\") || path.includes("\0")) {
    return false;
  }
  const segments = path.split("/");
  if (segments.length < 2 || (segments[0] !== "c" && segments[0] !== "e")) {
    return false;
  }
  return segments.every(segment => segment.length > 0 && segment !== "." && segment !== ".." && !hasControlChar(segment));
}

function validateFiles(files: readonly SaveFile[]): void {
  if (files.length === 0 || files.length > maximumSaveFiles) {throw invalid();}
  const names = new Set<string>();
  let totalBytes = 0;
  for (const [name, data] of files) {
    if (!isSavePath(name) || names.has(name) || !(data instanceof Uint8Array)) {throw invalid();}
    totalBytes += data.byteLength;
    if (totalBytes > maximumSaveBytes) {throw invalid();}
    names.add(name);
  }
}

function invalid(): Error {
  return new Error("EKA2L1_SAVE_INVALID");
}

export const {encodeSave, decodeSave} = nativeFileSaveCodec({
  maximumBytes: maximumSaveBytes,
  maximumFiles: maximumSaveFiles,
  errorCode: "EKA2L1_SAVE_INVALID",
  validateFiles,
});
