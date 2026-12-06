import {canonicalPath} from "../content-io/source.js";
import {nativeFileSaveCodec, type SaveFile} from "../provider/native-file-save.js";
import {isCatSystem2SaveIdentity} from "./options.js";

export const catsystem2GameSaveFormat = "catsystem2-native-save-v1";
export const catsystem2GameSaveLimit = 128 * 1024 * 1024;
const maximumNativeBytes = 64 * 1024 * 1024;
const maximumFiles = 4096;
const metadataBytes = 28;

export type CatSystem2SaveFile = {path: string; bytes: Uint8Array; createdMs: number; accessedMs: number;
  modifiedMs: number; attributes: number};

const portable = nativeFileSaveCodec({
  maximumBytes: catsystem2GameSaveLimit, maximumFiles, errorCode: "RUNTIME_CATSYSTEM2_SAVE_INVALID", validateFiles,
  validateIdentity: isCatSystem2SaveIdentity,
});

export function encodeCatSystem2GameSave(identity: string, files: readonly CatSystem2SaveFile[]) {
  if (files.length === 0 || files.length > maximumFiles) {throw invalid();}
  let total = 0;
  const entries = files.map(file => {
    if (!validPath(file.path) || !metadataValid(file) || !ArrayBuffer.isView(file.bytes) ||
        Object.prototype.toString.call(file.bytes) !== "[object Uint8Array]" || !file.bytes.length) {throw invalid();}
    total += file.bytes.length;
    if (total > maximumNativeBytes) {throw invalid();}
    const bytes = new Uint8Array(metadataBytes + file.bytes.length);
    const header = new DataView(bytes.buffer);
    header.setBigInt64(0, BigInt(file.createdMs));
    header.setBigInt64(8, BigInt(file.accessedMs));
    header.setBigInt64(16, BigInt(file.modifiedMs));
    header.setUint32(24, file.attributes);
    bytes.set(file.bytes, metadataBytes);
    return [file.path, bytes] as const;
  });
  return portable.encodeSave(identity, entries);
}

export function decodeCatSystem2GameSave(bytes: Uint8Array, identity: string): CatSystem2SaveFile[] {
  return portable.decodeSave(bytes, identity).map(([path, data]) => {
    const header = new DataView(data.buffer, data.byteOffset, metadataBytes);
    const file = {path, bytes: data.subarray(metadataBytes), createdMs: Number(header.getBigInt64(0)),
      accessedMs: Number(header.getBigInt64(8)), modifiedMs: Number(header.getBigInt64(16)), attributes: header.getUint32(24)};
    if (!metadataValid(file)) {throw invalid();}
    return file;
  });
}

function validateFiles(files: readonly SaveFile[]) {
  const seen = new Set<string>();
  let progress = false, total = 0;
  for (const [path, bytes] of files) {
    if (!validPath(path) || seen.has(path) || bytes.length <= metadataBytes) {throw invalid();}
    total += bytes.length - metadataBytes;
    if (total > maximumNativeBytes) {throw invalid();}
    seen.add(path);
    progress ||= isProgressPath(path);
  }
  if (!progress) {throw invalid();}
}

export function isProgressPath(path: string) {
  return /(?:^|\/)save(?:[0-9]{4,10}|-[0-9]{3,10})\.dat$/u.test(path);
}

function validPath(path: string) {
  return canonicalPath(path) && path.toLowerCase() === path && !path.includes(":") &&
    (path === "setup.xml" || isProgressPath(path) || /(?:^|\/)savegen\.dat$/u.test(path));
}

function metadataValid(file: Pick<CatSystem2SaveFile, "createdMs" | "accessedMs" | "modifiedMs" | "attributes">) {
  return [file.createdMs, file.accessedMs, file.modifiedMs].every(Number.isSafeInteger) &&
    Number.isInteger(file.attributes) && file.attributes >= 0 && file.attributes <= 0xffffffff;
}

function invalid() {return new Error("RUNTIME_CATSYSTEM2_SAVE_INVALID");}
