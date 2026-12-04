import {canonicalPath} from "../content-io/source.js";
import {nativeFileSaveCodec, type SaveFile} from "../provider/native-file-save.js";

export const loveSaveFormat = "love-game-save-v1";
export const loveSaveMaximum = 64 * 1024 * 1024;
export const loveSaveRawMaximum = 44 * 1024 * 1024;
export const loveSaveMaxFiles = 4096;

export type LoveSaveFile = SaveFile;

export function isLoveSavePath(path: unknown): path is string {
  return canonicalPath(path) && !path.includes(":");
}

const portable = nativeFileSaveCodec({
  maximumBytes: loveSaveMaximum,
  maximumFiles: loveSaveMaxFiles,
  errorCode: "LOVE_CHECKPOINT_INVALID",
  validateFiles: validateLoveSaveFiles,
});

export function encodeLoveSave(files: readonly LoveSaveFile[], identity: string): Uint8Array {
  return portable.encodeSave(identity, files);
}

export function decodeLoveSave(bytes: Uint8Array, identity: string): LoveSaveFile[] {
  return portable.decodeSave(bytes, identity);
}

function validateLoveSaveFiles(files: readonly SaveFile[]): void {
  if (!Array.isArray(files)) {throw invalid();}
  if (files.length === 0) {throw new Error("LOVE_NO_SAVE");}
  if (files.length > loveSaveMaxFiles) {throw invalid();}
  const seen = new Set<string>();
  let total = 0;
  let progress = false;
  for (const entry of files) {
    if (!Array.isArray(entry) || entry.length !== 2) {throw invalid();}
    const [path, bytes] = entry;
    if (!isLoveSavePath(path) || !isUint8Array(bytes) || seen.has(path)) {throw invalid();}
    total += bytes.byteLength;
    if (total > loveSaveRawMaximum) {throw invalid();}
    seen.add(path);
    if (bytes.byteLength > 0) {progress = true;}
  }
  if (!progress) {throw new Error("LOVE_NO_SAVE");}
}

function isUint8Array(value: unknown): value is Uint8Array {
  return ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === "[object Uint8Array]";
}

function invalid() {return new Error("LOVE_CHECKPOINT_INVALID");}
