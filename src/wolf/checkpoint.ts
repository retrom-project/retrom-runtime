import {fileSaveCodec, type FileSaveSnapshot} from "../provider/file-save-codec.js";

export const wolfSaveFormat = "wolf-save-files-v1";
export const wolfSaveMaximum = 128 * 1024 * 1024;
export type WolfSnapshot = FileSaveSnapshot & {format: "wolf-save-files"};

const invalid = "WOLF_CHECKPOINT_INVALID";

const wolfEngineMagic = [0x57, 0x4c, 0x46, 0x57, 0x45, 0x42, 0x30, 0x31]; // "WLFWEB01"
const wolfSystemSnapshotBasenames = new Set(["system.sav", "systemdata.sav", "commondata.sav"]);
const wolfSystemSnapshotMinBytes = 64;

const settingsBasenames = new Set([
  "game.ini",
  "config.ini",
  "config.dat",
  "config.sav",
  "system.dat",
  "sys.dat",
  "sys.sav",
  "settings.dat",
  "settings.sav",
  "options.dat",
  "options.sav",
  "global.sav",
  "savedata99.sav",
  "ver.save",
]);

const optionSettingsPattern = /^opp?tion[^/]*\.(?:sav|save|dat)$/u;

function isProtectedWolfPath(path: string): boolean {
  const lower = path.toLowerCase();
  const inBasicData =
    lower.startsWith("basicdata/") ||
    lower.startsWith("data/basicdata/") ||
    lower.includes("/basicdata/");
  return (inBasicData && lower.endsWith(".dat")) || lower.endsWith(".project");
}

function hasWolfEngineMagic(data: string | undefined): boolean {
  if (!data || data.length < 12) {return false;}
  const out: number[] = [];
  for (let offset = 0; offset < 12; offset += 4) {
    const a = base64AlphabetIndex(data.charCodeAt(offset));
    const b = base64AlphabetIndex(data.charCodeAt(offset + 1));
    const c = base64AlphabetIndex(data.charCodeAt(offset + 2));
    const d = base64AlphabetIndex(data.charCodeAt(offset + 3));
    if (a < 0 || b < 0 || c < 0 || d < 0) {return false;}
    out.push((a << 2) | (b >> 4), ((b & 0x0f) << 4) | (c >> 2), ((c & 0x03) << 6) | d);
  }
  return wolfEngineMagic.every((byte, idx) => out[idx] === byte);
}

/** Determine whether a normalized virtual save path represents gameplay progress. */
export function isWolfProgressPath(path: string, sizeBytes: number, data?: string): boolean {
  if (sizeBytes <= 0 || isProtectedWolfPath(path)) {return false;}
  const base = path.slice(path.lastIndexOf("/") + 1);
  if (wolfSystemSnapshotBasenames.has(base)) {
    return sizeBytes >= wolfSystemSnapshotMinBytes && hasWolfEngineMagic(data);
  }
  if (settingsBasenames.has(base) || optionSettingsPattern.test(base)) {return false;}
  if (base === "savedata" || base.endsWith(".sav") || base.endsWith(".save")) {return true;}
  return /^(?:save\d+|qsave.*|quick.*|auto.*)\.dat$/u.test(base);
}

const codec = fileSaveCodec({
  format: "wolf-save-files",
  maximum: wolfSaveMaximum,
  decodedMaximum: 64 * 1024 * 1024,
  deletions: false,
  invalid,
  noSave: "WOLF_NO_SAVE",
  progress: (path, sizeBytes, data) => {
    if (isProtectedWolfPath(path)) {throw new Error(invalid);}
    return isWolfProgressPath(path, sizeBytes, data);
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
