import {openContent, readContent} from "../runtime-host-content.mjs";
import {requireLocator} from "../runtime-archive-input.mjs";

export const softpalLimits = Object.freeze({
  image: 256 * 1024 * 1024,
  rcdata: 128 * 1024 * 1024,
  textOverride: 64 * 1024 * 1024,
  textDat: 64 * 1024 * 1024,
  entries: 10_000,
  overrideEntries: 2_000_000,
  tree: 4 * 1024 ** 3,
});

export function requireSoftpalPatch(value, code = "RUNTIME_SOFTPAL_PATCH_INVALID") {
  if (!value) {throw new Error(code);}
}

async function readExactRange(handle, sizeBytes, offset, length, signal) {
  signal?.throwIfAborted();
  requireSoftpalPatch(Number.isSafeInteger(offset) && Number.isSafeInteger(length) &&
    offset >= 0 && length >= 0 && offset <= sizeBytes && length <= sizeBytes - offset);
  const out = Buffer.alloc(length);
  for (let at = 0; at < length;) {
    signal?.throwIfAborted();
    const {bytesRead} = await handle.read(out, at, length - at, offset + at);
    requireSoftpalPatch(bytesRead > 0);
    at += bytesRead;
  }
  return out;
}

/** Decrypt a SoftPAL `$`-prefixed PAC v2 / encrypted table payload in place on a copy. */
export function decryptPalDollar(bytes) {
  if (!bytes.length || bytes[0] !== 0x24) {return Buffer.from(bytes);}
  requireSoftpalPatch(bytes.length >= 16);
  const out = Buffer.from(bytes), aligned = (out.length - 16) & ~3;
  let rot = 4;
  for (let off = 16; off < 16 + aligned; off += 4) {
    const shift = rot & 7;
    out[off] = ((out[off] << shift) | (out[off] >>> (8 - shift))) & 0xff;
    rot = (rot + 1) >>> 0;
    const value = (out.readUInt32LE(off) ^ 0x084df873 ^ 0xff987dee) >>> 0;
    out.writeUInt32LE(value, off);
  }
  return out;
}

/** Normalize a loose SoftPAL TEXT.DAT to plaintext while preserving every byte offset. */
export function normalizeLooseTextDat(bytes) {
  requireSoftpalPatch(bytes.length >= 20);
  const magic = bytes.subarray(0, 12).toString("latin1");
  requireSoftpalPatch(magic === "$TEXT_LIST__" || magic === "_TEXT_LIST__");
  if (magic === "_TEXT_LIST__" || bytes.readUInt32LE(16) <= 1) {return Buffer.from(bytes);}
  const decrypted = decryptPalDollar(bytes);
  requireSoftpalPatch(decrypted.readUInt32LE(16) <= 1);
  return decrypted;
}

function scoreDecodedText(decoder, bytes) {
  let errors = 0, kana = 0, wide = 0;
  for (const ch of decoder.decode(bytes)) {
    const code = ch.codePointAt(0);
    if (code === 0xfffd) {errors++;}
    else if (code >= 0x80) {
      wide++;
      if (code >= 0x3040 && code <= 0x30ff) {kana++;}
    }
  }
  return {errors, kana, wide};
}

/** Detect the byte encoding (`utf8`, `gbk`, or `sjis`) of a plaintext SoftPAL `TEXT.DAT` table. */
export function detectTextDatEncoding(bytes) {
  requireSoftpalPatch(bytes.length >= 16);
  const magic = bytes.subarray(0, 12).toString("latin1");
  requireSoftpalPatch(magic === "$TEXT_LIST__" || magic === "_TEXT_LIST__");
  let nonAsciiRecords = 0, utf8Valid = 0, utf8Errors = 0;
  let gbkErrors = 0, sjisErrors = 0, sjisKana = 0, sjisWide = 0;
  const utf8Lossy = new TextDecoder("utf-8");
  for (let pos = 16; pos + 4 < bytes.length;) {
    const nul = bytes.indexOf(0, pos + 4);
    if (nul < 0) {break;}
    const text = bytes.subarray(pos + 4, nul);
    pos = nul + 1;
    if (!text.some(byte => byte >= 0x80)) {continue;}
    nonAsciiRecords++;
    try {
      utf8Strict.decode(text);
      utf8Valid++;
    } catch {
      utf8Errors += scoreDecodedText(utf8Lossy, text).errors;
    }
    const gbk = scoreDecodedText(gbkDecoder, text);
    const sjis = scoreDecodedText(sjisDecoder, text);
    gbkErrors += gbk.errors;
    sjisErrors += sjis.errors;
    sjisKana += sjis.kana;
    sjisWide += sjis.wide;
  }
  if (nonAsciiRecords === 0) {return "utf8";}
  if (utf8Valid === nonAsciiRecords ||
      (utf8Valid * 10 >= nonAsciiRecords * 9 && utf8Errors < gbkErrors && utf8Errors < sjisErrors)) {
    return "utf8";
  }
  // Most Shift_JIS byte pairs are also valid GBK, so Japanese text is recognized by its kana share.
  if (sjisErrors <= gbkErrors && sjisKana * 20 >= sjisWide) {return "sjis";}
  return gbkErrors <= sjisErrors ? "gbk" : "sjis";
}

/** Read one named member from a SoftPAL PAC v1 or PAC v2 archive without buffering the full archive. */
export async function readPacMember(handle, sizeBytes, memberName, signal) {
  if (sizeBytes < 0x3fe) {return null;}
  const probeLen = Math.min(sizeBytes, 0x804);
  const head = await readExactRange(handle, sizeBytes, 0, probeLen, signal);
  const isV2 = head.subarray(0, 4).toString("latin1") === "PAC ";
  let recordBase, totalRecords = 0;
  if (isV2) {
    if (probeLen < 0x804) {return null;}
    recordBase = 0x804;
    for (let i = 0; i < 255; i++) {
      const first = head.readUInt32LE(0x0c + i * 8), count = head.readUInt32LE(0x0c + i * 8 + 4);
      if (count > 0) {totalRecords = Math.max(totalRecords, first + count);}
    }
  } else {
    recordBase = 0x3fe;
    for (let i = 0; i < 255; i++) {
      const first = head.readUInt16LE(0x02 + i * 4), count = head.readUInt16LE(0x02 + i * 4 + 2);
      if (count > 0) {totalRecords = Math.max(totalRecords, first + count);}
    }
  }
  const tableBytes = totalRecords * 40;
  if (totalRecords === 0 || tableBytes > 32 * 1024 * 1024 || recordBase + tableBytes > sizeBytes) {return null;}
  const table = await readExactRange(handle, sizeBytes, recordBase, tableBytes, signal);
  const target = memberName.toUpperCase();
  for (let i = 0; i < totalRecords; i++) {
    const off = i * 40, nul = table.indexOf(0, off);
    const nameEnd = nul >= 0 && nul < off + 32 ? nul : off + 32;
    const name = table.subarray(off, nameEnd).toString("latin1").toUpperCase();
    if (name !== target) {continue;}
    const len = table.readUInt32LE(off + 32), dataOff = table.readUInt32LE(off + 36);
    requireSoftpalPatch(len <= softpalLimits.textDat && dataOff <= sizeBytes && len <= sizeBytes - dataOff);
    const bytes = await readExactRange(handle, sizeBytes, dataOff, len, signal);
    return {bytes, legacyV1: !isV2};
  }
  return null;
}

/** Index record IDs and non-ASCII raw bytes from the base game's TEXT.DAT (`data.pac` or loose `data/TEXT.DAT`). */
export function indexTextDatBytes(bytes) {
  requireSoftpalPatch(bytes.length >= 16);
  const magic = bytes.subarray(0, 12).toString("latin1");
  requireSoftpalPatch(magic === "$TEXT_LIST__" || magic === "_TEXT_LIST__");
  const ids = new Set(), byId = new Map(), rawNonAscii = new Set();
  let pos = 16, sequential = 0;
  while (pos + 4 < bytes.length) {
    const id = bytes.readUInt32LE(pos);
    const nul = bytes.indexOf(0, pos + 4);
    if (nul < 0) {break;}
    const raw = bytes.subarray(pos + 4, nul);
    ids.add(id);
    if (raw.some(b => b >= 0x80)) {
      const copy = Buffer.from(raw);
      if (!byId.has(id)) {byId.set(id, copy);}
      rawNonAscii.add(copy.toString("hex"));
    }
    if (id === sequential) {sequential++;}
    pos = nul + 1;
  }
  return {ids, sequentialCount: sequential, byId, rawNonAscii};
}

/**
 * Build UTF-8 `(recordId, text)` overrides for a GBK-translated overlay `TEXT.DAT`
 * so untranslated Shift-JIS UI/tooltip strings and GBK dialogue both render cleanly
 * under `textEncoding: "utf8"`. Returns `null` for non-GBK tables or tables with
 * duplicate record IDs (which fall back to raw `TEXT.DAT` decoding).
 */
export function buildGbkTextDatOverrides(plainBytes, baseIndex = null) {
  requireSoftpalPatch(plainBytes.length >= 16);
  const magic = plainBytes.subarray(0, 12).toString("latin1");
  requireSoftpalPatch(magic === "$TEXT_LIST__" || magic === "_TEXT_LIST__");
  if (detectTextDatEncoding(plainBytes) !== "gbk") {return null;}
  const seenIds = new Set(), entries = [];
  for (let pos = 16; pos + 4 < plainBytes.length;) {
    const id = plainBytes.readUInt32LE(pos);
    const nul = plainBytes.indexOf(0, pos + 4);
    if (nul < 0) {break;}
    const raw = plainBytes.subarray(pos + 4, nul);
    pos = nul + 1;
    if (seenIds.has(id)) {return null;}
    seenIds.add(id);
    if (!raw.some(b => b >= 0x80)) {continue;}
    const baseRec = baseIndex?.byId?.get(id);
    const isUntranslatedBase = Boolean((baseRec && baseRec.equals(raw)) ||
      baseIndex?.rawNonAscii?.has(raw.toString("hex")));
    const text = (isUntranslatedBase || isPureSjisKana(raw))
      ? sjisDecoder.decode(raw)
      : gbkDecoder.decode(raw);
    entries.push([id, text]);
  }
  return entries.length > 0 && entries.length <= softpalLimits.overrideEntries ? entries : null;
}

export async function readBaseTextDatIndex(context) {
  if (context.cache?.has("softpal-base-text-index")) {return context.cache.get("softpal-base-text-index");}
  let result = null;
  const dataPac = context.files.find(file => file.logicalKey.toLowerCase() === "data.pac");
  if (dataPac) {
    const locator = requireLocator(context, dataPac), handle = await openContent(locator);
    try {
      const member = await readPacMember(handle, locator.sizeBytes, "TEXT.DAT", context.signal);
      if (member) {
        const plain = member.legacyV1 ? member.bytes : decryptPalDollar(member.bytes);
        result = indexTextDatBytes(plain);
      }
    } finally {await handle.close();}
  } else {
    const loose = context.files.find(file => {
      const lower = file.logicalKey.toLowerCase();
      return lower === "data/text.dat" || lower === "text.dat";
    });
    if (loose && loose.sizeBytes <= softpalLimits.textDat) {
      const bytes = await readContent(requireLocator(context, loose));
      result = indexTextDatBytes(normalizeLooseTextDat(bytes));
    }
  }
  context.cache?.set("softpal-base-text-index", result);
  return result;
}

/** Read the base game's ARCHIVE.DAT paths (lowercase) to avoid misidentifying base dirs as patch dirs. */
export async function readBaseArchivePaths(context) {
  if (context.cache?.has("softpal-base-archive-paths")) {return context.cache.get("softpal-base-archive-paths");}
  const paths = new Set(["data", "movie", "save", ".retrom"]);
  let raw = null;
  const dataPac = context.files.find(file => file.logicalKey.toLowerCase() === "data.pac");
  if (dataPac) {
    const locator = requireLocator(context, dataPac), handle = await openContent(locator);
    try {
      const member = await readPacMember(handle, locator.sizeBytes, "ARCHIVE.DAT", context.signal);
      if (member) {raw = member.bytes;}
    } finally {await handle.close();}
  }
  if (!raw) {
    const loose = context.files.find(file => {
      const lower = file.logicalKey.toLowerCase();
      return lower === "archive.dat" || lower === "data/archive.dat";
    });
    if (loose && loose.sizeBytes <= 65536) {raw = await readContent(requireLocator(context, loose));}
  }
  if (raw) {
    for (const token of raw.toString("latin1").split(/[|,\r\n\0]+/u)) {
      const head = token.trim().replace(/\\/gu, "/").split("/")[0]?.toLowerCase();
      if (head) {paths.add(head);}
    }
  }
  context.cache?.set("softpal-base-archive-paths", paths);
  return paths;
}

/** Encode sorted `(recordId, utf8String)` overrides into the strict `PALTXOV1` binary format. */
export function encodeTextOverrideBin(entries) {
  requireSoftpalPatch(entries.length > 0 && entries.length <= softpalLimits.overrideEntries, "RUNTIME_SOFTPAL_PATCH_LIMIT");
  const sorted = [...entries].sort((a, b) => a[0] - b[0]);
  const encoded = [];
  let totalBytes = 12, previousId = -1;
  for (const [id, text] of sorted) {
    requireSoftpalPatch(Number.isSafeInteger(id) && id >= 0 && id <= 0xffffffff && id !== previousId && typeof text === "string");
    previousId = id;
    const utf8 = Buffer.from(text, "utf8");
    requireSoftpalPatch(utf8.length <= 1_048_576, "RUNTIME_SOFTPAL_PATCH_LIMIT");
    totalBytes += 8 + utf8.length;
    requireSoftpalPatch(totalBytes <= softpalLimits.textOverride, "RUNTIME_SOFTPAL_PATCH_LIMIT");
    encoded.push([id, utf8]);
  }
  const out = Buffer.allocUnsafe(totalBytes);
  out.write("PALTXOV1", 0, "ascii");
  out.writeUInt32LE(encoded.length, 8);
  let pos = 12;
  for (const [id, utf8] of encoded) {
    out.writeUInt32LE(id, pos);
    out.writeUInt32LE(utf8.length, pos + 4);
    utf8.copy(out, pos + 8);
    pos += 8 + utf8.length;
  }
  return out;
}

/** Validate a Shift-JIS-indexed 2-byte LE codepage mapping table (`CHS.TBL`). */
export function validateCodepageTable(bytes) {
  requireSoftpalPatch(bytes.length > 0 && bytes.length % 2 === 0 && bytes.length <= 131_072);
  return bytes;
}

const gbkDecoder = new TextDecoder("gbk");
const gbkStrict = new TextDecoder("gbk", {fatal: true});
const sjisDecoder = new TextDecoder("shift_jis");
const sjisStrict = new TextDecoder("shift_jis", {fatal: true});
const utf8Strict = new TextDecoder("utf-8", {fatal: true});

const isSjisLead = byte => (byte >= 0x81 && byte <= 0x9f) || (byte >= 0xe0 && byte <= 0xfc);

/** Decode bytes using a validated `CHS.TBL` table (direct Shift-JIS code -> GBK, `< 0x0100` & unmapped stay Shift-JIS). */
export function decodeChsTableBytes(bytes, tblBytes) {
  validateCodepageTable(tblBytes);
  const entryCount = tblBytes.length / 2;
  let out = "";
  for (let i = 0; i < bytes.length;) {
    const b1 = bytes[i];
    if (b1 < 0x80) {out += String.fromCharCode(b1); i++; continue;}
    if (b1 >= 0xa1 && b1 <= 0xdf) {out += sjisDecoder.decode(bytes.subarray(i, i + 1)); i++; continue;}
    if (i + 1 < bytes.length && isSjisLead(b1)) {
      const b2 = bytes[i + 1], code = (b1 << 8) | b2;
      const mapped = code < entryCount ? tblBytes.readUInt16LE(code * 2) : 0;
      if (mapped >= 0x0100) {
        try {
          out += gbkStrict.decode(Uint8Array.of(mapped >>> 8, mapped & 0xff));
          i += 2; continue;
        } catch { /* fall through to Shift-JIS */ }
      }
      out += sjisDecoder.decode(bytes.subarray(i, i + 2));
      i += 2; continue;
    }
    out += sjisDecoder.decode(bytes.subarray(i, i + 1));
    i++;
  }
  return out;
}

function isPureSjisKana(bytes) {
  let sawKana = false;
  for (let i = 0; i < bytes.length;) {
    const b1 = bytes[i];
    if (b1 < 0x80) {i++; continue;}
    if (i + 1 >= bytes.length) {return false;}
    const b2 = bytes[i + 1];
    const isKana = (b1 === 0x82 && b2 >= 0x9f && b2 <= 0xf1) ||
      (b1 === 0x83 && b2 >= 0x40 && b2 <= 0x96 && b2 !== 0x7f);
    const isPunct = b1 === 0x81 && ((b2 >= 0x40 && b2 <= 0x7e) || (b2 >= 0x80 && b2 <= 0xac));
    if (!isKana && !isPunct) {return false;}
    if (isKana) {sawKana = true;}
    i += 2;
  }
  return sawKana;
}

function decodeMixedCsvField(field) {
  if (!field.some(v => v >= 0x80)) {return field.toString("ascii");}
  if (isPureSjisKana(field)) {return sjisDecoder.decode(field);}
  try {return gbkStrict.decode(field);}
  catch {
    try {return sjisStrict.decode(field);}
    catch {return gbkDecoder.decode(field);}
  }
}

function decodeUnquotedCsvSegment(segment) {
  if (!segment.some(v => v >= 0x80)) {return segment.toString("ascii");}
  let out = "", start = 0;
  for (let i = 0; i < segment.length; i++) {
    if (segment[i] === 0x2c) {
      out += decodeMixedCsvField(segment.subarray(start, i)) + ",";
      start = i + 1;
    }
  }
  if (start < segment.length) {out += decodeMixedCsvField(segment.subarray(start));}
  return out;
}

function decodeMixedCsvLine(lineBytes) {
  let out = "", inQuote = false, tokenStart = 0;
  for (let i = 0; i < lineBytes.length; i++) {
    const b = lineBytes[i];
    if (!inQuote && b === 0x2f && i + 1 < lineBytes.length && lineBytes[i + 1] === 0x2f) {
      out += decodeUnquotedCsvSegment(lineBytes.subarray(tokenStart, i));
      out += sjisDecoder.decode(lineBytes.subarray(i));
      return out;
    }
    if (b === 0x22) {
      if (!inQuote) {
        out += decodeUnquotedCsvSegment(lineBytes.subarray(tokenStart, i)) + '"';
        inQuote = true; tokenStart = i + 1;
      } else if (i + 1 < lineBytes.length && lineBytes[i + 1] === 0x22) {
        i++;
      } else {
        out += decodeMixedCsvField(lineBytes.subarray(tokenStart, i)) + '"';
        inQuote = false; tokenStart = i + 1;
      }
    }
  }
  if (tokenStart < lineBytes.length) {
    out += inQuote ? decodeMixedCsvField(lineBytes.subarray(tokenStart)) : decodeUnquotedCsvSegment(lineBytes.subarray(tokenStart));
  }
  return out;
}

/** Transcode an overlay CSV (either `CHS.TBL`-encoded or mixed GBK + Shift-JIS) to UTF-8. */
export function transcodeCsvToUtf8(bytes, tblBytes = null) {
  if (tblBytes) {return Buffer.from(decodeChsTableBytes(bytes, tblBytes), "utf8");}
  if (!bytes.some(v => v >= 0x80)) {return Buffer.from(bytes);}
  try {utf8Strict.decode(bytes); return Buffer.from(bytes);} catch { /* transcode non-UTF-8 CSV below */ }
  const lines = [];
  for (let start = 0; start < bytes.length;) {
    const nl = bytes.indexOf(0x0a, start), end = nl >= 0 ? nl + 1 : bytes.length;
    lines.push(decodeMixedCsvLine(bytes.subarray(start, end)));
    start = end;
  }
  return Buffer.from(lines.join(""), "utf8");
}

/** Rewrite an overlay `ARCHIVE.DAT`, stripping `<patchDir>\` prefixes and dropping bare `<patchDir>`. */
export function rewriteOverlayArchiveDat(bytes, patchDirName) {
  const dirLower = patchDirName.toLowerCase();
  const text = sjisDecoder.decode(bytes).replace(/\0+$/u, "");
  const profiles = text.split(",").map(profile => {
    const seen = new Set(), items = [];
    for (const rawEntry of profile.split("|")) {
      const trimmed = rawEntry.trim().replace(/^[/\\]+|[/\\]+$/gu, "");
      if (!trimmed) {continue;}
      const posixEntry = trimmed.replace(/\\/gu, "/");
      const lower = posixEntry.toLowerCase();
      let rewritten = trimmed;
      if (lower === dirLower) {continue;}
      if (lower.startsWith(dirLower + "/")) {rewritten = posixEntry.slice(dirLower.length + 1).replace(/\//gu, "\\");}
      if (!rewritten || seen.has(rewritten.toLowerCase())) {continue;}
      seen.add(rewritten.toLowerCase());
      items.push(rewritten);
    }
    return items.join("|");
  }).filter(Boolean);
  requireSoftpalPatch(profiles.length > 0);
  return Buffer.from(profiles.join(",\r\n") + "\r\n", "ascii");
}

/** Parse a Longinus hook INI (`UTF-16LE` or `UTF-8`/`GBK`) for `ARCHIVE.DAT` dir and `CHS.TBL` path. */
export function parseLonginusIni(bytes) {
  let text;
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    text = new TextDecoder("utf-16le").decode(bytes.subarray(2));
  } else if (bytes.length >= 4 && bytes[1] === 0 && bytes[3] === 0) {
    text = new TextDecoder("utf-16le").decode(bytes);
  } else {
    try {text = utf8Strict.decode(bytes);} catch {text = gbkDecoder.decode(bytes);}
  }
  const sections = new Map();
  let current = "";
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(";") || line.startsWith("#")) {continue;}
    if (line.startsWith("[") && line.endsWith("]")) {
      current = line.slice(1, -1).trim().toLowerCase();
      if (!sections.has(current)) {sections.set(current, new Map());}
      continue;
    }
    const eq = line.indexOf("=");
    if (eq < 0) {continue;}
    const key = line.slice(0, eq).trim(), value = line.slice(eq + 1).trim();
    if (!sections.has(current)) {sections.set(current, new Map());}
    sections.get(current).set(key.toLowerCase(), value);
  }
  const extractArchiveDir = rawPath => {
    if (!rawPath) {return null;}
    const normalized = rawPath.replace(/\\/gu, "/").replace(/^\/+/u, "");
    const slash = normalized.indexOf("/");
    return slash > 0 && normalized.slice(slash + 1).toLowerCase() === "archive.dat" ? normalized.slice(0, slash) : null;
  };
  let archiveDir = null;
  const createFile = sections.get("createfilea");
  if (createFile) {
    for (const [key, value] of createFile) {
      const numbered = /^oldfilename(\d+)$/u.exec(key);
      if (numbered && /(?:^|[\\/])archive\.dat$/iu.test(value)) {
        archiveDir = extractArchiveDir(createFile.get(`newfilename${numbered[1]}`)) ?? archiveDir;
      } else if (/(?:^|[\\/])archive\.dat$/iu.test(key)) {
        archiveDir = extractArchiveDir(value) ?? archiveDir;
      }
    }
  }
  const settings = sections.get("settings");
  const glyph = sections.get("getglyphoutline");
  const glyphEnabled = settings?.get("getglyphoutline") !== "0" && glyph?.get("tbl_mapped") !== "0";
  const rawTbl = glyph?.get("tbl")?.trim() ?? "";
  const tblName = glyphEnabled && rawTbl ? rawTbl : null;
  return archiveDir ? {archiveDir, tblName} : null;
}

/** Parse a UTF-8 JSON object mapping decimal `TEXT.DAT` record IDs to translated strings. */
export function parseJsonTextMap(bytes, baseIndex) {
  requireSoftpalPatch(baseIndex && bytes.length >= 2 && bytes.length <= softpalLimits.textOverride);
  const body = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
  let parsed;
  try {parsed = JSON.parse(utf8Strict.decode(body));} catch {requireSoftpalPatch(false);}
  requireSoftpalPatch(typeof parsed === "object" && parsed !== null && !Array.isArray(parsed));
  const entries = [];
  for (const [key, value] of Object.entries(parsed)) {
    requireSoftpalPatch(/^(?:0|[1-9]\d*)$/u.test(key) && typeof value === "string");
    const id = Number(key);
    requireSoftpalPatch(baseIndex.ids.has(id));
    entries.push([id, value]);
  }
  requireSoftpalPatch(entries.length > 0);
  return entries;
}

/** Parse a line-indexed GBK/UTF-8 text override file (`tarns.txt`) matched to sequential `TEXT.DAT` records. */
export function parseLineIndexedTextMap(bytes, baseIndex) {
  requireSoftpalPatch(baseIndex && baseIndex.sequentialCount > 0 && bytes.length > 0 && bytes.length <= softpalLimits.textOverride);
  let text;
  try {
    const body = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
    text = utf8Strict.decode(body);
  } catch {
    text = gbkDecoder.decode(bytes);
  }
  const lines = text.replace(/\r?\n$/u, "").split(/\r?\n/u);
  if (lines.length !== baseIndex.sequentialCount) {return null;}
  return lines.map((line, index) => [index, line]);
}
