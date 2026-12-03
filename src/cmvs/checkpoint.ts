import {fileSaveCodec, type FileSaveSnapshot} from "../provider/file-save-codec.js";

export const cmvsSaveFormat = "cmvs-save-files-v1";
export const cmvsSaveMaximum = 128 * 1024 * 1024;
export type CmvsSnapshot = FileSaveSnapshot & {format: "cmvs-save-files"};

const codec = fileSaveCodec({
  format: "cmvs-save-files",
  maximum: cmvsSaveMaximum,
  decodedMaximum: 64 * 1024 * 1024,
  deletions: false,
  invalid: "CMVS_CHECKPOINT_INVALID",
  noSave: "CMVS_NO_SAVE",
  progress: (path, size) => /(?:^|\/)save\d{3,}\.dat$/u.test(path) && size >= 64,
});

function hasGameplaySlotMagic(snapshot: FileSaveSnapshot): boolean {
  for (const entry of snapshot.files) {
    if (typeof entry.data !== "string" || !/(?:^|\/)save\d{3,}\.dat$/u.test(entry.path)) {continue;}
    // Decode just the 4-byte container signature (6 base64 chars -> 4+ bytes, 8 chars is 2 full blocks).
    if (entry.data.length < 8) {continue;}
    const prefix = atob(entry.data.slice(0, 8));
    if (prefix.length < 4) {continue;}
    const b0 = prefix.charCodeAt(0), b1 = prefix.charCodeAt(1), b2 = prefix.charCodeAt(2), b3 = prefix.charCodeAt(3);
    if (b0 === 0x43 && b1 === 0x53 && b2 === 0x56 && b3 >= 0x32 && b3 <= 0x39) {return true;}
    if (b0 === 0x43 && b1 === 0x53 && b2 === 0x50 && b3 >= 0x31 && b3 <= 0x39) {return true;}
  }
  return false;
}

export function encodeCmvsSave(snapshot: CmvsSnapshot, identity: string): Uint8Array {
  const bytes = codec.encode(snapshot, identity);
  if (!hasGameplaySlotMagic(snapshot)) {throw new Error("CMVS_NO_SAVE");}
  return bytes;
}

export function decodeCmvsSave(bytes: Uint8Array, identity: string): CmvsSnapshot {
  const decoded = codec.decode(bytes, identity) as CmvsSnapshot;
  if (!hasGameplaySlotMagic(decoded)) {throw new Error("CMVS_NO_SAVE");}
  return decoded;
}
