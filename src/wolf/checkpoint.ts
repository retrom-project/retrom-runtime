import {fileSaveCodec, type FileSaveSnapshot} from "../provider/file-save-codec.js";

export const wolfSaveFormat = "wolf-save-files-v1";
export const wolfSaveMaximum = 128 * 1024 * 1024;
export type WolfSnapshot = FileSaveSnapshot & {format: "wolf-save-files"};

const invalid = "WOLF_CHECKPOINT_INVALID";

const settingsBasenames = new Set([
  "commondata.sav",
  "game.ini",
  "config.ini",
  "config.dat",
  "config.sav",
  "system.dat",
  "system.sav",
  "sys.dat",
  "sys.sav",
  "settings.dat",
  "settings.sav",
  "options.dat",
  "options.sav",
  "global.sav",
]);

function isProtectedWolfPath(path: string): boolean {
  return path.startsWith("basicdata/") || path.startsWith("data/basicdata/") || path.endsWith(".project");
}

/** Determine whether a normalized virtual save path represents gameplay progress. */
export function isWolfProgressPath(path: string, sizeBytes: number): boolean {
  if (sizeBytes <= 0 || isProtectedWolfPath(path)) {return false;}
  const base = path.slice(path.lastIndexOf("/") + 1);
  if (settingsBasenames.has(base)) {return false;}
  if (base === "savedata" || base.endsWith(".sav")) {return true;}
  return /^(?:save\d+|qsave.*|quick.*|auto.*)\.dat$/u.test(base);
}

const codec = fileSaveCodec({
  format: "wolf-save-files",
  maximum: wolfSaveMaximum,
  decodedMaximum: 64 * 1024 * 1024,
  deletions: false,
  invalid,
  noSave: "WOLF_NO_SAVE",
  progress: (path, sizeBytes) => {
    if (isProtectedWolfPath(path)) {throw new Error(invalid);}
    return isWolfProgressPath(path, sizeBytes);
  },
});

function base64AlphabetIndex(code: number): number {
  if (code >= 65 && code <= 90) {return code - 65;}
  if (code >= 97 && code <= 122) {return code - 97 + 26;}
  if (code >= 48 && code <= 57) {return code - 48 + 52;}
  if (code === 43) {return 62;}
  if (code === 47) {return 63;}
  return -1;
}

function hasCanonicalPaddingBits(data: string): boolean {
  if (data.endsWith("==")) {
    const value = base64AlphabetIndex(data.charCodeAt(data.length - 3));
    return value >= 0 && (value & 0x0f) === 0;
  }
  if (data.endsWith("=")) {
    const value = base64AlphabetIndex(data.charCodeAt(data.length - 2));
    return value >= 0 && (value & 0x03) === 0;
  }
  return true;
}

function validateWolfEntries(snapshot: FileSaveSnapshot): void {
  for (const entry of snapshot.files) {
    if (!entry || typeof entry.path !== "string" || typeof entry.data !== "string") {
      throw new Error(invalid);
    }
    if (isProtectedWolfPath(entry.path) || !hasCanonicalPaddingBits(entry.data)) {
      throw new Error(invalid);
    }
  }
}

export function encodeWolfSave(snapshot: WolfSnapshot, identity: string): Uint8Array {
  if (snapshot && Array.isArray(snapshot.files)) {validateWolfEntries(snapshot);}
  return codec.encode(snapshot, identity);
}

export function decodeWolfSave(bytes: Uint8Array, identity: string): WolfSnapshot {
  const decoded = codec.decode(bytes, identity) as WolfSnapshot;
  validateWolfEntries(decoded);
  return decoded;
}
