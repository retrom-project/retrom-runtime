import {createHash} from "node:crypto";
import {openContent} from "../runtime-host-content.mjs";
import {requireLocator} from "../runtime-archive-input.mjs";

const utf8Fatal = new TextDecoder("utf-8", {fatal: true});
const shiftJis = new TextDecoder("shift-jis");
const gbk = new TextDecoder("gbk");
const MAX_INDEX_BYTES = 64 * 1024 * 1024;
const CHUNK_BYTES = 4 * 1024 * 1024;

export function normalizeArtemisKey(raw) {
  let key = String(raw ?? "").replace(/\\/g, "/").replace(/^\/+/, "");
  while (key.startsWith("./")) {key = key.slice(2);}
  return key.replace(/\/+/g, "/").toLowerCase();
}

function decodeName(bytes) {
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) {end--;}
  const slice = end === bytes.length ? bytes : bytes.subarray(0, end);
  try {return utf8Fatal.decode(slice);} catch {
    const sjis = shiftJis.decode(slice);
    if (!sjis.includes("\ufffd")) {return sjis;}
    const alt = gbk.decode(slice);
    return alt.includes("\ufffd") ? sjis : alt;
  }
}

function parseMagic(header) {
  if (header.length < 7 || header[0] !== 0x70 || header[1] !== 0x66) {return null;}
  if (header[2] === 0x38) {return "pf8";}
  if (header[2] === 0x36) {return "pf6";}
  if (header[2] === 0x32) {return "pf2";}
  return null;
}

function classifyArchive(path) {
  const norm = path.replace(/\\/g, "/");
  if (norm.includes("/")) {return null;}
  const lower = norm.toLowerCase();
  if (lower.endsWith(".pfs")) {return {kind: "base", stem: lower.slice(0, -4), suffix: -1, path};}
  const match = lower.match(/^(.+)\.pfs\.(\d+)$/);
  return match ? {kind: "numbered", stem: match[1], suffix: Number.parseInt(match[2], 10), path} : null;
}

export async function readLocatorRange(locator, offset, length) {
  if (length <= 0 || offset >= locator.sizeBytes) {return Buffer.alloc(0);}
  const take = Math.min(length, locator.sizeBytes - offset);
  const handle = await openContent(locator);
  try {
    const out = Buffer.alloc(take);
    let pos = 0;
    while (pos < take) {
      const {bytesRead} = await handle.read(out, pos, Math.min(CHUNK_BYTES, take - pos), locator.offset + offset + pos);
      if (!bytesRead) {break;}
      pos += bytesRead;
    }
    return pos === take ? out : out.subarray(0, pos);
  } finally {await handle.close();}
}

export async function readPfsSegments(segments, offset, length, key = null, keyOffset = 0) {
  if (length <= 0) {return Buffer.alloc(0);}
  const out = Buffer.alloc(length);
  let written = 0, cur = offset;
  while (written < length) {
    const seg = segments.find(candidate => cur >= candidate.start && cur < candidate.end);
    if (!seg) {break;}
    const take = Math.min(length - written, seg.end - cur);
    const chunk = await readLocatorRange(seg.locator, cur - seg.start, take);
    chunk.copy(out, written);
    written += chunk.length; cur += chunk.length;
    if (chunk.length < take) {break;}
  }
  const data = written === length ? out : out.subarray(0, written);
  if (key) {
    for (let i = 0; i < data.length; i++) {data[i] ^= key[(keyOffset + i) % key.length];}
  }
  return data;
}

function parseIndex(indexBytes, magic) {
  if (indexBytes.length < 4) {throw new Error("ARTEMIS_PFS_INDEX_TRUNCATED");}
  const count = indexBytes.readUInt32LE(0);
  let pos = 4;
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (pos + 4 > indexBytes.length) {throw new Error("ARTEMIS_PFS_INDEX_TRUNCATED");}
    const nameLen = indexBytes.readUInt32LE(pos); pos += 4;
    if (pos + nameLen + 12 > indexBytes.length) {throw new Error("ARTEMIS_PFS_INDEX_TRUNCATED");}
    const name = decodeName(indexBytes.subarray(pos, pos + nameLen));
    pos += nameLen + 4;
    const offset = indexBytes.readUInt32LE(pos);
    const size = indexBytes.readUInt32LE(pos + 4);
    pos += 8;
    entries.push({name, offset, size});
  }
  const key = magic === "pf8" ? createHash("sha1").update(indexBytes).digest() : null;
  return {entries, key};
}

export async function scanArtemisVfs(context) {
  const bases = [], numbered = [], loose = [];
  for (const file of context.files) {
    const info = classifyArchive(file.logicalKey);
    if (!info) {loose.push(file);}
    else if (info.kind === "base") {bases.push({...info, file, locator: requireLocator(context, file)});}
    else {numbered.push({...info, file, locator: requireLocator(context, file)});}
  }
  const patches = [], splitsByStem = new Map();
  for (const item of numbered) {
    context.signal?.throwIfAborted();
    const header = item.file.sizeBytes >= 7 ? await readLocatorRange(item.locator, 0, 7) : Buffer.alloc(0);
    const magic = parseMagic(header);
    if (magic) {patches.push({...item, magic, header});}
    else {const list = splitsByStem.get(item.stem) ?? []; list.push(item); splitsByStem.set(item.stem, list);}
  }
  bases.sort((a, b) => a.path.toLowerCase().localeCompare(b.path.toLowerCase()));
  patches.sort((a, b) => (a.suffix - b.suffix) || a.path.toLowerCase().localeCompare(b.path.toLowerCase()));
  const entries = new Map();
  const mount = async (segments, header, magic, isOverlay) => {
    const indexSize = header.readUInt32LE(3), totalSize = segments[segments.length - 1].end;
    if (indexSize < 4 || indexSize > MAX_INDEX_BYTES || 7 + indexSize > totalSize) {return;}
    const indexBytes = await readPfsSegments(segments, 7, indexSize);
    const {entries: parsed, key} = parseIndex(indexBytes, magic);
    for (const entry of parsed) {
      if (entry.offset + entry.size > totalSize) {continue;}
      const normKey = normalizeArtemisKey(entry.name);
      if (!normKey) {continue;}
      if (isOverlay && entry.size === 0 && entries.has(normKey)) {entries.delete(normKey); continue;}
      entries.set(normKey, {kind: "pfs", key: normKey, segments, offset: entry.offset, size: entry.size, xorKey: key,
        sourceKeys: segments.map(segment => segment.logicalKey)});
    }
  };
  for (const base of bases) {
    context.signal?.throwIfAborted();
    if (base.file.sizeBytes < 7) {continue;}
    const header = await readLocatorRange(base.locator, 0, 7), magic = parseMagic(header);
    if (!magic) {continue;}
    const segments = [{logicalKey: base.path, locator: base.locator, start: 0, end: base.file.sizeBytes}];
    let expected = 0, total = base.file.sizeBytes;
    for (const part of (splitsByStem.get(base.stem) ?? []).sort((a, b) => a.suffix - b.suffix)) {
      if (part.suffix !== expected) {break;}
      segments.push({logicalKey: part.path, locator: part.locator, start: total, end: total + part.file.sizeBytes});
      total += part.file.sizeBytes; expected++;
    }
    await mount(segments, header, magic, false);
  }
  for (const patch of patches) {
    context.signal?.throwIfAborted();
    await mount([{logicalKey: patch.path, locator: patch.locator, start: 0, end: patch.file.sizeBytes}], patch.header, patch.magic, true);
  }
  for (const file of loose) {
    const normKey = normalizeArtemisKey(file.logicalKey);
    if (!normKey) {continue;}
    if (file.sizeBytes === 0 && entries.has(normKey)) {entries.delete(normKey); continue;}
    entries.set(normKey, {kind: "loose", key: normKey, file, locator: requireLocator(context, file), size: file.sizeBytes, sourceKeys: [file.logicalKey]});
  }
  return entries;
}
