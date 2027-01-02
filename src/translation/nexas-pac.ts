import {inflateSync, unzlibSync} from "fflate";

export type NexasPacEntry = {
  name: string;
  offset: number;
  unpackedSize: number;
  size: number;
  isPacked: boolean;
};

export type NexasPacReadOptions = {
  zstdDecompress?: (bytes: Uint8Array) => Uint8Array;
};

export type NexasPacArchive = {
  version: 0 | 1;
  packType: number;
  entries: NexasPacEntry[];
  readEntry(entry: NexasPacEntry, options?: NexasPacReadOptions): Uint8Array;
};

const maxPacEntries = 100_000;
const maxPacV0HeaderBytes = 16 * 1024 * 1024;
const maxDecompressedEntryBytes = 64 * 1024 * 1024;
const utf8Fatal = new TextDecoder("utf-8", {fatal: true});
const sjisDecoder = new TextDecoder("shift_jis");

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16) | (bytes[offset + 3]! << 24)) >>> 0;
}

function entryIsPacked(packType: number, size: number, unpackedSize: number): boolean {
  if (packType === 1 || packType === 2 || packType === 3 || packType === 6) {return true;}
  if (packType === 4 || packType === 7) {return size !== unpackedSize;}
  return false;
}

function decodePacNames(rawNames: readonly Uint8Array[]): string[] {
  let hasNonAscii = false;
  let allUtf8 = true;
  for (const raw of rawNames) {
    if (!raw.some(byte => byte >= 0x80)) {continue;}
    hasNonAscii = true;
    try {utf8Fatal.decode(raw);} catch {allUtf8 = false; break;}
  }
  const decoder = hasNonAscii && allUtf8 ? utf8Fatal : sjisDecoder;
  return rawNames.map(raw => decoder.decode(raw));
}

/** Decompress a NeXAS LZSS payload (4096-byte zeroed ring, write cursor 0xFEE, LSB flag bits). */
export function lzssDecompress(src: Uint8Array, dstSize: number): Uint8Array {
  if (dstSize <= 0 || dstSize > maxDecompressedEntryBytes) {return new Uint8Array(0);}
  const dst = new Uint8Array(dstSize);
  const ring = new Uint8Array(0x1000);
  let ringPos = 0xfee;
  let si = 0;
  let di = 0;
  while (di < dstSize && si < src.length) {
    const flags = src[si++]!;
    for (let bit = 0; bit < 8 && di < dstSize && si < src.length; bit++) {
      if ((flags & (1 << bit)) !== 0) {
        const b = src[si++]!;
        dst[di++] = b;
        ring[ringPos] = b;
        ringPos = (ringPos + 1) & 0xfff;
      } else {
        if (si + 1 >= src.length) {break;}
        const lo = src[si++]!;
        const hi = src[si++]!;
        const offset = lo | ((hi & 0xf0) << 4);
        const count = (hi & 0x0f) + 3;
        for (let j = 0; j < count && di < dstSize; j++) {
          const b = ring[(offset + j) & 0xfff]!;
          dst[di++] = b;
          ring[ringPos] = b;
          ringPos = (ringPos + 1) & 0xfff;
        }
      }
    }
  }
  return dst;
}

class MsbBitReader {
  private pos = 0;
  private cache = 0;
  private bitsLeft = 0;

  constructor(private readonly src: Uint8Array) {}

  readBits(count: number): number {
    let val = 0;
    let remaining = count;
    while (remaining > 0) {
      if (this.bitsLeft === 0) {
        if (this.pos >= this.src.length) {return -1;}
        this.cache = this.src[this.pos++]!;
        this.bitsLeft = 8;
      }
      const take = Math.min(remaining, this.bitsLeft);
      const shift = this.bitsLeft - take;
      val = (val << take) | ((this.cache >>> shift) & ((1 << take) - 1));
      this.bitsLeft -= take;
      remaining -= take;
    }
    return val;
  }
}

/** Decompress a NeXAS MSB-bitstream Huffman payload (1 = internal node, 0 = 8-bit leaf). */
export function huffmanDecode(src: Uint8Array, dstSize: number): Uint8Array {
  if (src.length < 2 || dstSize <= 0 || dstSize > maxDecompressedEntryBytes) {return new Uint8Array(0);}
  const bits = new MsbBitReader(src);
  const lhs = new Uint16Array(512);
  const rhs = new Uint16Array(512);
  let nextToken = 256;

  function buildNode(): number {
    const bit = bits.readBits(1);
    if (bit < 0) {return 0;}
    if (bit !== 0) {
      const node = nextToken++;
      if (node >= 512) {return 0;}
      lhs[node] = buildNode();
      rhs[node] = buildNode();
      return node;
    }
    const leaf = bits.readBits(8);
    return leaf < 0 ? 0 : leaf;
  }

  const root = buildNode();
  const dst = new Uint8Array(dstSize);
  for (let di = 0; di < dstSize; di++) {
    let symbol = root;
    while (symbol >= 256) {
      const bit = bits.readBits(1);
      if (bit < 0) {return dst;}
      symbol = bit !== 0 ? rhs[symbol]! : lhs[symbol]!;
    }
    dst[di] = symbol;
  }
  return dst;
}

function readCStringBytes(bytes: Uint8Array, start: number, maxLen: number): Uint8Array {
  let end = start;
  const limit = Math.min(bytes.length, start + maxLen);
  while (end < limit && bytes[end] !== 0) {end++;}
  return bytes.subarray(start, end);
}

type RawPacEntry = {rawName: Uint8Array; offset: number; unpackedSize: number; size: number; isPacked: boolean};

function parseInlineV1Index(bytes: Uint8Array, count: number, packType: number, nameLen: number): RawPacEntry[] | null {
  const entrySize = nameLen + 12;
  const indexBytes = count * entrySize;
  const indexEnd = 12 + indexBytes;
  if (indexEnd > bytes.length) {return null;}
  const entries: RawPacEntry[] = [];
  for (let i = 0; i < count; i++) {
    const base = 12 + i * entrySize;
    const rawName = readCStringBytes(bytes, base, nameLen);
    if (rawName.length === 0) {return null;}
    const offset = readU32LE(bytes, base + nameLen);
    const unpackedSize = readU32LE(bytes, base + nameLen + 4);
    const size = readU32LE(bytes, base + nameLen + 8);
    if (offset < indexEnd || offset + size > bytes.length) {return null;}
    entries.push({rawName, offset, unpackedSize, size, isPacked: entryIsPacked(packType, size, unpackedSize)});
  }
  return entries.length > 0 ? entries : null;
}

function parseTailHuffmanV1Index(bytes: Uint8Array, count: number, packType: number): RawPacEntry[] | null {
  if (bytes.length < 16) {return null;}
  const indexSize = readU32LE(bytes, bytes.length - 4);
  const unpackedSize = count * 0x4c;
  if (indexSize === 0 || indexSize >= bytes.length - 4 || indexSize > unpackedSize * 2) {return null;}
  const packed = new Uint8Array(indexSize);
  const packedStart = bytes.length - 4 - indexSize;
  for (let i = 0; i < indexSize; i++) {packed[i] = (~bytes[packedStart + i]!) & 0xff;}
  const decoded = huffmanDecode(packed, unpackedSize);
  if (decoded.length < unpackedSize) {return null;}
  const entries: RawPacEntry[] = [];
  for (let i = 0; i < count; i++) {
    const base = i * 0x4c;
    const rawName = readCStringBytes(decoded, base, 0x40);
    if (rawName.length === 0) {return null;}
    const offset = readU32LE(decoded, base + 0x40);
    const entryUnpacked = readU32LE(decoded, base + 0x44);
    const size = readU32LE(decoded, base + 0x48);
    if (offset + size > bytes.length) {return null;}
    entries.push({
      rawName,
      offset,
      unpackedSize: entryUnpacked,
      size,
      isPacked: entryIsPacked(packType, size, entryUnpacked),
    });
  }
  return entries.length > 0 ? entries : null;
}

function parseV0Entries(bytes: Uint8Array): RawPacEntry[] | null {
  if (bytes.length < 16) {return null;}
  const headerSize = readU32LE(bytes, 3);
  if (headerSize <= 7 || headerSize > bytes.length || headerSize > maxPacV0HeaderBytes) {return null;}
  const entries: RawPacEntry[] = [];
  let pos = 7;
  while (pos < headerSize) {
    const nameBytes: number[] = [];
    while (pos < headerSize) {
      const c = bytes[pos++]!;
      if (c === 0) {break;}
      nameBytes.push((~c) & 0xff);
    }
    if (nameBytes.length === 0 || pos + 8 > headerSize) {return null;}
    const offset = readU32LE(bytes, pos) + headerSize;
    const size = readU32LE(bytes, pos + 4);
    pos += 8;
    if (offset + size > bytes.length) {return null;}
    entries.push({rawName: Uint8Array.from(nameBytes), offset, unpackedSize: size, size, isPacked: false});
  }
  return entries.length > 0 ? entries : null;
}

function decompressEntryBytes(
  raw: Uint8Array,
  packType: number,
  unpackedSize: number,
  options?: NexasPacReadOptions,
): Uint8Array {
  if (packType === 1) {return lzssDecompress(raw, unpackedSize);}
  if (packType === 2) {return huffmanDecode(raw, unpackedSize);}
  if (packType === 3 || packType === 4) {
    try {return unzlibSync(raw);} catch {return inflateSync(raw);}
  }
  if (packType === 6 || packType === 7) {
    if (!options?.zstdDecompress) {throw new Error("NEXAS_ZSTD_UNSUPPORTED");}
    return options.zstdDecompress(raw);
  }
  return raw.slice();
}

function makeArchive(bytes: Uint8Array, version: 0 | 1, packType: number, rawEntries: readonly RawPacEntry[]): NexasPacArchive {
  const names = decodePacNames(rawEntries.map(item => item.rawName));
  const entries: NexasPacEntry[] = rawEntries.map((item, idx) => ({
    name: names[idx]!,
    offset: item.offset,
    unpackedSize: item.unpackedSize,
    size: item.size,
    isPacked: item.isPacked,
  }));
  return {
    version,
    packType,
    entries,
    readEntry(entry: NexasPacEntry, options?: NexasPacReadOptions): Uint8Array {
      if (entry.offset < 0 || entry.size < 0 || entry.offset + entry.size > bytes.length) {
        return new Uint8Array(0);
      }
      const raw = bytes.subarray(entry.offset, entry.offset + entry.size);
      if (!entry.isPacked || raw.length === 0) {return raw.slice();}
      return decompressEntryBytes(raw, packType, entry.unpackedSize, options);
    },
  };
}

/** Parse a NeXAS V1 (inline 0x20/0x40 or Huffman trailer) or V0 `.pac` archive in memory. */
export function parseNexasPac(bytes: Uint8Array): NexasPacArchive | null {
  if (bytes.length < 12 || bytes[0] !== 0x50 || bytes[1] !== 0x41 || bytes[2] !== 0x43) {return null;}
  // Reject SoftPAL PAC v2 ("PAC " with ASCII space at byte 3).
  if (bytes[3] !== 0x20) {
    const count = readU32LE(bytes, 4);
    const packType = readU32LE(bytes, 8);
    if (count >= 1 && count <= maxPacEntries && packType <= 7) {
      const v1 =
        parseInlineV1Index(bytes, count, packType, 0x20) ??
        parseInlineV1Index(bytes, count, packType, 0x40) ??
        parseTailHuffmanV1Index(bytes, count, packType);
      if (v1) {return makeArchive(bytes, 1, packType, v1);}
    }
  }
  const v0 = parseV0Entries(bytes);
  return v0 ? makeArchive(bytes, 0, 0, v0) : null;
}
