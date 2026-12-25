import {inflateSync} from "node:zlib";
import {requireLocator} from "../runtime-archive-input.mjs";
import {readLocatorRange} from "./artemis-pfs.mjs";
import {openKifArchive, readCatSystem2VCode2FromLocator, readKifEntryHead} from "./catsystem2-kif.mjs";

const compare = (a, b) => Buffer.from(a).compare(Buffer.from(b));
const CST_MAGIC = Buffer.from("CatScene", "latin1");
const MAX_CST_FILE_BYTES = 4 * 1024 * 1024;
const MAX_CST_UNCOMP_BYTES = 16 * 1024 * 1024;
const MAX_CST_SAMPLE_FILES = 16;
const MAX_CST_SAMPLE_BYTES = 64 * 1024;
const MAX_CST_INSPECTED_FILES = 64;

const utf8Fatal = new TextDecoder("utf-8", {fatal: true});
const sjisFatal = new TextDecoder("shift-jis", {fatal: true});
const gbkFatal = new TextDecoder("gbk", {fatal: true});
const GBK_COMMON_PUNCT = new Set([0xa1a3, 0xa3ac, 0xa3a1, 0xa3bf, 0xa1b0, 0xa1b1, 0xa1b8, 0xa1b9]);
const CP932_COMMON_PUNCT = new Set([0x8141, 0x8142, 0x8175, 0x8176, 0x8179, 0x817a]);

function isFatalDecodable(decoder, bytes) {
  try {decoder.decode(bytes); return true;} catch {return false;}
}

function hasHighByte(bytes) {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] >= 0x80) {return true;}
  }
  return false;
}

function inflateCatSceneBody(raw, compSize, uncompSize) {
  if (compSize === 0) {
    return 16 + uncompSize <= raw.length ? raw.subarray(16, 16 + uncompSize) : null;
  }
  if (compSize > MAX_CST_UNCOMP_BYTES || 16 + compSize > raw.length) {return null;}
  const payload = raw.subarray(16, 16 + compSize);
  try {
    return inflateSync(payload, {maxOutputLength: uncompSize});
  } catch {
    if (raw.length === 16 + compSize && payload.length >= 5 &&
        (payload[0] & 0x0f) === 8 && (payload[0] >>> 4) <= 7 &&
        ((payload[0] << 8) | payload[1]) % 31 === 0 && !(payload[1] & 0x20)) {
      try {
        return inflateSync(Buffer.concat([payload, Buffer.from([0])]), {maxOutputLength: uncompSize});
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * Extract raw non-ASCII dialogue (0x20) and speaker (0x21) byte slices from a
 * CatSystem2 CatScene (.cst) script without executing or transcoding it.
 */
export function extractCatSceneDialogueSlices(raw, maxBytes = MAX_CST_SAMPLE_BYTES) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (buf.length < 16 || !buf.subarray(0, 8).equals(CST_MAGIC)) {return [];}
  const compSize = buf.readUInt32LE(8);
  const uncompSize = buf.readUInt32LE(12);
  if (uncompSize < 16 || uncompSize > MAX_CST_UNCOMP_BYTES) {return [];}
  const body = inflateCatSceneBody(buf, compSize, uncompSize);
  if (!body || body.length < 16) {return [];}
  const blocks = body.readUInt32LE(4);
  const offsets = 16 + body.readUInt32LE(8);
  const strings = 16 + body.readUInt32LE(12);
  if (blocks > 1000000 || offsets < 16 + blocks * 8 || strings < offsets ||
      (strings - offsets) % 4 !== 0 || strings > body.length) {
    return [];
  }
  const lineCount = (strings - offsets) / 4;
  const slices = [];
  let total = 0;
  for (let i = 0; i < lineCount && total < maxBytes; i++) {
    const at = strings + body.readUInt32LE(offsets + i * 4);
    if (at + 2 >= body.length || body[at] !== 1) {continue;}
    const kind = body[at + 1];
    if (kind !== 0x20 && kind !== 0x21) {continue;}
    const nul = body.indexOf(0, at + 2);
    const end = nul < 0 ? body.length : nul;
    if (end <= at + 2) {continue;}
    const slice = body.subarray(at + 2, end);
    if (!hasHighByte(slice)) {continue;}
    slices.push(slice);
    total += slice.length;
  }
  return slices;
}

function scoreUtf8Slice(slice) {
  if (!isFatalDecodable(utf8Fatal, slice)) {return {valid: false, multibyte: 0, cjk3: 0};}
  let multibyte = 0, cjk3 = 0;
  for (let i = 0; i < slice.length; ) {
    const b0 = slice[i];
    if (b0 < 0x80) {i++;}
    else if (b0 >= 0xc2 && b0 <= 0xdf) {multibyte++; i += 2;}
    else if (b0 >= 0xe0 && b0 <= 0xef) {
      multibyte++;
      if (b0 >= 0xe3 && b0 <= 0xe9) {cjk3++;}
      i += 3;
    } else if (b0 >= 0xf0 && b0 <= 0xf4) {multibyte++; i += 4;}
    else {i++;}
  }
  return {valid: true, multibyte, cjk3};
}

function isSjisLead(b) {return (b >= 0x81 && b <= 0x9f) || (b >= 0xe0 && b <= 0xfc);}
function isSjisTrail(b) {return (b >= 0x40 && b <= 0x7e) || (b >= 0x80 && b <= 0xfc);}

function scoreNarrowSlice(slice) {
  let sjisDb = 0, sjisKana = 0, sjisHalfwidth = 0, cp932Punct = 0;
  for (let i = 0; i < slice.length; ) {
    const a = slice[i];
    if (a < 0x80) {i++; continue;}
    if (a >= 0xa1 && a <= 0xdf) {sjisHalfwidth++; i++; continue;}
    if (i + 1 < slice.length && isSjisLead(a) && isSjisTrail(slice[i + 1])) {
      const code = (a << 8) | slice[i + 1];
      sjisDb++;
      if ((code >= 0x829f && code <= 0x82f1) || (code >= 0x8340 && code <= 0x8396)) {sjisKana++;}
      else if (CP932_COMMON_PUNCT.has(code)) {cp932Punct++;}
      i += 2;
      continue;
    }
    i++;
  }
  let gbkPairs = 0, gbkHanzi = 0, gbkPunct = 0;
  for (let i = 0; i < slice.length; ) {
    const a = slice[i];
    if (a < 0x80) {i++; continue;}
    const b = slice[i + 1];
    if (a >= 0x81 && a <= 0xfe && b >= 0x40 && b <= 0xfe && b !== 0x7f) {
      gbkPairs++;
      const code = (a << 8) | b;
      if (a >= 0xb0 && a <= 0xf7 && b >= 0xa1 && b <= 0xfe) {gbkHanzi++;}
      else if (GBK_COMMON_PUNCT.has(code)) {gbkPunct++;}
      i += 2;
      continue;
    }
    i++;
  }
  return {sjisDb, sjisKana, sjisHalfwidth, cp932Punct, gbkPairs, gbkHanzi, gbkPunct};
}

/**
 * Classify CatScene dialogue/speaker raw byte slices into "utf8", "gbk", or "cp932",
 * along with whether a CP932 stream exhibits font-remapped Chinese Kanji statistics.
 */
export function classifyCatSceneDialogueBytes(slices) {
  const nonAscii = slices.filter(slice => slice?.length > 0 && hasHighByte(slice));
  if (!nonAscii.length) {
    return {encoding: null, isFontRemappedCp932: false, nonAsciiSlices: 0, cp932Punct: 0, sjisInvalidSlices: 0};
  }
  let allValidUtf8 = true, utf8Multibyte = 0, utf8Cjk3Byte = 0;
  let sjisInvalidSlices = 0, gbkInvalidSlices = 0;
  let sjisDb = 0, sjisKana = 0, sjisHalfwidth = 0, cp932Punct = 0;
  let gbkPairs = 0, gbkHanzi = 0, gbkPunct = 0;

  for (const slice of nonAscii) {
    if (allValidUtf8) {
      const u8 = scoreUtf8Slice(slice);
      if (u8.valid) {utf8Multibyte += u8.multibyte; utf8Cjk3Byte += u8.cjk3;}
      else {allValidUtf8 = false;}
    }
    if (!isFatalDecodable(sjisFatal, slice)) {sjisInvalidSlices++;}
    if (!isFatalDecodable(gbkFatal, slice)) {gbkInvalidSlices++;}
    const narrow = scoreNarrowSlice(slice);
    sjisDb += narrow.sjisDb;
    sjisKana += narrow.sjisKana;
    sjisHalfwidth += narrow.sjisHalfwidth;
    cp932Punct += narrow.cp932Punct;
    gbkPairs += narrow.gbkPairs;
    gbkHanzi += narrow.gbkHanzi;
    gbkPunct += narrow.gbkPunct;
  }

  const nonAsciiSlices = nonAscii.length;
  const isUtf8 = allValidUtf8 && (
    (utf8Multibyte >= 16 && (utf8Cjk3Byte > 0 || (sjisInvalidSlices >= 1 && gbkInvalidSlices > 0))) ||
    (utf8Cjk3Byte >= 8 && sjisInvalidSlices >= 1)
  );
  if (isUtf8) {
    return {encoding: "utf8", isFontRemappedCp932: false, nonAsciiSlices, cp932Punct, sjisInvalidSlices};
  }

  const gbkValidRatio = (nonAsciiSlices - gbkInvalidSlices) / nonAsciiSlices;
  if (gbkValidRatio >= 0.98 && gbkPairs > 0) {
    const gbkBySjisInvalid = sjisInvalidSlices >= 2 && gbkHanzi >= 20 && gbkHanzi >= sjisKana * 4;
    const gbkByShortSjisInvalid = gbkInvalidSlices === 0 && sjisInvalidSlices >= 1 && gbkHanzi >= 8 && sjisKana === 0;
    const gbkByHalfwidth = sjisKana * 50 < gbkPairs && gbkHanzi >= 40 && gbkPunct >= 8 && sjisHalfwidth > gbkHanzi * 0.5;
    if (gbkBySjisInvalid || gbkByShortSjisInvalid || gbkByHalfwidth) {
      return {encoding: "gbk", isFontRemappedCp932: false, nonAsciiSlices, cp932Punct, sjisInvalidSlices};
    }
  }

  const sjisValidRatio = (nonAsciiSlices - sjisInvalidSlices) / nonAsciiSlices;
  if (sjisValidRatio >= 0.98 && sjisDb >= 4) {
    const isFontRemappedCp932 = sjisDb >= 40 && sjisKana * 20 < sjisDb && sjisHalfwidth * 4 < sjisDb && cp932Punct >= 4;
    return {encoding: "cp932", isFontRemappedCp932, nonAsciiSlices, cp932Punct, sjisInvalidSlices};
  }

  return {encoding: null, isFontRemappedCp932: false, nonAsciiSlices, cp932Punct, sjisInvalidSlices};
}

function kifArchiveRank(basename) {
  const lower = basename.toLowerCase();
  const numUpdate = /^update(\d+)\.int$/u.exec(lower);
  if (numUpdate) {return {tier: 0, order: -Number(numUpdate[1]), name: lower};}
  if (/^update.*\.int$/u.test(lower)) {return {tier: 1, order: 0, name: lower};}
  if (lower === "scene.int") {return {tier: 2, order: 0, name: lower};}
  return {tier: 3, order: 0, name: lower};
}

function compareKifArchives(a, b) {
  const ra = kifArchiveRank(a.basename);
  const rb = kifArchiveRank(b.basename);
  if (ra.tier !== rb.tier) {return ra.tier - rb.tier;}
  if (ra.order !== rb.order) {return ra.order - rb.order;}
  if (ra.tier === 1) {return compare(rb.name, ra.name);}
  return compare(a.key, b.key);
}

async function sampleLooseCstSources(looseSources, signal) {
  const slices = [];
  let nonAsciiFiles = 0, collectedBytes = 0, inspected = 0;
  for (const source of looseSources) {
    signal?.throwIfAborted();
    if (nonAsciiFiles >= MAX_CST_SAMPLE_FILES || collectedBytes >= MAX_CST_SAMPLE_BYTES ||
        inspected >= MAX_CST_INSPECTED_FILES) {break;}
    if (source.sizeBytes < 16 || source.sizeBytes > MAX_CST_FILE_BYTES) {continue;}
    inspected++;
    const raw = await readLocatorRange(source.locator, 0, source.sizeBytes);
    const extracted = extractCatSceneDialogueSlices(raw, MAX_CST_SAMPLE_BYTES - collectedBytes);
    if (!extracted.length) {continue;}
    nonAsciiFiles++;
    for (const slice of extracted) {slices.push(slice); collectedBytes += slice.length;}
  }
  return slices;
}

async function sampleKifArchiveSources(archiveSources, getVCode2, signal) {
  const sorted = [...archiveSources].sort(compareKifArchives);
  for (const archive of sorted) {
    signal?.throwIfAborted();
    const kif = await openKifArchive(archive.locator, archive.sizeBytes, getVCode2, signal);
    if (!kif) {continue;}
    const cstEntries = kif.entries
      .filter(entry => /\.cst$/iu.test(entry.name) && entry.size >= 16 && entry.size <= MAX_CST_FILE_BYTES)
      .sort((a, b) => compare(a.name, b.name));
    const slices = [];
    let nonAsciiFiles = 0, collectedBytes = 0, inspected = 0;
    for (const entry of cstEntries) {
      signal?.throwIfAborted();
      if (nonAsciiFiles >= MAX_CST_SAMPLE_FILES || collectedBytes >= MAX_CST_SAMPLE_BYTES ||
          inspected >= MAX_CST_INSPECTED_FILES) {break;}
      inspected++;
      const raw = await readKifEntryHead(archive.locator, entry, kif.decryptBlock, entry.size);
      const extracted = extractCatSceneDialogueSlices(raw, MAX_CST_SAMPLE_BYTES - collectedBytes);
      if (!extracted.length) {continue;}
      nonAsciiFiles++;
      for (const slice of extracted) {slices.push(slice); collectedBytes += slice.length;}
    }
    if (!slices.length) {continue;}
    const classified = classifyCatSceneDialogueBytes(slices);
    if (classified.encoding) {return classified;}
  }
  return {encoding: null, isFontRemappedCp932: false, nonAsciiSlices: 0, cp932Punct: 0, sjisInvalidSlices: 0};
}

async function classifyCatSystem2Sources(looseSources, archiveSources, getVCode2, signal) {
  if (looseSources.length) {
    const looseSlices = await sampleLooseCstSources(looseSources, signal);
    if (looseSlices.length) {
      const classified = classifyCatSceneDialogueBytes(looseSlices);
      if (classified.encoding) {return classified;}
    }
  }
  if (archiveSources.length) {
    return sampleKifArchiveSources(archiveSources, getVCode2, signal);
  }
  return {encoding: null, isFontRemappedCp932: false, nonAsciiSlices: 0, cp932Punct: 0, sjisInvalidSlices: 0};
}

/**
 * Classify text encoding for a CatSystem2 overlay's written files (loose .cst
 * first, then unencrypted KIF .int archives in updateNN -> scene order).
 * Returns "utf8" or "gbk" unconditionally when proven, "cp932" when paired with
 * a bundled font and CP932 punctuation, and undefined for ordinary Shift_JIS.
 */
export async function detectCatSystem2OverlayTextEncoding(writtenFiles, resolvedFontPath, signal) {
  const looseSources = [];
  const archiveSources = [];
  for (const file of writtenFiles) {
    if (!file?.path || !file.sizeBytes) {continue;}
    const lower = file.logicalKey.toLowerCase();
    const locator = {path: file.path, offset: 0, sizeBytes: file.sizeBytes};
    if (lower.endsWith(".cst")) {
      looseSources.push({key: file.logicalKey, locator, sizeBytes: file.sizeBytes});
    } else if (lower.endsWith(".int")) {
      archiveSources.push({key: file.logicalKey, basename: file.logicalKey.split("/").at(-1), locator, sizeBytes: file.sizeBytes});
    }
  }
  looseSources.sort((a, b) => compare(a.key, b.key));
  const result = await classifyCatSystem2Sources(looseSources, archiveSources, async () => null, signal);
  if (result.encoding === "utf8" || result.encoding === "gbk") {return result.encoding;}
  if (result.encoding === "cp932" && resolvedFontPath && result.cp932Punct >= 4 && result.sjisInvalidSlices === 0) {
    return "cp932";
  }
  return undefined;
}

/**
 * Classify active CatScene script encoding across a CatSystem2 project directory
 * (prioritizing loose patch/scene .cst, then updateNN.int -> scene.int).
 */
export async function detectCatSystem2ProjectTextEncoding(context, projectRoot, signal) {
  const looseSources = [];
  const archiveSources = [];
  const exeFiles = [];
  for (const file of context.files) {
    if (!file.logicalKey.startsWith(projectRoot) || file.sizeBytes <= 0) {continue;}
    const rel = file.logicalKey.slice(projectRoot.length);
    if (rel.startsWith(".retrom/") || /(?:^|\/)backup\//iu.test(rel)) {continue;}
    const lower = rel.toLowerCase();
    if (lower.endsWith(".cst") && (/^(?:patch\/)?scene\//u.test(lower) || !lower.includes("/"))) {
      looseSources.push({key: lower.startsWith("patch/") ? `0:${rel}` : `1:${rel}`, locator: requireLocator(context, file), sizeBytes: file.sizeBytes});
    } else if (lower.endsWith(".int") && (!lower.includes("/") || /^patch\/[^/]+$/u.test(lower))) {
      archiveSources.push({key: lower.startsWith("patch/") ? `0:${rel}` : `1:${rel}`, basename: rel.split("/").at(-1), locator: requireLocator(context, file), sizeBytes: file.sizeBytes});
    } else if (lower.endsWith(".exe") && !lower.includes("/")) {
      exeFiles.push(file);
    }
  }
  looseSources.sort((a, b) => compare(a.key, b.key));
  exeFiles.sort((a, b) => compare(a.logicalKey, b.logicalKey));
  let cachedVCode2;
  const getVCode2 = async () => {
    if (cachedVCode2 !== undefined) {return cachedVCode2;}
    for (const exe of exeFiles) {
      try {
        const code = await readCatSystem2VCode2FromLocator(requireLocator(context, exe), signal);
        if (code?.length) {cachedVCode2 = code; return code;}
      } catch {
        // Ignore non-CatSystem2 executables.
      }
    }
    cachedVCode2 = null;
    return null;
  };
  const result = await classifyCatSystem2Sources(looseSources, archiveSources, getVCode2, signal);
  return {
    textEncoding: result.encoding ?? undefined,
    isFontRemappedCp932: result.isFontRemappedCp932,
  };
}
