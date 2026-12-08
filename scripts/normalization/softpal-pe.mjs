import {zstdDecompressSync} from "node:zlib";
import {safePath} from "../runtime-archive-input.mjs";
import {enigmaLayout} from "./enigma-pe.mjs";
import {readEnigma} from "./enigma-codec.mjs";
import {parseJsonTextMap, requireSoftpalPatch, softpalLimits} from "./softpal-codec.mjs";

const maxRsrcNodes = 1024, maxRdataScan = 4 * 1024 * 1024, maxImports = 512;

function extractStrings(bytes) {
  const strings = [];
  for (let i = 0; i < bytes.length;) {
    if (bytes[i] >= 0x20 && bytes[i] <= 0x7e) {
      let end = i;
      while (end < bytes.length && bytes[end] >= 0x20 && bytes[end] <= 0x7e && end - i < 256) {end++;}
      if (end - i >= 4 && end < bytes.length && bytes[end] === 0) {
        strings.push(bytes.subarray(i, end).toString("ascii"));
      }
      i = end + 1;
    } else {i++;}
  }
  for (let align = 0; align < 2; align++) {
    for (let i = align; i + 8 <= bytes.length;) {
      if (bytes[i] >= 0x20 && bytes[i] <= 0x7e && bytes[i + 1] === 0 &&
          !(i > 0 && bytes[i - 1] >= 0x20 && bytes[i - 1] <= 0x7e)) {
        let end = i;
        while (end + 1 < bytes.length && bytes[end] >= 0x20 && bytes[end] <= 0x7e && bytes[end + 1] === 0 && end - i < 512) {end += 2;}
        if (end - i >= 8 && end + 1 < bytes.length && bytes[end] === 0 && bytes[end + 1] === 0) {
          strings.push(bytes.subarray(i, end).toString("utf16le"));
        }
        i = end + 2;
      } else {i += 2;}
    }
  }
  return strings;
}

async function readPeImports(handle, sizeBytes, pe, signal) {
  const dir = pe.directory(1), imports = new Set();
  if (!dir?.rva || !dir.size) {return imports;}
  const descLen = Math.min(dir.size, maxImports * 20), descAt = pe.fromRva(dir.rva, descLen);
  if (descAt < 0) {return imports;}
  const descs = await readEnigma(handle, sizeBytes, descAt, descLen, signal);
  const thunkSize = pe.is64 ? 8 : 4;
  for (let off = 0; off + 20 <= descs.length; off += 20) {
    const iltRva = descs.readUInt32LE(off) || descs.readUInt32LE(off + 16);
    const nameRva = descs.readUInt32LE(off + 12);
    if (!iltRva && !nameRva) {break;}
    if (nameRva) {
      const nAt = pe.fromRva(nameRva, 1);
      if (nAt >= 0) {
        const raw = await readEnigma(handle, sizeBytes, nAt, Math.min(128, sizeBytes - nAt), signal);
        const nul = raw.indexOf(0);
        if (nul > 0) {imports.add(raw.subarray(0, nul).toString("latin1"));}
      }
    }
    const tAt = iltRva ? pe.fromRva(iltRva, thunkSize) : -1;
    if (tAt < 0) {continue;}
    const chunk = await readEnigma(handle, sizeBytes, tAt, Math.min(4096, sizeBytes - tAt), signal);
    for (let pos = 0; pos + thunkSize <= chunk.length && imports.size < maxImports; pos += thunkSize) {
      let rva;
      if (pe.is64) {
        const value = chunk.readBigUInt64LE(pos);
        if (value === 0n) {break;}
        if (value & 0x8000000000000000n) {continue;}
        rva = Number(value & 0xffffffffn);
      } else {
        const value = chunk.readUInt32LE(pos);
        if (value === 0) {break;}
        if (value & 0x80000000) {continue;}
        rva = value;
      }
      const fAt = pe.fromRva(rva + 2, 1);
      if (fAt < 0) {continue;}
      const raw = await readEnigma(handle, sizeBytes, fAt, Math.min(128, sizeBytes - fAt), signal);
      const nul = raw.indexOf(0);
      if (nul > 0) {imports.add(raw.subarray(0, nul).toString("latin1"));}
    }
  }
  return imports;
}

async function collectRcdataLeaves(handle, sizeBytes, pe, signal) {
  const dir = pe.directory(2), leaves = [];
  if (!dir?.rva || !dir.size) {return leaves;}
  const baseAt = pe.fromRva(dir.rva, 16);
  if (baseAt < 0) {return leaves;}
  const rsrcSection = pe.sections.findLast(s => dir.rva >= s.rva && dir.rva < s.rva + s.virtual);
  if (!rsrcSection) {return leaves;}
  const maxRel = rsrcSection.length - (dir.rva - rsrcSection.rva);
  let visited = 0;

  async function readNode(rel) {
    if (rel < 0 || rel + 16 > maxRel || ++visited > maxRsrcNodes) {return null;}
    const head = await readEnigma(handle, sizeBytes, baseAt + rel, 16, signal);
    const named = head.readUInt16LE(12), byId = head.readUInt16LE(14), count = named + byId;
    if (count > 256 || rel + 16 + count * 8 > maxRel) {return null;}
    const entries = await readEnigma(handle, sizeBytes, baseAt + rel + 16, count * 8, signal);
    const rows = [];
    for (let i = 0; i < count; i++) {
      rows.push({id: entries.readUInt32LE(i * 8), value: entries.readUInt32LE(i * 8 + 4)});
    }
    return rows;
  }

  const root = await readNode(0);
  if (!root) {return leaves;}
  const rcType = root.find(row => row.id === 10 && (row.value & 0x80000000));
  if (!rcType) {return leaves;}
  const nameRows = await readNode(rcType.value & 0x7fffffff);
  if (!nameRows) {return leaves;}
  for (const nameRow of nameRows) {
    if (!(nameRow.value & 0x80000000)) {continue;}
    const langRows = await readNode(nameRow.value & 0x7fffffff);
    if (!langRows) {continue;}
    for (const langRow of langRows) {
      if (langRow.value & 0x80000000) {continue;}
      const dataRel = langRow.value;
      if (dataRel + 16 > maxRel) {continue;}
      const desc = await readEnigma(handle, sizeBytes, baseAt + dataRel, 16, signal);
      const dataRva = desc.readUInt32LE(0), dataSize = desc.readUInt32LE(4);
      const dataAt = pe.fromRva(dataRva, dataSize);
      if (dataAt < 0 || dataSize === 0 || dataSize > softpalLimits.rcdata) {continue;}
      leaves.push({id: nameRow.id, lang: langRow.id, offset: dataAt, size: dataSize});
    }
  }
  return leaves;
}

/** Statically inspect a PE32/PE32+ image for `RT_RCDATA` leaves, imports, and `.rdata` strings. */
export async function inspectPeModule(handle, sizeBytes, signal) {
  let pe;
  try {pe = await enigmaLayout(handle, sizeBytes, signal);} catch {return null;}
  if (!pe) {return null;}
  const rcdata = await collectRcdataLeaves(handle, sizeBytes, pe, signal);
  const imports = await readPeImports(handle, sizeBytes, pe, signal);
  const rsrcRva = pe.directory(2)?.rva ?? -1;
  const strings = [];
  let scanned = 0;
  for (const sec of pe.sections) {
    const isReadOnlyData = (sec.flags & 0x40000040) === 0x40000040 && !(sec.flags & 0xa0000000);
    if (!isReadOnlyData || sec.rva === rsrcRva || sec.length === 0) {continue;}
    const take = Math.min(sec.length, maxRdataScan - scanned);
    if (take <= 0) {break;}
    scanned += take;
    const raw = await readEnigma(handle, sizeBytes, sec.raw, take, signal);
    strings.push(...extractStrings(raw));
  }
  return {pe, rcdata, imports, strings};
}

/** Extract `.rdata` strings from an in-memory PE buffer (for virtual DLLs inside MoleBox/EVB). */
export function extractPeBufferStrings(bytes) {
  if (bytes.length < 64 || bytes.toString("ascii", 0, 2) !== "MZ") {return [];}
  const nt = bytes.readUInt32LE(60);
  if (nt < 64 || nt + 24 > bytes.length || bytes.readUInt32LE(nt) !== 0x4550) {return [];}
  const count = bytes.readUInt16LE(nt + 6), opt = bytes.readUInt16LE(nt + 20);
  if (!count || count > 96 || nt + 24 + opt + count * 40 > bytes.length) {return [];}
  const strings = [];
  let scanned = 0;
  for (let i = 0; i < count; i++) {
    const at = nt + 24 + opt + i * 40, raw = bytes.readUInt32LE(at + 20), len = bytes.readUInt32LE(at + 16);
    const flags = bytes.readUInt32LE(at + 36);
    const isReadOnlyData = (flags & 0x40000040) === 0x40000040 && !(flags & 0xa0000000);
    if (!isReadOnlyData || !len || raw + len > bytes.length) {continue;}
    const take = Math.min(len, maxRdataScan - scanned);
    if (take <= 0) {break;}
    scanned += take;
    strings.push(...extractStrings(bytes.subarray(raw, raw + take)));
  }
  return strings;
}

/** Probe a PE `RT_RCDATA` leaf for an `RPCK` v1 (zstd / raw) resource pack. */
export async function probeRpckLeaf(handle, sizeBytes, leaf, signal) {
  if (leaf.size < 12) {return null;}
  const head = await readEnigma(handle, sizeBytes, leaf.offset, 12, signal);
  if (head.toString("latin1", 0, 4) !== "RPCK") {return null;}
  const version = head.readUInt32LE(4), count = head.readUInt32LE(8);
  requireSoftpalPatch(version === 1 && count > 0 && count <= softpalLimits.entries, "RUNTIME_SOFTPAL_PATCH_UNSUPPORTED");
  const tableBytes = count * 12;
  requireSoftpalPatch(12 + tableBytes <= leaf.size);
  const table = await readEnigma(handle, sizeBytes, leaf.offset + 12, tableBytes, signal);
  const rawEntries = [];
  let minNameOff = leaf.size, maxNameOff = 0;
  for (let i = 0; i < count; i++) {
    const nameOff = table.readUInt32LE(i * 12), flags = table.readUInt32LE(i * 12 + 4), dataOff = table.readUInt32LE(i * 12 + 8);
    requireSoftpalPatch((flags === 0 || flags === 3) && nameOff >= 12 + tableBytes && nameOff < leaf.size &&
      dataOff >= 12 + tableBytes && dataOff <= leaf.size, "RUNTIME_SOFTPAL_PATCH_UNSUPPORTED");
    minNameOff = Math.min(minNameOff, nameOff);
    maxNameOff = Math.max(maxNameOff, nameOff);
    rawEntries.push({nameOff, flags, dataOff});
  }
  const namesEnd = Math.min(leaf.size, maxNameOff + 241);
  requireSoftpalPatch(namesEnd > minNameOff && namesEnd - minNameOff <= Math.min(4 * 1024 * 1024, count * 256),
    "RUNTIME_SOFTPAL_PATCH_LIMIT");
  const namesBuf = await readEnigma(handle, sizeBytes, leaf.offset + minNameOff, namesEnd - minNameOff, signal);
  const entries = [], seen = new Set();
  for (let i = 0; i < count; i++) {
    const {nameOff, flags, dataOff} = rawEntries[i];
    const rel = nameOff - minNameOff, nul = namesBuf.indexOf(0, rel);
    requireSoftpalPatch(nul > rel && nul - rel <= 240);
    const name = namesBuf.subarray(rel, nul).toString("utf8").replace(/\\/gu, "/");
    requireSoftpalPatch(safePath(name) && !seen.has(name.toUpperCase()));
    seen.add(name.toUpperCase());
    const nextOff = i + 1 < count ? rawEntries[i + 1].dataOff : leaf.size;
    requireSoftpalPatch(nextOff >= dataOff);
    entries.push({name, flags, offset: leaf.offset + dataOff, packedSize: nextOff - dataOff});
  }
  return {leaf, entries};
}

/** Decode one entry from a verified `RPCK` v1 pack (raw or zstd). */
export async function decodeRpckEntry(handle, sizeBytes, entry, signal) {
  const raw = await readEnigma(handle, sizeBytes, entry.offset, entry.packedSize, signal);
  if (entry.flags === 0) {return raw;}
  requireSoftpalPatch(entry.flags === 3 && raw.length >= 8);
  const expected = raw.readUInt32LE(0);
  requireSoftpalPatch(expected <= softpalLimits.rcdata, "RUNTIME_SOFTPAL_PATCH_LIMIT");
  if (expected === 0) {return Buffer.alloc(0);}
  let out;
  try {out = zstdDecompressSync(raw.subarray(4), {maxOutputLength: expected});}
  catch {requireSoftpalPatch(false);}
  requireSoftpalPatch(out.length === expected);
  return out;
}

const utf8Strict = new TextDecoder("utf-8", {fatal: true});

/** Probe a PE `RT_RCDATA` leaf for a UTF-8 JSON `TEXT.DAT` record-ID map. */
export async function probeJsonRcdataLeaf(handle, sizeBytes, leaf, baseIndex, signal) {
  if (!baseIndex || leaf.size < 2 || leaf.size > softpalLimits.textOverride) {return null;}
  const prefix = await readEnigma(handle, sizeBytes, leaf.offset, Math.min(32, leaf.size), signal);
  const start = prefix.length >= 3 && prefix[0] === 0xef && prefix[1] === 0xbb && prefix[2] === 0xbf ? 3 : 0;
  let pos = start;
  while (pos < prefix.length && (prefix[pos] === 0x20 || prefix[pos] === 0x09 || prefix[pos] === 0x0d || prefix[pos] === 0x0a)) {pos++;}
  if (pos >= prefix.length || prefix[pos] !== 0x7b) {return null;}
  const payload = await readEnigma(handle, sizeBytes, leaf.offset, leaf.size, signal);
  let parsed;
  try {
    const body = payload.length >= 3 && payload[0] === 0xef && payload[1] === 0xbb && payload[2] === 0xbf ? payload.subarray(3) : payload;
    parsed = JSON.parse(utf8Strict.decode(body));
  } catch {return null;}
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {return null;}
  const keys = Object.keys(parsed);
  if (!keys.length || !keys.some(key => /^(?:0|[1-9]\d*)$/u.test(key))) {return null;}
  return parseJsonTextMap(payload, baseIndex);
}

const fontMagics = [Buffer.from([0, 1, 0, 0]), Buffer.from("OTTO"), Buffer.from("true"), Buffer.from("ttcf")];

export function isFontHeader(bytes) {
  return bytes.length >= 4 && fontMagics.some(magic => bytes.subarray(0, 4).equals(magic));
}

/** Statically discover companion font and localized movie redirects referenced in a patch DLL's `.rdata`. */
export function discoverDllCompanions(peInfo, files) {
  const byLower = new Map(files.map(file => [file.logicalKey.toLowerCase(), file]));
  let fontFile = null;
  const importsFontApi = [...peInfo.imports].some(name => /^AddFontResource/iu.test(name));
  if (importsFontApi) {
    for (const value of peInfo.strings) {
      if (!/^[a-z0-9._-]+\.(?:ttf|otf|ttc)$/iu.test(value)) {continue;}
      const found = byLower.get(value.toLowerCase());
      if (found) {fontFile = found; break;}
    }
  }
  const movies = [], seenTargets = new Set();
  const movieStrings = peInfo.strings.filter(value => /^[a-z0-9._-]+\.(?:wmv|mpg|avi)$/iu.test(value));
  for (let i = 0; i < movieStrings.length; i++) {
    const base = movieStrings[i], dot = base.lastIndexOf(".");
    const stem = base.slice(0, dot).toLowerCase(), ext = base.slice(dot).toLowerCase();
    for (let j = 0; j < movieStrings.length; j++) {
      if (i === j) {continue;}
      const alt = movieStrings[j], altLower = alt.toLowerCase();
      if (!altLower.startsWith(stem + "_") || !altLower.endsWith(ext)) {continue;}
      const sourceFile = byLower.get("movie/" + altLower) ?? byLower.get(altLower);
      if (!sourceFile) {continue;}
      const targetPath = sourceFile.logicalKey.includes("/") ? "movie/" + base : base;
      if (seenTargets.has(targetPath.toLowerCase())) {continue;}
      seenTargets.add(targetPath.toLowerCase());
      movies.push({sourceFile, targetPath});
    }
  }
  return {fontFile, movies};
}
