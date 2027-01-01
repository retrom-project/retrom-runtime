import {fileSaveCodec, type FileSaveSnapshot} from "../provider/file-save-codec.js";

export const majiroSaveFormat = "majiro-save-files-v1";
export const majiroSaveMaximum = 128 * 1024 * 1024;
export type MajiroSaveSnapshot = FileSaveSnapshot & {format: "majiro-save-files"};

const majiroSlotBasenamePattern = /^majiro_(?:\d{3,4}|quick\d*|last|external)\.sav$/u;
const majiroSaveMagicPrefix = [
  0x4d, 0x61, 0x6a, 0x69, 0x72, 0x6f, 0x53, 0x61, 0x76, 0x56, 0x31, 0x2e, 0x31, 0x30,
] as const; // "MajiroSavV1.10"
const majiroSlotMinBytes = 32;
const majiroSlotMaxBytes = 64 * 1024 * 1024;

export function isMajiroSlotPath(path: string): boolean {
  const base = path.slice(path.lastIndexOf("/") + 1);
  return majiroSlotBasenamePattern.test(base);
}

export function isMajiroSaveHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < majiroSlotMinBytes) {return false;}
  for (let i = 0; i < majiroSaveMagicPrefix.length; i += 1) {
    if (bytes[i] !== majiroSaveMagicPrefix[i]) {return false;}
  }
  const minor = bytes[majiroSaveMagicPrefix.length]!;
  return minor >= 0x30 && minor <= 0x39;
}

function decodeBase64Prefix(data: string): Uint8Array | null {
  // 24 base64 chars decode to 18 bytes, covering the 15-byte "MajiroSavV1.10x" header.
  const slice = data.length > 24 ? data.slice(0, 24) : data;
  let binary: string;
  try {binary = atob(slice);}
  catch {return null;}
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {bytes[i] = binary.charCodeAt(i);}
  return bytes;
}

export function isMajiroProgressSave(path: string, sizeBytes: number, data?: string): boolean {
  if (!isMajiroSlotPath(path) || sizeBytes < majiroSlotMinBytes || sizeBytes > majiroSlotMaxBytes || !data) {
    return false;
  }
  const head = decodeBase64Prefix(data);
  if (!head || head.byteLength < majiroSaveMagicPrefix.length + 1) {return false;}
  for (let i = 0; i < majiroSaveMagicPrefix.length; i += 1) {
    if (head[i] !== majiroSaveMagicPrefix[i]) {return false;}
  }
  const minor = head[majiroSaveMagicPrefix.length]!;
  return minor >= 0x30 && minor <= 0x39;
}

const codec = fileSaveCodec({
  format: "majiro-save-files",
  maximum: majiroSaveMaximum,
  decodedMaximum: majiroSlotMaxBytes,
  deletions: false,
  invalid: "MAJIRO_CHECKPOINT_INVALID",
  noSave: "MAJIRO_NO_SAVE",
  progress: isMajiroProgressSave,
});

export const encodeMajiroSave = codec.encode;
export const decodeMajiroSave = (bytes: Uint8Array, identity: string) =>
  codec.decode(bytes, identity) as MajiroSaveSnapshot;
