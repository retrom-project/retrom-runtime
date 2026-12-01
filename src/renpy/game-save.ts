import {canonicalPath, isDigest} from "../content-io/source.js";
import {nativeFileSaveCodec, type SaveFile} from "../provider/native-file-save.js";

export const renpyGameSaveFormat = "renpy-native-save-v1";
export const renpyGameSaveLimit = 128 * 1024 * 1024;
const maximumNativeBytes = 64 * 1024 * 1024;
const maximumFiles = 4096;

export type RenpySaveEntry = readonly [path: string, bytes: Uint8Array];

const portable = nativeFileSaveCodec({
  maximumBytes: renpyGameSaveLimit,
  maximumFiles,
  errorCode: "RUNTIME_RENPY_SAVE_INVALID",
  validateFiles,
});

export function isRenpyProgressPath(path: string): boolean {
  return /^saves\/.+\.save$/u.test(path);
}

export function isRenpyManualSavePath(path: string): boolean {
  if (!isRenpyProgressPath(path)) {return false;}
  const base = path.slice(path.lastIndexOf("/") + 1);
  return !base.startsWith("auto-") && !base.startsWith("_");
}

export function isRenpySaveEntryPath(path: string): boolean {
  if (!canonicalPath(path) || path.includes(":")) {return false;}
  if (path.startsWith("saves/")) {
    const rest = path.slice(6);
    if (!rest || rest.endsWith(".tmp") || rest.endsWith(".bak") || rest.includes("/tokens/") || rest.startsWith("tokens/")) {
      return false;
    }
    const base = rest.slice(rest.lastIndexOf("/") + 1);
    if (base.startsWith("_auto") || base.startsWith("_reload-")) {return false;}
    return true;
  }
  if (path.startsWith("overlay/")) {return path.length > 8;}
  if (path.startsWith("deleted/")) {return path.length > 8;}
  return false;
}

export function encodeRenpyGameSave(identity: string, files: readonly RenpySaveEntry[]): Uint8Array {
  if (!isDigest(identity) || files.length === 0 || files.length > maximumFiles) {throw invalid();}
  return portable.encodeSave(identity, files);
}

export function decodeRenpyGameSave(bytes: Uint8Array, identity: string): RenpySaveEntry[] {
  if (!isDigest(identity)) {throw invalid();}
  return portable.decodeSave(bytes, identity);
}

function validateFiles(files: readonly SaveFile[]) {
  const seen = new Set<string>();
  let progress = false;
  let total = 0;
  for (const [path, bytes] of files) {
    if (!isRenpySaveEntryPath(path) || seen.has(path) || (bytes.length === 0 && !path.startsWith("overlay/"))) {throw invalid();}
    total += bytes.length;
    if (total > maximumNativeBytes) {throw invalid();}
    seen.add(path);
    progress ||= isRenpyProgressPath(path);
  }
  if (!progress) {throw invalid();}
}

function findZipEocd(view: DataView, byteLength: number): number {
  const minOffset = Math.max(0, byteLength - 65557);
  for (let i = byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {return i;}
  }
  return -1;
}

async function decodeZipPayload(payload: Uint8Array, method: number, uncompSize: number): Promise<Uint8Array | null> {
  if (method === 0) {
    return payload.byteLength === uncompSize ? payload.slice() : null;
  }
  if (method !== 8 || typeof DecompressionStream !== "function") {return null;}
  try {
    const stream = new Blob([payload as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    const reader = stream.getReader();
    const out = new Uint8Array(uncompSize);
    let offset = 0;
    for (;;) {
      const {done, value} = await reader.read();
      if (done) {break;}
      if (offset + value.byteLength > uncompSize) {await reader.cancel(); return null;}
      out.set(value, offset);
      offset += value.byteLength;
    }
    return offset === uncompSize ? out : null;
  } catch {
    return null;
  }
}

/** Extract `screenshot.png` from a Ren'Py `.save` ZIP archive (supports store and deflate). */
export async function extractRenpySaveScreenshot(zipBytes: Uint8Array): Promise<Uint8Array | null> {
  if (zipBytes.byteLength < 22) {return null;}
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const eocd = findZipEocd(view, zipBytes.byteLength);
  if (eocd < 0) {return null;}
  const totalEntries = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (cdOffset >= zipBytes.byteLength) {return null;}

  const decoder = new TextDecoder("utf-8");
  let pos = cdOffset;
  for (let idx = 0; idx < totalEntries && pos + 46 <= zipBytes.byteLength; idx++) {
    if (view.getUint32(pos, true) !== 0x02014b50) {break;}
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const uncompSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const name = decoder.decode(zipBytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;
    if (name !== "screenshot.png" || uncompSize === 0 || uncompSize > 8 * 1024 * 1024) {continue;}
    if (localOffset + 30 > zipBytes.byteLength || view.getUint32(localOffset, true) !== 0x04034b50) {return null;}
    const dataStart = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    if (dataStart + compSize > zipBytes.byteLength) {return null;}
    return decodeZipPayload(zipBytes.subarray(dataStart, dataStart + compSize), method, uncompSize);
  }
  return null;
}

function invalid() {return new Error("RUNTIME_RENPY_SAVE_INVALID");}
