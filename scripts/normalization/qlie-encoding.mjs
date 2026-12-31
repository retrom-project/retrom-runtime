import {open} from "node:fs/promises";

const compare = (a, b) => Buffer.from(a).compare(Buffer.from(b));
const MAX_QLIE_PROBE_FILES = 32;
const MAX_QLIE_PROBE_BYTES = 64 * 1024;
const QLIE_STATIC_ASSET_EXTS = [
  ".s", ".pack", ".b", ".png", ".bmp", ".jpg", ".jpeg", ".ogv", ".m", ".ogg", ".wav",
  ".ttf", ".otf", ".ttc", ".txt", ".dat",
];
const utf8Fatal = new TextDecoder("utf-8", {fatal: true});
const sjisFatal = new TextDecoder("shift-jis", {fatal: true});
const gbkFatal = new TextDecoder("gb18030", {fatal: true});

function tryDecode(decoder, bytes) {
  try {return decoder.decode(bytes);} catch {return null;}
}
function hasHighByte(bytes) {
  for (let i = 0; i < bytes.length; i++) {if (bytes[i] >= 0x80) {return true;}}
  return false;
}
function hasBinaryControl(bytes) {
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d && b !== 0x0c && b !== 0x1a) {return true;}
  }
  return false;
}
function isUtf16Bom(bytes) {
  return bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff));
}
function isBomlessUtf16Le(bytes, totalSize) {
  if (totalSize < 2 || totalSize % 2 !== 0 || bytes.length < 2) {return false;}
  const sampleLen = Math.min(bytes.length & ~1, 512);
  let hasZero = false, oddAsciiNuls = 0, good = 0;
  for (let i = 0; i < sampleLen; i += 2) {
    const lo = bytes[i], hi = bytes[i + 1], u = lo | (hi << 8);
    if (lo === 0 || hi === 0) {hasZero = true;}
    if (u === 0) {return false;}
    if (hi === 0 && (lo === 9 || lo === 10 || lo === 13 || (lo >= 0x20 && lo <= 0x7e))) {
      oddAsciiNuls++; good++;
    } else if ((u >= 0x00a0 && u <= 0x024f) || (u >= 0x2000 && u <= 0x2bff) ||
        (u >= 0x3000 && u <= 0x33ff) || (u >= 0x4e00 && u <= 0x9fff) ||
        (u >= 0xf900 && u <= 0xfaff) || (u >= 0xfe00 && u <= 0xffef)) {
      good++;
    } else {return false;}
  }
  return hasZero && good > 0 && oddAsciiNuls > 0;
}
function trimAtNul(bytes) {
  const nul = bytes.indexOf(0);
  if (nul < 0) {return bytes;}
  if (nul === 0 && bytes.some(b => b !== 0)) {return null;}
  return bytes.subarray(0, nul);
}
function trimToNewlineIfTruncated(bytes, totalSize) {
  if (bytes.length < totalSize) {
    const nl = bytes.lastIndexOf(0x0a);
    if (nl > 0) {return bytes.subarray(0, nl);}
  }
  return bytes;
}
function isPlausibleUnmarkedUtf8(text) {
  let wide = 0, low = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp >= 0x2000) {wide++;} else if (cp >= 0x80) {low++;}
  }
  return wide > 0 && wide >= low;
}

function scoreSjis(bytes) {
  let score = 0;
  for (let i = 0; i < bytes.length; ) {
    const b1 = bytes[i];
    if (b1 < 0x80) {i++; continue;}
    if (b1 >= 0xa1 && b1 <= 0xdf) {score -= 2; i++; continue;}
    if (((b1 >= 0x81 && b1 <= 0x9f) || (b1 >= 0xe0 && b1 <= 0xfc)) && i + 1 < bytes.length) {
      const b2 = bytes[i + 1];
      if ((b1 === 0x82 && b2 >= 0x9f && b2 <= 0xf1) || (b1 === 0x83 && b2 >= 0x40 && b2 <= 0x96)) {score += 4;}
      else if (b1 === 0x81 && b2 >= 0x40 && b2 <= 0xac) {score += 3;}
      else if ((b1 === 0x82 && b2 >= 0x4f && b2 <= 0x9a) || (b1 >= 0x88 && b1 <= 0x97) || (b1 === 0x98 && b2 <= 0x72)) {score += 2;}
      else if (b1 >= 0xed) {score -= 1;}
      else {score += 1;}
      i += 2;
      continue;
    }
    score -= 4; i++;
  }
  return score;
}
function scoreGbk(bytes) {
  let score = 0;
  for (let i = 0; i < bytes.length; ) {
    const b1 = bytes[i];
    if (b1 < 0x80) {i++; continue;}
    if (b1 >= 0x81 && b1 <= 0xfe && i + 1 < bytes.length) {
      const b2 = bytes[i + 1];
      if (b2 < 0x40 || b2 === 0x7f || b2 === 0xff) {score -= 4;}
      else if (((b1 >= 0xb0 && b1 <= 0xd7) || (b1 >= 0xa1 && b1 <= 0xa3)) && b2 >= 0xa1 && b2 <= 0xfe) {score += 3;}
      else if ((b1 >= 0xa4 && b1 <= 0xa5 && b2 >= 0xa1 && b2 <= 0xf6) || (b1 >= 0xd8 && b1 <= 0xf7 && b2 >= 0xa1 && b2 <= 0xfe)) {score += 2;}
      else if (b1 >= 0xa6 && b1 <= 0xaf && b2 >= 0xa1 && b2 <= 0xfe) {score += 1;}
      i += 2;
      continue;
    }
    score -= 4; i++;
  }
  return score;
}

function isReadableQlieScriptHead(head, totalSize) {
  if (!head || !head.length) {return true;}
  if (isUtf16Bom(head) || isBomlessUtf16Le(head, totalSize)) {return true;}
  const trimmed = trimAtNul(head);
  if (trimmed === null) {return false;}
  const body = trimmed.length >= 3 && trimmed[0] === 0xef && trimmed[1] === 0xbb && trimmed[2] === 0xbf
    ? trimmed.subarray(3) : trimmed;
  if (hasBinaryControl(body)) {return false;}
  const sample = trimToNewlineIfTruncated(body, totalSize);
  if (!hasHighByte(sample)) {return true;}
  if (tryDecode(utf8Fatal, sample) !== null || tryDecode(gbkFatal, sample) !== null ||
      tryDecode(sjisFatal, sample) !== null) {return true;}
  // Mixed CP932 + GBK scripts decode line-by-line cleanly.
  let start = 0;
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0x0a || i === sample.length - 1) {
      const line = sample.subarray(start, i + 1);
      start = i + 1;
      if (hasHighByte(line) && tryDecode(gbkFatal, line) === null && tryDecode(sjisFatal, line) === null) {
        return false;
      }
    }
  }
  return true;
}

function compareQlieScriptPaths(a, b) {
  const aScenario = /(?:^|\/)scenario\//iu.test(a) ? 0 : 1;
  const bScenario = /(?:^|\/)scenario\//iu.test(b) ? 0 : 1;
  return aScenario - bScenario || compare(a, b);
}

/**
 * Reject native-hook-only EVB containers (no QLIE static resource files) or
 * overlays whose `.s` scripts are custom-encrypted/unreadable without a native
 * runtime hook, failing closed so the playable base game stays intact.
 */
export async function hasIncompatibleQlieOverlayPayload(rows, readRowHead) {
  const hasStaticAsset = rows.some(row => {
    const lower = row.name.toLowerCase();
    return QLIE_STATIC_ASSET_EXTS.some(ext => lower.endsWith(ext));
  });
  if (!hasStaticAsset) {return true;}
  const scripts = rows
    .filter(row => row.sizeBytes > 0 && row.name.toLowerCase().endsWith(".s"))
    .sort((a, b) => compareQlieScriptPaths(a.name, b.name));
  if (!scripts.length) {return false;}
  let readable = 0, unreadable = 0;
  for (const row of scripts.slice(0, MAX_QLIE_PROBE_FILES)) {
    const head = await readRowHead(row);
    if (!head) {continue;}
    if (isReadableQlieScriptHead(head, row.sizeBytes)) {readable++;} else {unreadable++;}
  }
  return unreadable > 0 && (readable === 0 || (unreadable >= 2 && unreadable > readable * 4));
}

async function readHead(file) {
  const handle = await open(file.path, "r");
  try {
    const len = Math.min(file.sizeBytes, MAX_QLIE_PROBE_BYTES);
    const buf = Buffer.alloc(len);
    const {bytesRead} = await handle.read(buf, 0, len, 0);
    return buf.subarray(0, bytesRead);
  } finally {await handle.close();}
}

function inspectLegacyScript(sample) {
  let hasWrappedGbk = false, hasStrongGbk = false;
  let cp932Punct = 0, gbkPunct = 0, singleA1DF = 0;
  const allValidSjis = tryDecode(sjisFatal, sample) !== null;
  for (let i = 0; i < sample.length; i++) {
    const b0 = sample[i];
    if (b0 < 0x80) {continue;}
    if ((b0 >= 0x81 && b0 <= 0x9f) || (b0 >= 0xe0 && b0 <= 0xfc)) {
      if (i + 1 >= sample.length) {break;}
      const b1 = sample[++i];
      if (b0 === 0x81 && (b1 === 0x41 || b1 === 0x42 || b1 === 0x75 || b1 === 0x76 || b1 === 0x79 || b1 === 0x7a)) {
        cp932Punct++;
      }
      continue;
    }
    if (b0 >= 0xa1 && b0 <= 0xdf) {
      singleA1DF++;
      if (i + 1 < sample.length) {
        const b1 = sample[i + 1];
        if ((b0 === 0xa1 && (b1 === 0xa3 || b1 === 0xb0 || b1 === 0xb1)) ||
            (b0 === 0xa3 && (b1 === 0xac || b1 === 0xa1 || b1 === 0xbf))) {gbkPunct++;}
      }
    }
  }
  let start = 0;
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] !== 0x0a && i !== sample.length - 1) {continue;}
    const line = sample.subarray(start, i + 1);
    start = i + 1;
    if (!hasHighByte(line)) {continue;}
    let lead = 0;
    while (lead < line.length && (line[lead] === 0x20 || line[lead] === 0x09)) {lead++;}
    let trail = line.length;
    while (trail > lead && (line[trail - 1] === 0x20 || line[trail - 1] === 0x09 ||
        line[trail - 1] === 0x0d || line[trail - 1] === 0x0a)) {trail--;}
    const body = line.subarray(lead, trail);
    if (body.length > 4 && body[0] === 0x81 && body[1] === 0x79 &&
        body[body.length - 2] === 0x81 && body[body.length - 1] === 0x7a) {
      const inner = body.subarray(2, body.length - 2);
      if (hasHighByte(inner) && tryDecode(gbkFatal, inner) !== null &&
          (tryDecode(sjisFatal, inner) === null || scoreGbk(inner) > scoreSjis(inner))) {
        hasWrappedGbk = true;
      }
      continue;
    }
    if (tryDecode(gbkFatal, body) !== null &&
        (tryDecode(sjisFatal, body) === null || scoreGbk(body) - scoreSjis(body) >= 4)) {
      hasStrongGbk = true;
    }
  }
  return {hasWrappedGbk, hasStrongGbk, allValidSjis, cp932Punct, gbkPunct, singleA1DF};
}

/**
 * Detect QLIE overlay script conventions:
 * - UTF-16LE/UTF-8 overlays keep `textEncoding` omitted ("auto") so base CP932 packs stay intact.
 * - Mixed CP932+GBK overlays with CP932 `【...】` speaker wrappers enable `gbkWrappers: true`
 *   while keeping `textEncoding` omitted ("auto") so mixed & base CP932 lines decode cleanly.
 * - Font-remapped pure-CP932 overlays paired with a bundled font pin `textEncoding: "sjis"`.
 */
export async function detectQlieOverlayOptions(writtenFiles, resolvedFontPath, signal) {
  const scripts = writtenFiles
    .filter(file => file?.path && file.sizeBytes > 0 && file.logicalKey.toLowerCase().endsWith(".s"))
    .sort((a, b) => compareQlieScriptPaths(a.logicalKey, b.logicalKey));
  let unicodeFiles = 0, legacyFiles = 0, gbkWrapperFiles = 0;
  let allValidSjis = true, cp932Punct = 0, gbkPunct = 0, singleA1DF = 0;
  for (const file of scripts.slice(0, MAX_QLIE_PROBE_FILES)) {
    signal?.throwIfAborted();
    const head = await readHead(file);
    if (!head.length) {continue;}
    if (isUtf16Bom(head) || isBomlessUtf16Le(head, file.sizeBytes)) {unicodeFiles++; continue;}
    const trimmed = trimAtNul(head);
    if (!trimmed) {continue;}
    if (trimmed.length >= 3 && trimmed[0] === 0xef && trimmed[1] === 0xbb && trimmed[2] === 0xbf) {
      unicodeFiles++; continue;
    }
    const sample = trimToNewlineIfTruncated(trimmed, file.sizeBytes);
    if (!hasHighByte(sample) || hasBinaryControl(sample)) {continue;}
    const u8 = tryDecode(utf8Fatal, sample);
    if (u8 !== null && isPlausibleUnmarkedUtf8(u8)) {unicodeFiles++; continue;}
    legacyFiles++;
    const stats = inspectLegacyScript(sample);
    if (stats.hasWrappedGbk && stats.hasStrongGbk) {gbkWrapperFiles++;}
    allValidSjis = allValidSjis && stats.allValidSjis;
    cp932Punct += stats.cp932Punct;
    gbkPunct += stats.gbkPunct;
    singleA1DF += stats.singleA1DF;
  }
  const gbkWrappers = gbkWrapperFiles > 0 ? true : undefined;
  const textEncoding = !gbkWrappers && unicodeFiles === 0 && resolvedFontPath && legacyFiles > 0 &&
    allValidSjis && cp932Punct >= 4 && gbkPunct === 0 && singleA1DF < cp932Punct ? "sjis" : undefined;
  return {textEncoding, gbkWrappers};
}
