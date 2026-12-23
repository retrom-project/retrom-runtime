import {shortOriginalHash, type VnTranslationDocument, type VnTranslationEntry} from "./schema.js";

const textOverrideMagic = [0x50, 0x41, 0x4c, 0x54, 0x58, 0x4f, 0x56, 0x31] as const; // PALTXOV1
const maxOverrideBytes = 64 * 1024 * 1024;
const maxOverrideEntries = 2_000_000;
const maxStringBytes = 1_048_576;
const utf8Encoder = new TextEncoder();
const softpalTagPattern = /<(?!\/?r(?:[^a-zA-Z]|$))(?:[^>]{1,64})>|\\n|\\r|%[-+0-9.]*[dfsxXt]/gu;
const speakerBracketPattern = /^【([^【】]{1,40})】$/u;
const nonWhitespacePattern = /\S/u;
const asciiOnlyPattern = /^[\x20-\x7e]+$/;
const softpalResourceTokenPattern = /^[A-Za-z0-9_./%[\]-]+$/;
const softpalUrlPattern = /^https?:\/\//i;
const softpalPrintfOnlyPattern = /<[^>]{1,64}>|%[-+0-9.]*[a-zA-Z]|0x%[a-zA-Z]/g;

function isNonTranslatableSoftpalToken(text: string): boolean {
  const trimmed = text.trim();
  if (!asciiOnlyPattern.test(trimmed)) {return false;}
  if (softpalUrlPattern.test(trimmed)) {return true;}
  if (trimmed.includes("0x%")) {return true;}
  if (softpalResourceTokenPattern.test(trimmed) && /[_%./[]/.test(trimmed)) {return true;}
  const stripped = trimmed.replace(softpalPrintfOnlyPattern, "").replace(/[^A-Za-z]/g, "");
  return stripped.length === 0;
}

function collectSoftpalTags(text: string): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(softpalTagPattern)) {
    const tag = match[0];
    if (!seen.has(tag)) {
      seen.add(tag);
      tags.push(tag);
    }
  }
  return tags;
}

function decoderFor(encoding: "utf8" | "gbk" | "sjis"): TextDecoder {
  if (encoding === "utf8") {return new TextDecoder("utf-8");}
  if (encoding === "gbk") {return new TextDecoder("gbk");}
  return new TextDecoder("shift_jis");
}

function asciiMagic(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < Math.min(12, bytes.length); i++) {
    out += String.fromCharCode(bytes[i]!);
  }
  return out;
}

function isMultilingualUtf16TextDat(bytes: Uint8Array): boolean {
  if (bytes.length < 24 || asciiMagic(bytes) !== "$TEXT_LIST__") {return false;}
  const sampleEnd = Math.min(bytes.length, 4096);
  let zeroHigh = 0;
  let pairs = 0;
  for (let i = 20; i + 1 < sampleEnd; i += 2) {
    pairs++;
    if (bytes[i + 1] === 0) {zeroHigh++;}
  }
  return pairs >= 32 && zeroHigh * 3 >= pairs;
}

function readUtf16LeString(bytes: Uint8Array, start: number): {text: string; nextPos: number} | null {
  for (let pos = start; pos + 1 < bytes.length; pos += 2) {
    if (bytes[pos] === 0 && bytes[pos + 1] === 0) {
      const text = new TextDecoder("utf-16le").decode(bytes.subarray(start, pos));
      return {text, nextPos: pos + 2};
    }
  }
  return null;
}

/** Extract translatable text records from a plaintext SoftPAL TEXT.DAT table. */
export function extractSoftpalTextDat(
  plainBytes: Uint8Array,
  encoding: "utf8" | "gbk" | "sjis",
): {entries: VnTranslationEntry[]; speakers: string[]} {
  const magic = asciiMagic(plainBytes);
  if (plainBytes.length < 16 || (magic !== "$TEXT_LIST__" && magic !== "_TEXT_LIST__")) {
    throw new Error("RUNTIME_SOFTPAL_TEXT_INVALID");
  }
  const view = new DataView(plainBytes.buffer, plainBytes.byteOffset, plainBytes.byteLength);
  const multilingual = isMultilingualUtf16TextDat(plainBytes);
  const decoder = decoderFor(encoding);
  const entries: VnTranslationEntry[] = [];
  const speakerSet = new Set<string>();
  const seenIds = new Set<number>();

  let pos = 16;
  while (pos + 4 < plainBytes.length) {
    const id = view.getUint32(pos, true);
    let text: string;
    if (multilingual) {
      const parsed = readUtf16LeString(plainBytes, pos + 4);
      if (!parsed) {break;}
      text = parsed.text.split("\u203b")[0] ?? "";
      pos = parsed.nextPos;
    } else {
      const nul = plainBytes.indexOf(0, pos + 4);
      if (nul < 0) {break;}
      text = decoder.decode(plainBytes.subarray(pos + 4, nul));
      pos = nul + 1;
    }
    if (seenIds.has(id)) {continue;}
    seenIds.add(id);
    if (!nonWhitespacePattern.test(text) || text.includes("\0")) {continue;}
    if (isNonTranslatableSoftpalToken(text)) {continue;}
    const speakerMatch = speakerBracketPattern.exec(text.trim());
    const kind = speakerMatch ? "speaker" : "dialogue";
    if (speakerMatch?.[1]) {speakerSet.add(speakerMatch[1]);}
    const tags = collectSoftpalTags(text);
    entries.push({
      id: String(id),
      kind,
      original: text,
      translation: "",
      ...(tags.length ? {tags} : {}),
      origHash: shortOriginalHash(text),
    });
  }
  return {entries, speakers: [...speakerSet].sort()};
}

function resolveSoftpalEntryText(entry: VnTranslationEntry, speakers: Readonly<Record<string, string>>): string | null {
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

/** Compile translated entries from a `retrom-vn-translation-v1` doc into SoftPAL `PALTXOV1` binary bytes. */
export function encodeSoftpalTextOverride(doc: VnTranslationDocument): Uint8Array | null {
  if (doc.engine !== "softpal") {throw new Error("VN_TRANSLATION_ENGINE_MISMATCH");}
  const pairs: Array<[number, Uint8Array]> = [];
  const seenIds = new Set<number>();
  let totalBytes = 12;

  for (const file of doc.files) {
    for (const entry of file.entries) {
      const resolved = resolveSoftpalEntryText(entry, doc.speakers);
      if (resolved === null) {continue;}
      const id = Number(entry.id);
      if (!Number.isSafeInteger(id) || id < 0 || id > 0xffffffff || seenIds.has(id)) {
        throw new Error("VN_TRANSLATION_INVALID");
      }
      seenIds.add(id);
      const utf8 = utf8Encoder.encode(resolved);
      if (utf8.byteLength > maxStringBytes) {throw new Error("VN_TRANSLATION_INVALID");}
      totalBytes += 8 + utf8.byteLength;
      if (pairs.length + 1 > maxOverrideEntries || totalBytes > maxOverrideBytes) {
        throw new Error("VN_TRANSLATION_INVALID");
      }
      pairs.push([id, utf8]);
    }
  }
  if (pairs.length === 0) {return null;}
  pairs.sort((left, right) => left[0] - right[0]);

  const out = new Uint8Array(totalBytes);
  out.set(textOverrideMagic, 0);
  const view = new DataView(out.buffer);
  view.setUint32(8, pairs.length, true);
  let pos = 12;
  for (const [id, utf8] of pairs) {
    view.setUint32(pos, id, true);
    view.setUint32(pos + 4, utf8.byteLength, true);
    out.set(utf8, pos + 8);
    pos += 8 + utf8.byteLength;
  }
  return out;
}
