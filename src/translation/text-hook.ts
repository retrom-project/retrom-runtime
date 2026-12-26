import type {VnTranslationDocument, VnTranslationEntry} from "./schema.js";

export const TEXT_HOOK_MAGIC = "RTXTTHK1" as const;
export const TEXT_HOOK_VERSION = 1 as const;
export const TEXT_HOOK_FLAG_FONT_PRIORITY = 1 << 0;
export const TEXT_HOOK_FLAG_EXT_CJK = 1 << 1;

const magicBytes = [0x52, 0x54, 0x58, 0x54, 0x54, 0x48, 0x4b, 0x31] as const; // RTXTTHK1
const maxTextHookBytes = 64 * 1024 * 1024;
const maxSectionEntries = 2_000_000;
const maxStringBytes = 1_048_576;
const speakerBracketPattern = /^【([^【】]{1,40})】$/u;
const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", {fatal: true, ignoreBOM: false});

export type RetromTextHookJson = {
  version: typeof TEXT_HOOK_VERSION;
  fontPriority: boolean;
  extCjk?: boolean;
  speakers: Record<string, string>;
  byId: Record<string, string>;
  byText: Record<string, string>;
};

export type CompiledRetromTextHook = {
  json: RetromTextHookJson;
  binary: Uint8Array;
};

type EncodedPair = [Uint8Array, Uint8Array];

function resolveEntryTranslation(
  entry: VnTranslationEntry,
  speakers: Readonly<Record<string, string>>,
): string | null {
  if (entry.translation.length > 0 && entry.translation !== entry.original) {
    return entry.translation;
  }
  if (entry.kind === "speaker") {
    const match = speakerBracketPattern.exec(entry.original.trim());
    const mapped = match?.[1] ? speakers[match[1]] : speakers[entry.original];
    if (mapped && mapped.trim().length > 0) {
      return match ? `【${mapped}】` : mapped;
    }
  }
  return null;
}

function encodeSectionPairs(record: Readonly<Record<string, string>>): {pairs: EncodedPair[]; byteLength: number} {
  const keys = Object.keys(record).sort();
  if (keys.length > maxSectionEntries) {throw new Error("VN_TRANSLATION_INVALID");}
  const pairs: EncodedPair[] = [];
  let byteLength = 4;
  for (const key of keys) {
    const value = record[key] ?? "";
    const keyBytes = utf8Encoder.encode(key);
    const valBytes = utf8Encoder.encode(value);
    if (keyBytes.byteLength > maxStringBytes || valBytes.byteLength > maxStringBytes) {
      throw new Error("VN_TRANSLATION_INVALID");
    }
    byteLength += 8 + keyBytes.byteLength + valBytes.byteLength;
    pairs.push([keyBytes, valBytes]);
  }
  return {pairs, byteLength};
}

function writeSection(
  out: Uint8Array,
  view: DataView,
  offset: number,
  pairs: readonly EncodedPair[],
): number {
  view.setUint32(offset, pairs.length, true);
  let pos = offset + 4;
  for (const [keyBytes, valBytes] of pairs) {
    view.setUint32(pos, keyBytes.byteLength, true);
    pos += 4;
    out.set(keyBytes, pos);
    pos += keyBytes.byteLength;
    view.setUint32(pos, valBytes.byteLength, true);
    pos += 4;
    out.set(valBytes, pos);
    pos += valBytes.byteLength;
  }
  return pos;
}

function readSection(
  bytes: Uint8Array,
  view: DataView,
  offset: number,
): {record: Record<string, string>; nextOffset: number} {
  if (offset + 4 > bytes.byteLength) {throw new Error("VN_TEXT_HOOK_INVALID");}
  const count = view.getUint32(offset, true);
  if (count > maxSectionEntries) {throw new Error("VN_TEXT_HOOK_INVALID");}
  let pos = offset + 4;
  const record: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    if (pos + 4 > bytes.byteLength) {throw new Error("VN_TEXT_HOOK_INVALID");}
    const keyLen = view.getUint32(pos, true);
    pos += 4;
    if (keyLen > maxStringBytes || pos + keyLen + 4 > bytes.byteLength) {throw new Error("VN_TEXT_HOOK_INVALID");}
    const key = utf8Decoder.decode(bytes.subarray(pos, pos + keyLen));
    pos += keyLen;
    const valLen = view.getUint32(pos, true);
    pos += 4;
    if (valLen > maxStringBytes || pos + valLen > bytes.byteLength) {throw new Error("VN_TEXT_HOOK_INVALID");}
    const value = utf8Decoder.decode(bytes.subarray(pos, pos + valLen));
    pos += valLen;
    record[key] = value;
  }
  return {record, nextOffset: pos};
}

/** Encode a `RetromTextHookJson` dictionary into the engine-agnostic `RTXTTHK1` binary table. */
export function encodeRetromTextHookBinary(hook: RetromTextHookJson): Uint8Array {
  const speakers = encodeSectionPairs(hook.speakers);
  const byId = encodeSectionPairs(hook.byId);
  const byText = encodeSectionPairs(hook.byText);
  const totalBytes = 16 + speakers.byteLength + byId.byteLength + byText.byteLength;
  if (totalBytes > maxTextHookBytes) {throw new Error("VN_TRANSLATION_INVALID");}

  const out = new Uint8Array(totalBytes);
  out.set(magicBytes, 0);
  const view = new DataView(out.buffer);
  view.setUint32(8, TEXT_HOOK_VERSION, true);
  const flags =
    (hook.fontPriority ? TEXT_HOOK_FLAG_FONT_PRIORITY : 0) |
    (hook.extCjk ? TEXT_HOOK_FLAG_EXT_CJK : 0);
  view.setUint32(12, flags, true);
  let pos = 16;
  pos = writeSection(out, view, pos, speakers.pairs);
  pos = writeSection(out, view, pos, byId.pairs);
  writeSection(out, view, pos, byText.pairs);
  return out;
}

function isUint8Array(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array || Object.prototype.toString.call(value) === "[object Uint8Array]";
}

/** Check whether `bytes` starts with the 8-byte `RTXTTHK1` binary magic header. */
export function isRetromTextHookBinary(bytes: Uint8Array): boolean {
  if (!isUint8Array(bytes) || bytes.byteLength < magicBytes.length) {return false;}
  for (let i = 0; i < magicBytes.length; i++) {
    if (bytes[i] !== magicBytes[i]) {return false;}
  }
  return true;
}

function isExtendedCjkCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0x3400 && codePoint <= 0x4dbf) ||
    (codePoint >= 0x9fa6 && codePoint <= 0x9fff) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0x20000 && codePoint <= 0x3ffff)
  );
}

/**
 * Check whether `text` contains any CJK ideograph outside standard BMP URO (`U+4E00..U+9FA5`)
 * that requires a Format-12 Pan-CJK fallback font beyond built-in WQY BMP fonts
 * (CJK Ext-A, late URO `U+9FA6..U+9FFF`, CJK Compatibility Ideographs, or SIP/TIP `U+20000..U+3FFFF`).
 */
export function needsExtendedCjkFont(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const codePoint = text.codePointAt(i)!;
    if (codePoint > 0xffff) {i++;}
    if (isExtendedCjkCodePoint(codePoint)) {return true;}
  }
  return false;
}

function anyRecordNeedsExtendedCjkFont(records: readonly Readonly<Record<string, string>>[]): boolean {
  for (const record of records) {
    for (const value of Object.values(record)) {
      if (needsExtendedCjkFont(value)) {return true;}
    }
  }
  return false;
}

function hasTextHookFlag(bytes: Uint8Array, flag: number): boolean {
  if (!isRetromTextHookBinary(bytes) || bytes.byteLength < 16) {return false;}
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return (view.getUint32(12, true) & flag) !== 0;
}

/** Read the `fontPriority` flag bit from a precompiled `RTXTTHK1` header in O(1). */
export function retromTextHookFontPriority(bytes: Uint8Array): boolean {
  return hasTextHookFlag(bytes, TEXT_HOOK_FLAG_FONT_PRIORITY);
}

/** Read the `extCjk` flag bit (`TEXT_HOOK_FLAG_EXT_CJK`) from a precompiled `RTXTTHK1` header in O(1). */
export function retromTextHookNeedsExtCjk(bytes: Uint8Array): boolean {
  return hasTextHookFlag(bytes, TEXT_HOOK_FLAG_EXT_CJK);
}

/** Decode and strictly validate an `RTXTTHK1` binary dictionary table. */
export function decodeRetromTextHookBinary(bytes: Uint8Array): RetromTextHookJson {
  if (!isUint8Array(bytes) || bytes.byteLength < 28 || bytes.byteLength > maxTextHookBytes || !isRetromTextHookBinary(bytes)) {
    throw new Error("VN_TEXT_HOOK_INVALID");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(8, true);
  if (version !== TEXT_HOOK_VERSION) {throw new Error("VN_TEXT_HOOK_INVALID");}
  const flags = view.getUint32(12, true);
  let pos = 16;
  const speakers = readSection(bytes, view, pos);
  pos = speakers.nextOffset;
  const byId = readSection(bytes, view, pos);
  pos = byId.nextOffset;
  const byText = readSection(bytes, view, pos);
  if (byText.nextOffset !== bytes.byteLength) {throw new Error("VN_TEXT_HOOK_INVALID");}
  return {
    version: TEXT_HOOK_VERSION,
    fontPriority: (flags & TEXT_HOOK_FLAG_FONT_PRIORITY) !== 0,
    extCjk: (flags & TEXT_HOOK_FLAG_EXT_CJK) !== 0,
    speakers: speakers.record,
    byId: byId.record,
    byText: byText.record,
  };
}

/**
 * Wrap a precompiled `RTXTTHK1` binary table with O(1) header validation and
 * lazy `.json` decoding so binary cores skip JSON parsing and recompilation.
 */
export function wrapPrecompiledRetromTextHook(bytes: Uint8Array): CompiledRetromTextHook {
  if (!isUint8Array(bytes) || bytes.byteLength < 28 || bytes.byteLength > maxTextHookBytes || !isRetromTextHookBinary(bytes)) {
    throw new Error("VN_TEXT_HOOK_INVALID");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8, true) !== TEXT_HOOK_VERSION) {
    throw new Error("VN_TEXT_HOOK_INVALID");
  }
  let cached: RetromTextHookJson | null = null;
  return {
    binary: bytes,
    get json(): RetromTextHookJson {
      cached ??= decodeRetromTextHookBinary(bytes);
      return cached;
    },
  };
}

function collectActiveSpeakers(source: Readonly<Record<string, string>>): Record<string, string> {
  const speakers: Record<string, string> = {};
  for (const key of Object.keys(source).sort()) {
    const value = source[key] ?? "";
    if (value.trim().length > 0 && value !== key) {
      speakers[key] = value;
    }
  }
  return speakers;
}

/**
 * Compile a `retrom-vn-translation-v1` document into a unified zero-latency TextHook table
 * (both compact JSON for JS/Web cores and `RTXTTHK1` binary for Wasm/C/Rust cores).
 * Returns `null` when the document carries no active translations or speaker mappings.
 */
export function compileRetromTextHook(
  doc: VnTranslationDocument,
  options: {fontPriority?: boolean} = {},
): CompiledRetromTextHook | null {
  const speakers = collectActiveSpeakers(doc.speakers);
  const multiFile = doc.files.length > 1;
  const isFlatDictionary = doc.files.length === 1 && doc.files[0]?.path === "dictionary.json";
  const byId: Record<string, string> = {};
  const byText: Record<string, string> = {};

  for (const file of doc.files) {
    for (const entry of file.entries) {
      const resolved = resolveEntryTranslation(entry, speakers);
      if (resolved === null) {continue;}
      if (!isFlatDictionary) {
        const idKey = multiFile ? `${file.path}\0${entry.id}` : entry.id;
        if (!(idKey in byId)) {byId[idKey] = resolved;}
      }
      if (!(entry.original in byText)) {byText[entry.original] = resolved;}
    }
  }

  if (Object.keys(speakers).length === 0 && Object.keys(byId).length === 0 && Object.keys(byText).length === 0) {
    return null;
  }

  const json: RetromTextHookJson = {
    version: TEXT_HOOK_VERSION,
    fontPriority: options.fontPriority ?? true,
    extCjk: anyRecordNeedsExtendedCjkFont([speakers, byId, byText]),
    speakers,
    byId,
    byText,
  };
  return {json, binary: encodeRetromTextHookBinary(json)};
}
