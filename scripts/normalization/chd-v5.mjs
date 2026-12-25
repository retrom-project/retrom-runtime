import {createHash} from "node:crypto";
import {open} from "node:fs/promises";
import {constants as zlibConstants, zstdCompressSync, zstdDecompressSync} from "node:zlib";

export const CHD_MAGIC = "MComprHD";
export const CHD_V5_HEADER_SIZE = 124;
export const CHD_METADATA_HEADER_SIZE = 16;
export const CHD_MDFLAGS_CHECKSUM = 0x01;
export const CHD_CODEC_ZSTD = 0x7a737464; // 'zstd'
export const DVD_METADATA_TAG = 0x44564420; // 'DVD '
export const CDROM_TRACK_METADATA2_TAG = 0x43485432; // 'CHT2'

export const COMPRESSION_TYPE_0 = 0;
export const COMPRESSION_NONE = 4;
export const COMPRESSION_SELF = 5;
const COMPRESSION_RLE_SMALL = 7;
const COMPRESSION_RLE_LARGE = 8;
const COMPRESSION_SELF_0 = 9;
const COMPRESSION_SELF_1 = 10;

const MAX_UINT48 = 0xffffffffffffn;
const HUFFMAN_CODES = 16;
const HUFFMAN_MAX_BITS = 8;
const WRITE_BUFFER_BYTES = 1024 * 1024;
const MAX_HUNK_BYTES = 524288;
const MAX_HUNKS = 4_500_000;

const CRC16_TABLE = (() => {
  const table = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
    table[i] = crc;
  }
  return table;
})();

export function crc16Update(crc, bytes) {
  let state = crc & 0xffff;
  for (let i = 0; i < bytes.length; i++) {
    state = ((state << 8) ^ CRC16_TABLE[((state >>> 8) ^ bytes[i]) & 0xff]) & 0xffff;
  }
  return state;
}

export function crc16(bytes) {
  return crc16Update(0xffff, bytes);
}

export function writeUInt48BE(buf, offset, value) {
  if (value < 0n || value > MAX_UINT48) {throw new Error("RUNTIME_CHD_OFFSET_LIMIT");}
  buf[offset] = Number((value >> 40n) & 0xffn);
  buf[offset + 1] = Number((value >> 32n) & 0xffn);
  buf[offset + 2] = Number((value >> 24n) & 0xffn);
  buf[offset + 3] = Number((value >> 16n) & 0xffn);
  buf[offset + 4] = Number((value >> 8n) & 0xffn);
  buf[offset + 5] = Number(value & 0xffn);
}

export function readUInt48BE(buf, offset) {
  return (BigInt(buf[offset]) << 40n) | (BigInt(buf[offset + 1]) << 32n) |
    (BigInt(buf[offset + 2]) << 24n) | (BigInt(buf[offset + 3]) << 16n) |
    (BigInt(buf[offset + 4]) << 8n) | BigInt(buf[offset + 5]);
}

function bitsForValue(value) {
  let bits = 0;
  let current = value >>> 0;
  while (current > 0) {
    current >>>= 1;
    bits++;
  }
  return bits;
}

class BitWriter {
  constructor() {
    this.chunks = [];
    this.buf = Buffer.allocUnsafe(65536);
    this.pos = 0;
    this.acc = 0;
    this.accBits = 0;
  }

  emitByte(byte) {
    if (this.pos === this.buf.length) {
      this.chunks.push(this.buf);
      this.buf = Buffer.allocUnsafe(65536);
      this.pos = 0;
    }
    this.buf[this.pos++] = byte;
  }

  write(value, count) {
    if (count === 0) {return;}
    if (count > 16) {
      const high = count - 16;
      this.write(value >>> 16, high);
      this.write(value & 0xffff, 16);
      return;
    }
    const mask = (1 << count) - 1;
    this.acc = ((this.acc << count) | (value & mask)) >>> 0;
    this.accBits += count;
    while (this.accBits >= 8) {
      this.accBits -= 8;
      this.emitByte((this.acc >>> this.accBits) & 0xff);
    }
    this.acc &= (1 << this.accBits) - 1;
  }

  flush() {
    if (this.accBits > 0) {
      this.emitByte((this.acc << (8 - this.accBits)) & 0xff);
      this.acc = 0;
      this.accBits = 0;
    }
    if (!this.chunks.length) {return Buffer.from(this.buf.subarray(0, this.pos));}
    this.chunks.push(this.buf.subarray(0, this.pos));
    return Buffer.concat(this.chunks);
  }
}

class BitReader {
  constructor(bytes) {
    this.bytes = bytes;
    this.offset = 0;
    this.buffer = 0;
    this.bits = 0;
  }

  peek(count) {
    if (count === 0) {return 0;}
    if (count > this.bits) {
      while (this.bits <= 24) {
        if (this.offset < this.bytes.length) {
          this.buffer = (this.buffer | (this.bytes[this.offset] << (24 - this.bits))) >>> 0;
        }
        this.offset++;
        this.bits += 8;
      }
    }
    return this.buffer >>> (32 - count);
  }

  remove(count) {
    this.buffer = (this.buffer << count) >>> 0;
    this.bits -= count;
  }

  read(count) {
    const result = this.peek(count);
    this.remove(count);
    return result;
  }

  overflow() {
    return (this.offset - Math.trunc(this.bits / 8)) > this.bytes.length;
  }

  clone() {
    const copy = new BitReader(this.bytes);
    copy.offset = this.offset;
    copy.buffer = this.buffer;
    copy.bits = this.bits;
    return copy;
  }
}

function buildScaledHuffmanLengths(histogram, totalCount, scaledTotal) {
  const nodes = [];
  for (let code = 0; code < HUFFMAN_CODES; code++) {
    if (histogram[code] > 0) {
      const weight = Math.max(1, Math.floor((histogram[code] * scaledTotal) / totalCount));
      nodes.push({code, weight, parent: null});
    }
  }
  const leaves = nodes.slice();
  nodes.sort((a, b) => b.weight - a.weight || a.code - b.code);
  while (nodes.length > 1) {
    const node1 = nodes.pop();
    const node0 = nodes.pop();
    const parent = {code: -1, weight: node0.weight + node1.weight, parent: null};
    node0.parent = parent;
    node1.parent = parent;
    let insertAt = nodes.length;
    for (let i = 0; i < nodes.length; i++) {
      if (parent.weight > nodes[i].weight) {insertAt = i; break;}
    }
    nodes.splice(insertAt, 0, parent);
  }
  const lengths = new Uint8Array(HUFFMAN_CODES);
  let maxDepth = 0;
  for (const leaf of leaves) {
    let depth = 0;
    for (let cursor = leaf; cursor.parent !== null; cursor = cursor.parent) {depth++;}
    lengths[leaf.code] = depth || 1;
    if (lengths[leaf.code] > maxDepth) {maxDepth = lengths[leaf.code];}
  }
  return {lengths, maxDepth};
}

function assignLibchdrCanonicalCodes(lengths) {
  const bithisto = new Uint32Array(33);
  for (let code = 0; code < HUFFMAN_CODES; code++) {
    if (lengths[code] > HUFFMAN_MAX_BITS) {throw new Error("RUNTIME_CHD_HUFFMAN_INVALID");}
    bithisto[lengths[code]]++;
  }
  let curstart = 0;
  for (let codelen = 32; codelen > 0; codelen--) {
    const sum = curstart + bithisto[codelen];
    const nextstart = sum >>> 1;
    if (codelen !== 1 && nextstart * 2 !== sum) {throw new Error("RUNTIME_CHD_HUFFMAN_INVALID");}
    bithisto[codelen] = curstart;
    curstart = nextstart;
  }
  const codes = new Uint16Array(HUFFMAN_CODES);
  for (let code = 0; code < HUFFMAN_CODES; code++) {
    if (lengths[code] > 0) {codes[code] = bithisto[lengths[code]]++;}
  }
  return codes;
}

function buildHuffmanEncoder(histogram) {
  let totalCount = 0;
  let activeCount = 0;
  let singleCode = 0;
  for (let code = 0; code < HUFFMAN_CODES; code++) {
    if (histogram[code] > 0) {
      totalCount += histogram[code];
      activeCount++;
      singleCode = code;
    }
  }
  if (!activeCount) {throw new Error("RUNTIME_CHD_HUFFMAN_INVALID");}
  const lengths = new Uint8Array(HUFFMAN_CODES);
  if (activeCount === 1) {
    lengths[singleCode] = 1;
    return {lengths, codes: assignLibchdrCanonicalCodes(lengths)};
  }
  let lower = 0;
  let upper = totalCount * 2;
  let best = buildScaledHuffmanLengths(histogram, totalCount, 0).lengths;
  while (true) {
    const current = Math.floor((lower + upper) / 2);
    const attempt = buildScaledHuffmanLengths(histogram, totalCount, current);
    if (attempt.maxDepth <= HUFFMAN_MAX_BITS) {
      best = attempt.lengths;
      lower = current;
      if (current === totalCount || upper - lower <= 1) {break;}
    } else {
      upper = current;
    }
  }
  return {lengths: best, codes: assignLibchdrCanonicalCodes(best)};
}

function exportTreeRle(writer, lengths) {
  for (let code = 0; code < HUFFMAN_CODES; code++) {
    const len = lengths[code];
    if (len === 1) {
      writer.write(1, 4);
      writer.write(1, 4);
    } else {
      writer.write(len, 4);
    }
  }
}

function importTreeRle(reader) {
  const lengths = new Uint8Array(HUFFMAN_CODES);
  for (let curnode = 0; curnode < HUFFMAN_CODES;) {
    const nodebits = reader.read(4);
    if (nodebits !== 1) {
      lengths[curnode++] = nodebits;
    } else {
      const next = reader.read(4);
      if (next === 1) {
        lengths[curnode++] = 1;
      } else {
        const rep = reader.read(4) + 3;
        if (curnode + rep > HUFFMAN_CODES) {throw new Error("RUNTIME_CHD_MAP_INVALID");}
        for (let i = 0; i < rep; i++) {lengths[curnode++] = next;}
      }
    }
  }
  if (reader.overflow()) {throw new Error("RUNTIME_CHD_MAP_INVALID");}
  const codes = assignLibchdrCanonicalCodes(lengths);
  const lookup = new Uint16Array(1 << HUFFMAN_MAX_BITS);
  for (let code = 0; code < HUFFMAN_CODES; code++) {
    const bits = lengths[code];
    if (!bits) {continue;}
    const shift = HUFFMAN_MAX_BITS - bits;
    const start = codes[code] << shift;
    const end = (codes[code] + 1) << shift;
    const packed = (code << 5) | bits;
    lookup.fill(packed, start, end);
  }
  return lookup;
}

function huffmanDecodeOne(lookup, reader) {
  const entry = lookup[reader.peek(HUFFMAN_MAX_BITS)];
  reader.remove(entry & 0x1f);
  return entry >>> 5;
}

/**
 * Compute CHD v5 rawmap CRC-16 and encode the compressed V5 map using BigInt
 * 48-bit file offsets so >4 GiB DVD9 images never lose offset precision.
 */
export function encodeChdV5Map({hunkCount, hunkBytes, firstOffset, compTypes, lengthsOrRefs, crcs}) {
  if (!Number.isSafeInteger(hunkCount) || hunkCount < 1 || hunkCount > MAX_HUNKS ||
      !Number.isSafeInteger(hunkBytes) || hunkBytes < 1 || hunkBytes > MAX_HUNK_BYTES ||
      typeof firstOffset !== "bigint" || firstOffset < BigInt(CHD_V5_HEADER_SIZE) || firstOffset > MAX_UINT48) {
    throw new Error("RUNTIME_CHD_MAP_INVALID");
  }
  let mapCrc = 0xffff;
  let curOffset = firstOffset;
  const rawEntry = Buffer.allocUnsafe(12);
  const rle = new Uint8Array(hunkCount);
  const histogram = new Uint32Array(HUFFMAN_CODES);
  let rleLen = 0;
  let lastSelf = 0;
  let maxSelf = 0;
  let maxCompLen = 0;
  let lastComp = 0;
  let runCount = 0;

  const pushSym = sym => {
    rle[rleLen++] = sym;
    histogram[sym]++;
  };

  for (let h = 0; h < hunkCount; h++) {
    const comp = compTypes[h];
    let rawLen = 0;
    let rawOff = curOffset;
    let rawCrc = 0;
    let promoted = comp;

    if (comp === COMPRESSION_TYPE_0) {
      rawLen = lengthsOrRefs[h];
      rawCrc = crcs[h];
      curOffset += BigInt(rawLen);
      if (rawLen > maxCompLen) {maxCompLen = rawLen;}
    } else if (comp === COMPRESSION_NONE) {
      rawLen = hunkBytes;
      rawCrc = crcs[h];
      curOffset += BigInt(hunkBytes);
    } else if (comp === COMPRESSION_SELF) {
      const ref = lengthsOrRefs[h];
      rawOff = BigInt(ref);
      if (ref === lastSelf) {promoted = COMPRESSION_SELF_0;}
      else if (ref === lastSelf + 1) {promoted = COMPRESSION_SELF_1;}
      else if (ref > maxSelf) {maxSelf = ref;}
      lastSelf = ref;
    } else {
      throw new Error("RUNTIME_CHD_MAP_INVALID");
    }

    rawEntry[0] = comp;
    rawEntry[1] = (rawLen >>> 16) & 0xff;
    rawEntry[2] = (rawLen >>> 8) & 0xff;
    rawEntry[3] = rawLen & 0xff;
    writeUInt48BE(rawEntry, 4, rawOff);
    rawEntry[10] = (rawCrc >>> 8) & 0xff;
    rawEntry[11] = rawCrc & 0xff;
    mapCrc = crc16Update(mapCrc, rawEntry);

    if (promoted === lastComp) {runCount++;}
    if (promoted !== lastComp || h === hunkCount - 1) {
      while (runCount > 0) {
        if (runCount < 3) {
          pushSym(lastComp);
          runCount--;
        } else if (runCount <= 18) {
          pushSym(COMPRESSION_RLE_SMALL);
          pushSym(runCount - 3);
          runCount = 0;
        } else {
          const take = Math.min(runCount, 3 + 16 + 255);
          pushSym(COMPRESSION_RLE_LARGE);
          pushSym((take - 19) >>> 4);
          pushSym((take - 19) & 15);
          runCount -= take;
        }
      }
      if (promoted !== lastComp) {
        lastComp = promoted;
        pushSym(promoted);
      }
    }
  }

  const lengthBits = bitsForValue(maxCompLen);
  const selfBits = bitsForValue(maxSelf);
  const {lengths, codes} = buildHuffmanEncoder(histogram);
  const writer = new BitWriter();
  exportTreeRle(writer, lengths);
  for (let i = 0; i < rleLen; i++) {
    const sym = rle[i];
    writer.write(codes[sym], lengths[sym]);
  }

  let decComp = 0;
  let decRep = 0;
  let rleIdx = 0;
  for (let h = 0; h < hunkCount; h++) {
    if (decRep === 0) {
      const sym = rle[rleIdx++];
      if (sym === COMPRESSION_RLE_SMALL) {decRep = 2 + rle[rleIdx++];}
      else if (sym === COMPRESSION_RLE_LARGE) {decRep = 18 + (rle[rleIdx++] << 4) + rle[rleIdx++];}
      else {decComp = sym;}
    } else {
      decRep--;
    }
    if (decComp === COMPRESSION_TYPE_0) {
      writer.write(lengthsOrRefs[h], lengthBits);
      writer.write(crcs[h], 16);
    } else if (decComp === COMPRESSION_NONE) {
      writer.write(crcs[h], 16);
    } else if (decComp === COMPRESSION_SELF) {
      writer.write(lengthsOrRefs[h], selfBits);
    }
  }

  const payload = writer.flush();
  const header = Buffer.alloc(16);
  header.writeUInt32BE(payload.length, 0);
  writeUInt48BE(header, 4, firstOffset);
  header.writeUInt16BE(mapCrc, 10);
  header[12] = lengthBits;
  header[13] = selfBits;
  header[14] = 0;
  header[15] = 0;
  return {bytes: Buffer.concat([header, payload]), mapCrc, lengthBits, selfBits, endOffset: curOffset};
}

/**
 * Parse a V5 compressed map header and Huffman compression-type stream once so
 * callers can either decode the full map (with CRC verification) or look up a
 * handful of target hunks without allocating an object array for all hunks.
 */
export function prepareChdV5CompressedMap(mapBytes, hunkCount) {
  if (mapBytes.length < 16) {throw new Error("RUNTIME_CHD_MAP_INVALID");}
  const payloadLength = mapBytes.readUInt32BE(0);
  const firstOffset = readUInt48BE(mapBytes, 4);
  const expectedCrc = mapBytes.readUInt16BE(10);
  const lengthBits = mapBytes[12];
  const selfBits = mapBytes[13];
  const parentBits = mapBytes[14];
  if (16 + payloadLength > mapBytes.length) {throw new Error("RUNTIME_CHD_MAP_INVALID");}

  const reader = new BitReader(mapBytes.subarray(16, 16 + payloadLength));
  const lookup = importTreeRle(reader);
  const rawComp = new Uint8Array(hunkCount);
  let repCount = 0;
  let lastComp = 0;
  for (let h = 0; h < hunkCount; h++) {
    if (repCount > 0) {
      rawComp[h] = lastComp;
      repCount--;
    } else {
      if (reader.overflow()) {throw new Error("RUNTIME_CHD_MAP_INVALID");}
      const val = huffmanDecodeOne(lookup, reader);
      if (val === COMPRESSION_RLE_SMALL) {
        rawComp[h] = lastComp;
        repCount = 2 + huffmanDecodeOne(lookup, reader);
      } else if (val === COMPRESSION_RLE_LARGE) {
        rawComp[h] = lastComp;
        repCount = 18 + (huffmanDecodeOne(lookup, reader) << 4) + huffmanDecodeOne(lookup, reader);
      } else {
        rawComp[h] = lastComp = val;
      }
    }
  }
  return {firstOffset, expectedCrc, lengthBits, selfBits, parentBits, rawComp, dataReader: reader};
}

function stepChdV5MapHunk(comp, reader, hunkBytes, lengthBits, selfBits, parentBits, state) {
  let length = 0;
  let offset = state.curOffset;
  let crc = 0;
  if (comp <= 3) {
    length = reader.read(lengthBits);
    crc = reader.read(16);
    state.curOffset += BigInt(length);
  } else if (comp === COMPRESSION_NONE) {
    length = hunkBytes;
    crc = reader.read(16);
    state.curOffset += BigInt(hunkBytes);
  } else if (comp === COMPRESSION_SELF) {
    offset = BigInt(reader.read(selfBits));
    state.lastSelf = offset;
  } else if (comp === COMPRESSION_SELF_0) {
    comp = COMPRESSION_SELF;
    offset = state.lastSelf;
  } else if (comp === COMPRESSION_SELF_1) {
    comp = COMPRESSION_SELF;
    state.lastSelf += 1n;
    offset = state.lastSelf;
  } else {
    throw new Error(`RUNTIME_CHD_MAP_UNSUPPORTED:${comp}:${parentBits}`);
  }
  return {compression: comp, length, offset, crc};
}

/** Look up a small set of hunk map entries without materializing the full map array. */
export function lookupChdV5MapEntries(prepared, hunkBytes, targetHunks) {
  const result = new Map();
  let maxTarget = -1;
  for (const idx of targetHunks) {
    if (idx > maxTarget) {maxTarget = idx;}
  }
  if (maxTarget < 0) {return result;}
  const reader = prepared.dataReader.clone();
  const state = {curOffset: prepared.firstOffset, lastSelf: 0n};
  for (let h = 0; h <= maxTarget; h++) {
    const entry = stepChdV5MapHunk(
      prepared.rawComp[h], reader, hunkBytes,
      prepared.lengthBits, prepared.selfBits, prepared.parentBits, state,
    );
    if (reader.overflow()) {throw new Error("RUNTIME_CHD_MAP_INVALID");}
    if (targetHunks.has(h)) {result.set(h, entry);}
  }
  return result;
}

/** Decode a V5 compressed map buffer (16-byte header + compressed payload) and verify its CRC-16. */
export function decodeChdV5Map(mapBytes, hunkCount, hunkBytes) {
  const prepared = prepareChdV5CompressedMap(mapBytes, hunkCount);
  const reader = prepared.dataReader.clone();
  const state = {curOffset: prepared.firstOffset, lastSelf: 0n};
  let mapCrc = 0xffff;
  const rawEntry = Buffer.allocUnsafe(12);
  const entries = new Array(hunkCount);
  for (let h = 0; h < hunkCount; h++) {
    const entry = stepChdV5MapHunk(
      prepared.rawComp[h], reader, hunkBytes,
      prepared.lengthBits, prepared.selfBits, prepared.parentBits, state,
    );
    if (reader.overflow()) {throw new Error("RUNTIME_CHD_MAP_INVALID");}
    rawEntry[0] = entry.compression;
    rawEntry[1] = (entry.length >>> 16) & 0xff;
    rawEntry[2] = (entry.length >>> 8) & 0xff;
    rawEntry[3] = entry.length & 0xff;
    writeUInt48BE(rawEntry, 4, entry.offset);
    rawEntry[10] = (entry.crc >>> 8) & 0xff;
    rawEntry[11] = entry.crc & 0xff;
    mapCrc = crc16Update(mapCrc, rawEntry);
    entries[h] = entry;
  }
  if (mapCrc !== prepared.expectedCrc) {throw new Error("RUNTIME_CHD_MAP_CRC_MISMATCH");}
  return {
    firstOffset: prepared.firstOffset,
    mapCrc,
    lengthBits: prepared.lengthBits,
    selfBits: prepared.selfBits,
    entries,
  };
}

export function buildChdV5Header({
  logicalBytes, mapOffset, metaOffset, hunkBytes, unitBytes, rawSha1, overallSha1,
}) {
  const header = Buffer.alloc(CHD_V5_HEADER_SIZE);
  header.write(CHD_MAGIC, 0, "ascii");
  header.writeUInt32BE(CHD_V5_HEADER_SIZE, 8);
  header.writeUInt32BE(5, 12);
  header.writeUInt32BE(CHD_CODEC_ZSTD, 16);
  header.writeBigUInt64BE(logicalBytes, 32);
  header.writeBigUInt64BE(mapOffset, 40);
  header.writeBigUInt64BE(metaOffset, 48);
  header.writeUInt32BE(hunkBytes, 56);
  header.writeUInt32BE(unitBytes, 60);
  rawSha1.copy(header, 64, 0, 20);
  overallSha1.copy(header, 84, 0, 20);
  return header;
}

export function buildChdMetadataEntry(tag, payload, flags = CHD_MDFLAGS_CHECKSUM) {
  if (!payload.length || payload.length >= 16 * 1024 * 1024) {
    throw new Error("RUNTIME_CHD_METADATA_INVALID");
  }
  const entry = Buffer.alloc(CHD_METADATA_HEADER_SIZE + payload.length);
  entry.writeUInt32BE(tag >>> 0, 0);
  entry[4] = flags & 0xff;
  entry[5] = (payload.length >>> 16) & 0xff;
  entry[6] = (payload.length >>> 8) & 0xff;
  entry[7] = payload.length & 0xff;
  entry.writeBigUInt64BE(0n, 8);
  payload.copy(entry, CHD_METADATA_HEADER_SIZE);
  return entry;
}

export function computeChdOverallSha1(rawSha1, metadataEntries) {
  const hash = createHash("sha1");
  hash.update(rawSha1);
  const checksummed = metadataEntries
    .filter(item => (item.flags & CHD_MDFLAGS_CHECKSUM) !== 0)
    .map(item => {
      const record = Buffer.alloc(24);
      record.writeUInt32BE(item.tag >>> 0, 0);
      createHash("sha1").update(item.payload).digest().copy(record, 4);
      return record;
    })
    .sort((a, b) => a.compare(b));
  for (const record of checksummed) {hash.update(record);}
  return hash.digest();
}

function isAllZero(buffer) {
  if ((buffer.byteOffset & 3) === 0) {
    const wordCount = buffer.length >>> 2;
    const view = new Uint32Array(buffer.buffer, buffer.byteOffset, wordCount);
    for (let i = 0; i < wordCount; i++) {
      if (view[i] !== 0) {return false;}
    }
    for (let i = wordCount << 2; i < buffer.length; i++) {
      if (buffer[i] !== 0) {return false;}
    }
    return true;
  }
  for (let i = 0; i < buffer.length; i++) {
    if (buffer[i] !== 0) {return false;}
  }
  return true;
}

async function writeFull(handle, buffer, position) {
  let written = 0;
  while (written < buffer.length) {
    const result = await handle.write(buffer, written, buffer.length - written, position + written);
    if (!result.bytesWritten) {throw new Error("RUNTIME_NORMALIZATION_OUTPUT_INVALID");}
    written += result.bytesWritten;
  }
}

/**
 * Bounded-memory streaming CHD v5 (`zstd`) writer.
 * Writes hunks sequentially from offset 124, appends the compressed V5 map and
 * metadata, then finalizes the 124-byte V5 header at offset 0.
 */
export class ChdV5StreamWriter {
  constructor(handle, {hunkBytes, unitBytes, zstdLevel = 3, maxOutputBytes = 8 * 1024 ** 3, signal} = {}) {
    if (!Number.isSafeInteger(hunkBytes) || hunkBytes < 1 || hunkBytes > MAX_HUNK_BYTES ||
        !Number.isSafeInteger(unitBytes) || unitBytes < 1 || hunkBytes % unitBytes !== 0) {
      throw new Error("RUNTIME_CHD_GEOMETRY_INVALID");
    }
    this.handle = handle;
    this.hunkBytes = hunkBytes;
    this.unitBytes = unitBytes;
    this.zstdOptions = {params: {[zlibConstants.ZSTD_c_compressionLevel]: zstdLevel}};
    this.maxOutputBytes = BigInt(maxOutputBytes);
    this.signal = signal;

    this.writeBuf = Buffer.allocUnsafe(WRITE_BUFFER_BYTES);
    this.writeBufPos = 0;
    this.fileOffset = BigInt(CHD_V5_HEADER_SIZE);
    this.flushedOffset = BigInt(CHD_V5_HEADER_SIZE);

    this.capacity = 1024;
    this.hunkCount = 0;
    this.compTypes = new Uint8Array(this.capacity);
    this.lengthsOrRefs = new Uint32Array(this.capacity);
    this.crcs = new Uint16Array(this.capacity);

    this.firstZeroHunk = -1;
    this.prevHunk = Buffer.allocUnsafe(hunkBytes);
    this.prevOrigHunk = -1;
    this.hasPrev = false;
    this.dedupCount = 0;
  }

  async init() {
    await writeFull(this.handle, Buffer.alloc(CHD_V5_HEADER_SIZE), 0);
  }

  ensureCapacity() {
    if (this.hunkCount >= MAX_HUNKS) {throw new Error("RUNTIME_CHD_OFFSET_LIMIT");}
    if (this.hunkCount < this.capacity) {return;}
    const nextCap = Math.min(MAX_HUNKS, this.capacity * 2);
    const nextComp = new Uint8Array(nextCap);
    nextComp.set(this.compTypes);
    this.compTypes = nextComp;
    const nextLen = new Uint32Array(nextCap);
    nextLen.set(this.lengthsOrRefs);
    this.lengthsOrRefs = nextLen;
    const nextCrc = new Uint16Array(nextCap);
    nextCrc.set(this.crcs);
    this.crcs = nextCrc;
    this.capacity = nextCap;
  }

  async appendBytes(data) {
    const nextEnd = this.fileOffset + BigInt(data.length);
    if (nextEnd > this.maxOutputBytes) {throw new Error("RUNTIME_PS2_GZIP_LIMIT");}
    if (data.length >= this.writeBuf.length) {
      await this.flushWriteBuffer();
      await writeFull(this.handle, data, Number(this.flushedOffset));
      this.flushedOffset += BigInt(data.length);
      this.fileOffset = this.flushedOffset;
      return;
    }
    if (this.writeBufPos + data.length > this.writeBuf.length) {
      await this.flushWriteBuffer();
    }
    data.copy(this.writeBuf, this.writeBufPos);
    this.writeBufPos += data.length;
    this.fileOffset = nextEnd;
  }

  async flushWriteBuffer() {
    if (!this.writeBufPos) {return;}
    const slice = this.writeBuf.subarray(0, this.writeBufPos);
    await writeFull(this.handle, slice, Number(this.flushedOffset));
    this.flushedOffset += BigInt(this.writeBufPos);
    this.writeBufPos = 0;
  }

  async writeHunk(hunkBuffer) {
    this.signal?.throwIfAborted();
    if (hunkBuffer.length !== this.hunkBytes) {throw new Error("RUNTIME_CHD_GEOMETRY_INVALID");}
    this.ensureCapacity();
    const hunkIndex = this.hunkCount++;

    const zero = isAllZero(hunkBuffer);
    if (zero && this.firstZeroHunk !== -1) {
      this.compTypes[hunkIndex] = COMPRESSION_SELF;
      this.lengthsOrRefs[hunkIndex] = this.firstZeroHunk;
      this.crcs[hunkIndex] = 0;
      this.dedupCount++;
      return;
    }
    if (!zero && this.hasPrev && hunkBuffer.equals(this.prevHunk)) {
      this.compTypes[hunkIndex] = COMPRESSION_SELF;
      this.lengthsOrRefs[hunkIndex] = this.prevOrigHunk;
      this.crcs[hunkIndex] = 0;
      this.dedupCount++;
      return;
    }

    const hunkCrc = crc16(hunkBuffer);
    const compressed = zstdCompressSync(hunkBuffer, this.zstdOptions);
    if (compressed.length < this.hunkBytes) {
      this.compTypes[hunkIndex] = COMPRESSION_TYPE_0;
      this.lengthsOrRefs[hunkIndex] = compressed.length;
      this.crcs[hunkIndex] = hunkCrc;
      await this.appendBytes(compressed);
    } else {
      this.compTypes[hunkIndex] = COMPRESSION_NONE;
      this.lengthsOrRefs[hunkIndex] = 0;
      this.crcs[hunkIndex] = hunkCrc;
      await this.appendBytes(hunkBuffer);
    }

    if (zero) {
      this.firstZeroHunk = hunkIndex;
    } else {
      hunkBuffer.copy(this.prevHunk);
      this.prevOrigHunk = hunkIndex;
      this.hasPrev = true;
    }
  }

  async finalize({logicalBytes, rawSha1, metadataTag, metadataPayload}) {
    this.signal?.throwIfAborted();
    if (!this.hunkCount) {throw new Error("RUNTIME_CHD_GEOMETRY_INVALID");}
    await this.flushWriteBuffer();

    const mapOffset = this.fileOffset;
    const encodedMap = encodeChdV5Map({
      hunkCount: this.hunkCount,
      hunkBytes: this.hunkBytes,
      firstOffset: BigInt(CHD_V5_HEADER_SIZE),
      compTypes: this.compTypes,
      lengthsOrRefs: this.lengthsOrRefs,
      crcs: this.crcs,
    });
    if (encodedMap.endOffset !== mapOffset) {throw new Error("RUNTIME_CHD_MAP_INVALID");}
    await this.appendBytes(encodedMap.bytes);

    const metaOffset = this.fileOffset;
    const metaBytes = buildChdMetadataEntry(metadataTag, metadataPayload, CHD_MDFLAGS_CHECKSUM);
    await this.appendBytes(metaBytes);
    await this.flushWriteBuffer();

    const overallSha1 = computeChdOverallSha1(rawSha1, [{
      tag: metadataTag, flags: CHD_MDFLAGS_CHECKSUM, payload: metadataPayload,
    }]);
    const header = buildChdV5Header({
      logicalBytes,
      mapOffset,
      metaOffset,
      hunkBytes: this.hunkBytes,
      unitBytes: this.unitBytes,
      rawSha1,
      overallSha1,
    });
    await writeFull(this.handle, header, 0);
    await this.handle.sync();

    return {
      fileSize: Number(this.fileOffset),
      hunkCount: this.hunkCount,
      dedupCount: this.dedupCount,
      mapOffset,
      metaOffset,
      rawSha1: rawSha1.toString("hex"),
      overallSha1: overallSha1.toString("hex"),
    };
  }
}

/** Read and verify a CHD v5 zstd file (header, metadata, compressed map, hunk CRCs & SHA-1). */
export async function inspectChdV5File(path) {
  const handle = await open(path, "r");
  try {
    const info = await handle.stat();
    const headerBuf = Buffer.alloc(CHD_V5_HEADER_SIZE);
    const {bytesRead} = await handle.read(headerBuf, 0, CHD_V5_HEADER_SIZE, 0);
    if (bytesRead !== CHD_V5_HEADER_SIZE || headerBuf.subarray(0, 8).toString("ascii") !== CHD_MAGIC) {
      throw new Error("RUNTIME_CHD_HEADER_INVALID");
    }
    const headerLength = headerBuf.readUInt32BE(8);
    const version = headerBuf.readUInt32BE(12);
    const compressors = [
      headerBuf.readUInt32BE(16), headerBuf.readUInt32BE(20),
      headerBuf.readUInt32BE(24), headerBuf.readUInt32BE(28),
    ];
    if (headerLength !== CHD_V5_HEADER_SIZE || version !== 5) {throw new Error("RUNTIME_CHD_HEADER_INVALID");}
    const logicalBytes = headerBuf.readBigUInt64BE(32);
    const mapOffset = headerBuf.readBigUInt64BE(40);
    const metaOffset = headerBuf.readBigUInt64BE(48);
    const hunkBytes = headerBuf.readUInt32BE(56);
    const unitBytes = headerBuf.readUInt32BE(60);
    const rawSha1 = headerBuf.subarray(64, 84);
    const overallSha1 = headerBuf.subarray(84, 104);
    const hunkCount = Number((logicalBytes + BigInt(hunkBytes) - 1n) / BigInt(hunkBytes));

    const mapHeader = Buffer.alloc(16);
    await handle.read(mapHeader, 0, 16, Number(mapOffset));
    const mapPayloadLen = mapHeader.readUInt32BE(0);
    const mapBuf = Buffer.alloc(16 + mapPayloadLen);
    await handle.read(mapBuf, 0, mapBuf.length, Number(mapOffset));
    const map = decodeChdV5Map(mapBuf, hunkCount, hunkBytes);

    const metadata = [];
    let cursor = metaOffset;
    while (cursor !== 0n) {
      const mh = Buffer.alloc(CHD_METADATA_HEADER_SIZE);
      await handle.read(mh, 0, CHD_METADATA_HEADER_SIZE, Number(cursor));
      const tag = mh.readUInt32BE(0);
      const flags = mh[4];
      const length = (mh[5] << 16) | (mh[6] << 8) | mh[7];
      const next = mh.readBigUInt64BE(8);
      const payload = Buffer.alloc(length);
      if (length > 0) {await handle.read(payload, 0, length, Number(cursor) + CHD_METADATA_HEADER_SIZE);}
      metadata.push({tag, flags, payload});
      cursor = next;
    }

    const readHunk = async (index, depth = 0) => {
      if (depth > 4) {throw new Error("RUNTIME_CHD_SELF_CYCLE");}
      const entry = map.entries[index];
      if (!entry) {throw new Error("RUNTIME_CHD_HUNK_OUT_OF_RANGE");}
      if (entry.compression === COMPRESSION_SELF) {return readHunk(Number(entry.offset), depth + 1);}
      const raw = Buffer.alloc(entry.length);
      const readRes = await handle.read(raw, 0, entry.length, Number(entry.offset));
      if (readRes.bytesRead !== entry.length) {throw new Error("RUNTIME_CHD_READ_ERROR");}
      const decoded = entry.compression === COMPRESSION_NONE ? raw : zstdDecompressSync(raw, {maxOutputLength: hunkBytes});
      if (decoded.length !== hunkBytes || crc16(decoded) !== entry.crc) {
        throw new Error("RUNTIME_CHD_DECOMPRESSION_ERROR");
      }
      return decoded;
    };

    const chunks = [];
    const sha1Check = createHash("sha1");
    let remaining = logicalBytes;
    for (let h = 0; h < hunkCount; h++) {
      const decoded = await readHunk(h);
      const take = remaining < BigInt(hunkBytes) ? Number(remaining) : hunkBytes;
      const slice = decoded.subarray(0, take);
      sha1Check.update(slice);
      chunks.push(slice);
      remaining -= BigInt(take);
    }
    const actualRawSha1 = sha1Check.digest();
    if (!actualRawSha1.equals(rawSha1)) {throw new Error("RUNTIME_CHD_RAW_SHA1_MISMATCH");}
    const actualOverall = computeChdOverallSha1(actualRawSha1, metadata);
    if (!actualOverall.equals(overallSha1)) {throw new Error("RUNTIME_CHD_OVERALL_SHA1_MISMATCH");}

    return {
      fileSize: info.size,
      version,
      compressors,
      logicalBytes,
      hunkBytes,
      unitBytes,
      hunkCount,
      mapOffset,
      metaOffset,
      metadata,
      rawSha1: rawSha1.toString("hex"),
      overallSha1: overallSha1.toString("hex"),
      map,
      logicalData: Buffer.concat(chunks),
    };
  } finally {
    await handle.close();
  }
}
