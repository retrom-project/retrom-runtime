import {fileSaveCodec, type FileSaveSnapshot} from "../provider/file-save-codec.js";

export const n2systemSaveFormat = "n2system-save-files-v1";
export const n2systemSaveMaximum = 128 * 1024 * 1024;
export type N2SystemSaveSnapshot = FileSaveSnapshot & {format: "n2system-save-files"};

const n2systemSlotPathPattern =
  /^n2system-v1\/slots\/(000[1-9]|00[1-9][0-9]|0[1-9][0-9]{2}|[1-8][0-9]{3}|9[0-8][0-9]{2}|99[0-8][0-9]|999[0-8])\.json$/u;
const n2systemSlotMinBytes = 24;
const n2systemSlotMaxBytes = 64 * 1024 * 1024;
const utf8Decoder = new TextDecoder("utf-8", {fatal: true});

export function parseN2SystemSlotPath(path: string): number | null {
  const match = n2systemSlotPathPattern.exec(path);
  if (!match) {return null;}
  const slot = Number.parseInt(match[1]!, 10);
  return Number.isSafeInteger(slot) && slot >= 1 && slot <= 9998 ? slot : null;
}

export function isN2SystemSlotPath(path: string): boolean {
  return parseN2SystemSlotPath(path) !== null;
}

function startsWithJsonObject(bytes: Uint8Array): boolean {
  let offset = 0;
  while (offset < bytes.byteLength &&
    (bytes[offset] === 0x20 || bytes[offset] === 0x09 || bytes[offset] === 0x0a || bytes[offset] === 0x0d)) {
    offset += 1;
  }
  return offset < bytes.byteLength && bytes[offset] === 0x7b;
}

export function isN2SystemSlotPayload(bytes: Uint8Array, expectedSlot?: number): boolean {
  if (bytes.byteLength < n2systemSlotMinBytes || bytes.byteLength > n2systemSlotMaxBytes ||
    !startsWithJsonObject(bytes)) {
    return false;
  }
  let parsed: unknown;
  try {parsed = JSON.parse(utf8Decoder.decode(bytes));}
  catch {return false;}
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {return false;}
  const record = parsed as Record<string, unknown>;
  const slot = record.slot;
  return record.format === "n2system-slot" &&
    record.schema === 1 &&
    typeof slot === "number" &&
    Number.isSafeInteger(slot) &&
    slot >= 1 &&
    slot <= 9998 &&
    (expectedSlot === undefined || slot === expectedSlot);
}

function decodeBase64Bytes(data: string): Uint8Array | null {
  let binary: string;
  try {binary = atob(data);}
  catch {return null;}
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {bytes[i] = binary.charCodeAt(i);}
  return bytes;
}

export function isN2SystemSlotEntry(path: string, sizeBytes: number, data: string | undefined): boolean {
  const slot = parseN2SystemSlotPath(path);
  if (slot === null || sizeBytes < n2systemSlotMinBytes || sizeBytes > n2systemSlotMaxBytes || !data) {
    return false;
  }
  const bytes = decodeBase64Bytes(data);
  return bytes !== null && bytes.byteLength === sizeBytes && isN2SystemSlotPayload(bytes, slot);
}

const codec = fileSaveCodec({
  format: "n2system-save-files",
  maximum: n2systemSaveMaximum,
  decodedMaximum: n2systemSlotMaxBytes,
  deletions: false,
  invalid: "N2SYSTEM_CHECKPOINT_INVALID",
  noSave: "N2SYSTEM_NO_SAVE",
  progress: isN2SystemSlotEntry,
});

export const encodeN2SystemSave = codec.encode;
export const decodeN2SystemSave = (bytes: Uint8Array, identity: string) =>
  codec.decode(bytes, identity) as N2SystemSaveSnapshot;
