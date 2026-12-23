import {shortOriginalHash, type VnTranslationEntry} from "./schema.js";
import {isPureSymbolOrNumber} from "./tokens.js";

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
    const tags = collectSoftpalTags(text);
    if (isPureSymbolOrNumber(text, tags)) {continue;}
    const speakerMatch = speakerBracketPattern.exec(text.trim());
    const kind = speakerMatch ? "speaker" : "dialogue";
    if (speakerMatch?.[1]) {speakerSet.add(speakerMatch[1]);}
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
