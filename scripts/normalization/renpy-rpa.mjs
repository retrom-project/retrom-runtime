import {createHash} from "node:crypto";
import {createWriteStream} from "node:fs";
import {mkdir, rm} from "node:fs/promises";
import {dirname} from "node:path";
import {deflateSync, inflateSync} from "node:zlib";
import {contentStream, openContent} from "../runtime-host-content.mjs";
import {requireLocator, safePath} from "../runtime-archive-input.mjs";
import {readLocatorRange} from "./artemis-pfs.mjs";
import {EXTRACT_CHUNK_BYTES} from "./media-transcode.mjs";
import {normalizationDestination} from "./output.mjs";

const HEADER_BYTES = 34;
const RPA2_HEADER_BYTES = 25;
const STANDARD_MAGIC = "RPA-3.0 ";
const MAX_INDEX_COMPRESSED = 64 * 1024 * 1024;
const MAX_INDEX_EXPANDED = 64 * 1024 * 1024;
const MAX_INDEX_ENTRIES = 200_000;
const HEADER_RE = /^([\x20-\x7e]{8})([0-9a-fA-F]{16}) ([0-9a-fA-F]{8})\n$/u;
const RPA2_HEADER_RE = /^RPA-2\.0 ([0-9a-fA-F]{16})\n$/u;

function fail(code = "RUNTIME_RENPY_RPA_INVALID") {
  throw new Error(code);
}

function parseSignedBigIntLE(buf) {
  if (!buf.length) {return 0n;}
  let value = 0n;
  for (let i = buf.length - 1; i >= 0; i--) {
    value = (value << 8n) | BigInt(buf[i]);
  }
  if (buf[buf.length - 1] & 0x80) {
    value -= 1n << BigInt(buf.length * 8);
  }
  return value;
}

function encodeSignedBigIntLE(value) {
  if (value === 0n) {return Buffer.alloc(0);}
  const bytes = [];
  let v = value;
  if (v > 0n) {
    while (v > 0n) {bytes.push(Number(v & 0xffn)); v >>= 8n;}
    if (bytes[bytes.length - 1] & 0x80) {bytes.push(0);}
  } else {
    while (v !== -1n) {bytes.push(Number(v & 0xffn)); v >>= 8n;}
    if (!bytes.length || !(bytes[bytes.length - 1] & 0x80)) {bytes.push(0xff);}
  }
  return Buffer.from(bytes);
}

/**
 * Strict, bounded data-only Python pickle decoder (protocols 0-5) for RPA-3.0
 * index tables. Never evaluates callables/globals/reducers.
 */
export function decodeRpaPickle(bytes) {
  const MARK = Symbol("MARK");
  const stack = [];
  const memo = new Map();
  let nextMemo = 0;
  let pos = 0;

  const need = n => {if (pos + n > bytes.length) {fail();}};
  const readU8 = () => {need(1); return bytes[pos++];};
  const readU16 = () => {need(2); const v = bytes.readUInt16LE(pos); pos += 2; return v;};
  const readU32 = () => {need(4); const v = bytes.readUInt32LE(pos); pos += 4; return v;};
  const readI32 = () => {need(4); const v = bytes.readInt32LE(pos); pos += 4; return v;};
  const readU64 = () => {
    need(8);
    const v = bytes.readBigUInt64LE(pos);
    pos += 8;
    if (v > BigInt(bytes.length)) {fail();}
    return Number(v);
  };
  const pop = () => {if (!stack.length) {fail();} return stack.pop();};
  const popMark = () => {
    const idx = stack.lastIndexOf(MARK);
    if (idx < 0) {fail();}
    return stack.splice(idx).slice(1);
  };
  const pushStr = (len, encoding) => {
    need(len);
    const raw = bytes.subarray(pos, pos + len);
    pos += len;
    stack.push(encoding === "bytes" ? Buffer.from(raw) : raw.toString(encoding));
  };

  while (pos < bytes.length) {
    const op = bytes[pos++];
    switch (op) {
    case 0x80: readU8(); break; // PROTO
    case 0x95: need(8); pos += 8; break; // FRAME
    case 0x28: stack.push(MARK); break; // MARK
    case 0x7d: stack.push(new Map()); break; // EMPTY_DICT
    case 0x5d: stack.push([]); break; // EMPTY_LIST
    case 0x29: stack.push([]); break; // EMPTY_TUPLE
    case 0x4e: stack.push(null); break; // NONE
    case 0x94: memo.set(nextMemo++, stack.at(-1)); break; // MEMOIZE
    case 0x71: memo.set(readU8(), stack.at(-1)); break; // BINPUT
    case 0x72: memo.set(readU32(), stack.at(-1)); break; // LONG_BINPUT
    case 0x68: {const k = readU8(); if (!memo.has(k)) {fail();} stack.push(memo.get(k)); break;} // BINGET
    case 0x6a: {const k = readU32(); if (!memo.has(k)) {fail();} stack.push(memo.get(k)); break;} // LONG_BINGET
    case 0x4b: stack.push(BigInt(readU8())); break; // BININT1
    case 0x4d: stack.push(BigInt(readU16())); break; // BININT2
    case 0x4a: stack.push(BigInt(readI32())); break; // BININT
    case 0x8a: {const n = readU8(); need(n); stack.push(parseSignedBigIntLE(bytes.subarray(pos, pos + n))); pos += n; break;} // LONG1
    case 0x8b: {const n = readU32(); need(n); stack.push(parseSignedBigIntLE(bytes.subarray(pos, pos + n))); pos += n; break;} // LONG4
    case 0x8c: pushStr(readU8(), "utf8"); break; // SHORT_BINUNICODE
    case 0x58: pushStr(readU32(), "utf8"); break; // BINUNICODE
    case 0x8d: pushStr(readU64(), "utf8"); break; // BINUNICODE8
    case 0x55: pushStr(readU8(), "latin1"); break; // SHORT_BINSTRING
    case 0x54: pushStr(readU32(), "latin1"); break; // BINSTRING
    case 0x43: pushStr(readU8(), "bytes"); break; // SHORT_BINBYTES
    case 0x42: pushStr(readU32(), "bytes"); break; // BINBYTES
    case 0x8e: pushStr(readU64(), "bytes"); break; // BINBYTES8
    case 0x85: stack.push([pop()]); break; // TUPLE1
    case 0x86: {const b = pop(), a = pop(); stack.push([a, b]); break;} // TUPLE2
    case 0x87: {const c = pop(), b = pop(), a = pop(); stack.push([a, b, c]); break;} // TUPLE3
    case 0x74: stack.push(popMark()); break; // TUPLE
    case 0x61: {const item = pop(), list = stack.at(-1); if (!Array.isArray(list)) {fail();} list.push(item); break;} // APPEND
    case 0x65: {const items = popMark(), list = stack.at(-1); if (!Array.isArray(list)) {fail();} list.push(...items); break;} // APPENDS
    case 0x73: {const val = pop(), key = pop(), dict = stack.at(-1); if (!(dict instanceof Map)) {fail();} dict.set(key, val); break;} // SETITEM
    case 0x75: {
      const items = popMark(), dict = stack.at(-1);
      if (!(dict instanceof Map) || items.length % 2 !== 0) {fail();}
      for (let i = 0; i < items.length; i += 2) {dict.set(items[i], items[i + 1]);}
      break;
    } // SETITEMS
    case 0x2e: // STOP
      if (stack.length !== 1) {fail();}
      return stack[0];
    default:
      fail();
    }
  }
  fail();
}

function encodeInt(out, value) {
  if (value >= 0n && value <= 0xffn) {
    out.push(Buffer.from([0x4b, Number(value)]));
  } else if (value >= 0n && value <= 0xffffn) {
    const b = Buffer.alloc(3); b[0] = 0x4d; b.writeUInt16LE(Number(value), 1); out.push(b);
  } else if (value >= -0x80000000n && value <= 0x7fffffffn) {
    const b = Buffer.alloc(5); b[0] = 0x4a; b.writeInt32LE(Number(value), 1); out.push(b);
  } else {
    const raw = encodeSignedBigIntLE(value);
    if (raw.length > 255) {fail();}
    out.push(Buffer.from([0x8a, raw.length]), raw);
  }
}

function encodeUtf8String(out, text) {
  const buf = Buffer.from(text, "utf8");
  const head = Buffer.alloc(5); head[0] = 0x58; head.writeUInt32LE(buf.length, 1);
  out.push(head, buf);
}

function encodeBytes(out, raw) {
  if (raw.length <= 255) {
    out.push(Buffer.from([0x55, raw.length]), raw);
  } else {
    const head = Buffer.alloc(5); head[0] = 0x54; head.writeUInt32LE(raw.length, 1);
    out.push(head, raw);
  }
}

/** Encode a standard RPA-3.0 index using Python pickle protocol 2 (Py2.7 & Py3 compatible). */
export function encodeRpaPickle(entries) {
  const out = [Buffer.from([0x80, 0x02, 0x7d])]; // PROTO 2, EMPTY_DICT
  for (const [name, rows] of entries) {
    encodeUtf8String(out, name);
    out.push(Buffer.from([0x5d])); // EMPTY_LIST
    for (const [offsetEnc, dlenEnc, prefix] of rows) {
      encodeInt(out, offsetEnc);
      encodeInt(out, dlenEnc);
      encodeBytes(out, prefix);
      out.push(Buffer.from([0x87, 0x61])); // TUPLE3, APPEND
    }
    out.push(Buffer.from([0x73])); // SETITEM
  }
  out.push(Buffer.from([0x2e])); // STOP
  return Buffer.concat(out);
}

function normalizePrefix(value) {
  if (value === undefined || value === null) {return Buffer.alloc(0);}
  if (Buffer.isBuffer(value)) {return value;}
  if (typeof value === "string") {return Buffer.from(value, "latin1");}
  fail();
}

function parseIndexRows(rawMap, key) {
  if (!(rawMap instanceof Map) || rawMap.size === 0 || rawMap.size > MAX_INDEX_ENTRIES) {return null;}
  const entries = [];
  for (const [name, list] of rawMap) {
    if (typeof name !== "string" || !name.length || !Array.isArray(list) || !list.length) {return null;}
    const rows = [];
    for (const tuple of list) {
      if (!Array.isArray(tuple) || (tuple.length !== 2 && tuple.length !== 3)) {return null;}
      const [rawA, rawB, rawPrefix] = tuple;
      if (typeof rawA !== "bigint" || typeof rawB !== "bigint") {return null;}
      rows.push([rawA ^ key, rawB ^ key, normalizePrefix(rawPrefix)]);
    }
    entries.push([name, rows]);
  }
  return entries;
}

function validateOrder(entries, indexOffset, swapped) {
  const spans = [];
  for (const [, rows] of entries) {
    for (const [a, b, prefix] of rows) {
      const offset = swapped ? b : a;
      const dlen = swapped ? a : b;
      const bodyLen = dlen - BigInt(prefix.length);
      if (offset < BigInt(HEADER_BYTES) || dlen < 0n || bodyLen < 0n || offset + bodyLen > indexOffset) {
        return {ok: false, minOffset: indexOffset};
      }
      if (bodyLen > 0n) {spans.push([offset, offset + bodyLen]);}
    }
  }
  spans.sort((x, y) => x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0);
  for (let i = 1; i < spans.length; i++) {
    if (spans[i][0] < spans[i - 1][1]) {return {ok: false, minOffset: indexOffset};}
  }
  return {ok: true, minOffset: spans.length ? spans[0][0] : BigInt(HEADER_BYTES)};
}

async function readZlibPickleIndex(handle, fileSize, headerBytes, indexOffset, signal) {
  if (indexOffset < BigInt(headerBytes) || indexOffset >= fileSize) {return null;}
  const compressedLen = Number(fileSize - indexOffset);
  if (compressedLen < 2 || compressedLen > MAX_INDEX_COMPRESSED) {return null;}
  // Quick check for zlib header before allocating full index buffer
  const zhead = Buffer.alloc(2);
  const zr = await handle.read(zhead, 0, 2, Number(indexOffset));
  if (zr.bytesRead !== 2 || (zhead[0] & 0x0f) !== 8 || ((zhead[0] << 8) | zhead[1]) % 31 !== 0) {return null;}
  const compressed = Buffer.alloc(compressedLen);
  let read = 0;
  while (read < compressedLen) {
    signal?.throwIfAborted();
    const res = await handle.read(compressed, read, compressedLen - read, Number(indexOffset) + read);
    if (!res.bytesRead) {return null;}
    read += res.bytesRead;
  }
  try {
    return decodeRpaPickle(inflateSync(compressed, {maxOutputLength: MAX_INDEX_EXPANDED}));
  } catch {
    return null;
  }
}

async function probeRpaArchive(context, file) {
  if (file.sizeBytes < HEADER_BYTES + 8) {return null;}
  const locator = requireLocator(context, file);
  const handle = await openContent(locator);
  try {
    const headerBuf = Buffer.alloc(HEADER_BYTES);
    const {bytesRead} = await handle.read(headerBuf, 0, HEADER_BYTES, 0);
    if (bytesRead !== HEADER_BYTES) {return null;}
    const match = HEADER_RE.exec(headerBuf.toString("latin1"));
    if (!match) {return null;}
    const [, magic, offsetHex, keyHex] = match;
    const isStandardMagic = magic === STANDARD_MAGIC;
    const isRpaExt = /\.rpa$/iu.test(file.logicalKey);
    const indexOffset = BigInt(`0x${offsetHex}`);
    const key = BigInt(`0x${keyHex}`);
    const parsed = await readZlibPickleIndex(handle, BigInt(file.sizeBytes), HEADER_BYTES, indexOffset, context.signal);
    if (!parsed) {return null;}
    const entries = parseIndexRows(parsed, key);
    if (!entries) {return null;}
    const std = validateOrder(entries, indexOffset, false);
    const swp = validateOrder(entries, indexOffset, true);
    if (!std.ok && !swp.ok) {return null;}
    const swapped = swp.ok && (!std.ok || swp.minOffset < std.minOffset);
    if (isStandardMagic && isRpaExt && !swapped) {return null;}
    const targetKey = isRpaExt ? file.logicalKey : file.logicalKey.replace(/\.[^./]+$/u, "") + ".rpa";
    if (!safePath(targetKey)) {return null;}
    return {file, targetKey, magic, offsetHex: offsetHex.toLowerCase(), keyHex: keyHex.toLowerCase(), indexOffset: Number(indexOffset), key, swapped, entries};
  } finally {
    await handle.close();
  }
}

async function probe(context) {
  const existingFolded = new Set(context.files.map(file => file.logicalKey.toLowerCase()));
  const claimedFolded = new Set();
  const plans = [];
  for (const file of context.files) {
    context.signal?.throwIfAborted();
    if (!/^game\//iu.test(file.logicalKey) || file.logicalKey.split("/").includes(".retrom")) {continue;}
    const info = await probeRpaArchive(context, file);
    if (!info) {continue;}
    const targetFolded = info.targetKey.toLowerCase();
    if (targetFolded !== file.logicalKey.toLowerCase() && (existingFolded.has(targetFolded) || claimedFolded.has(targetFolded))) {
      continue;
    }
    claimedFolded.add(targetFolded);
    plans.push({
      format: "renpy-custom-rpa",
      claims: [file.logicalKey],
      outputs: [info.targetKey],
      rpa: info,
    });
  }
  return plans;
}

async function convert(context, plan) {
  const {file, targetKey, offsetHex, keyHex, indexOffset, key, swapped, entries} = plan.rpa;
  const locator = requireLocator(context, file);
  const reEncoded = entries.map(([name, rows]) => [
    name,
    rows.map(([a, b, prefix]) => {
      const offset = swapped ? b : a;
      const dlen = swapped ? a : b;
      return [offset ^ key, dlen ^ key, prefix];
    }),
  ]);
  const newHeader = Buffer.from(`${STANDARD_MAGIC}${offsetHex} ${keyHex}\n`, "latin1");
  const newIndex = deflateSync(encodeRpaPickle(reEncoded));
  const stream = (async function* () {
    yield newHeader;
    for await (const chunk of contentStream(locator, {start: HEADER_BYTES, length: indexOffset - HEADER_BYTES, signal: context.signal})) {
      yield chunk;
    }
    yield newIndex;
  })();
  const output = await normalizationDestination(context, targetKey, stream);
  return {files: [output], summary: {archiveCount: 1, verifiedEntries: entries.length}};
}

export async function readRpaArchiveIndex(context, file) {
  if (file.sizeBytes < RPA2_HEADER_BYTES + 2) {return null;}
  const locator = requireLocator(context, file);
  const handle = await openContent(locator);
  try {
    const probeLen = Math.min(HEADER_BYTES, file.sizeBytes);
    const headerBuf = Buffer.alloc(probeLen);
    const {bytesRead} = await handle.read(headerBuf, 0, probeLen, 0);
    if (bytesRead < RPA2_HEADER_BYTES) {return null;}
    const headerStr = headerBuf.subarray(0, bytesRead).toString("latin1");
    let headerBytes = HEADER_BYTES;
    let indexOffset = 0n;
    let key = 0n;
    const match3 = bytesRead >= HEADER_BYTES ? HEADER_RE.exec(headerStr.slice(0, HEADER_BYTES)) : null;
    if (match3 && match3[1] === STANDARD_MAGIC) {
      indexOffset = BigInt(`0x${match3[2]}`);
      key = BigInt(`0x${match3[3]}`);
    } else {
      const match2 = RPA2_HEADER_RE.exec(headerStr.slice(0, RPA2_HEADER_BYTES));
      if (!match2) {return null;}
      headerBytes = RPA2_HEADER_BYTES;
      indexOffset = BigInt(`0x${match2[1]}`);
    }
    const parsed = await readZlibPickleIndex(handle, BigInt(file.sizeBytes), headerBytes, indexOffset, context.signal);
    if (!parsed) {return null;}
    const rawEntries = parseIndexRows(parsed, key);
    if (!rawEntries) {return null;}
    const entries = [];
    for (const [name, rows] of rawEntries) {
      const segments = [];
      let totalSize = 0;
      let valid = true;
      for (const [offsetBig, dlenBig, prefix] of rows) {
        const bodyBig = dlenBig - BigInt(prefix.length);
        if (offsetBig < BigInt(headerBytes) || dlenBig < 0n || bodyBig < 0n || offsetBig + bodyBig > indexOffset ||
            offsetBig > BigInt(Number.MAX_SAFE_INTEGER) || dlenBig > BigInt(Number.MAX_SAFE_INTEGER)) {
          valid = false;
          break;
        }
        segments.push({offset: Number(offsetBig), bodyLen: Number(bodyBig), prefix});
        totalSize += Number(dlenBig);
      }
      if (!valid) {return null;}
      entries.push({name, totalSize, segments});
    }
    return {locator, entries};
  } finally {
    await handle.close();
  }
}

export async function readRpaEntryHead(locator, segments, limit, signal) {
  const parts = [];
  let remaining = limit;
  for (const seg of segments) {
    if (remaining <= 0) {break;}
    signal?.throwIfAborted();
    if (seg.prefix.length > 0) {
      const take = Math.min(remaining, seg.prefix.length);
      parts.push(seg.prefix.subarray(0, take));
      remaining -= take;
    }
    if (remaining > 0 && seg.bodyLen > 0) {
      const take = Math.min(remaining, seg.bodyLen);
      parts.push(await readLocatorRange(locator, seg.offset, take));
      remaining -= take;
    }
  }
  return Buffer.concat(parts);
}

export async function extractRpaEntryToFile(locator, segments, destPath, signal) {
  await mkdir(dirname(destPath), {recursive: true});
  const writer = createWriteStream(destPath, {flags: "wx", mode: 0o600});
  const hasher = createHash("sha256");
  let sizeBytes = 0;
  const writeChunk = async chunk => {
    if (!chunk.length) {return;}
    hasher.update(chunk);
    sizeBytes += chunk.length;
    if (!writer.write(chunk)) {
      await new Promise((resolve, reject) => {
        writer.once("drain", resolve);
        writer.once("error", reject);
      });
    }
  };
  try {
    for (const seg of segments) {
      signal?.throwIfAborted();
      if (seg.prefix.length > 0) {await writeChunk(seg.prefix);}
      let pos = 0;
      while (pos < seg.bodyLen) {
        signal?.throwIfAborted();
        const take = Math.min(EXTRACT_CHUNK_BYTES, seg.bodyLen - pos);
        const chunk = await readLocatorRange(locator, seg.offset + pos, take);
        if (chunk.length !== take) {throw new Error("RUNTIME_RENPY_RPA_INVALID");}
        await writeChunk(chunk);
        pos += chunk.length;
      }
    }
    await new Promise((resolve, reject) => writer.end(err => err ? reject(err) : resolve()));
    return {sizeBytes, sha256: hasher.digest("hex")};
  } catch (err) {
    writer.destroy();
    await rm(destPath, {force: true});
    throw err;
  }
}

export const renpyCustomRpa = Object.freeze({
  id: "renpy-custom-rpa",
  version: 1,
  phase: "container",
  priority: 100,
  platforms: ["renpy"],
  formats: ["renpy-custom-rpa"],
  probe,
  convert,
});
