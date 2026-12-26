import {inflateRawSync, zstdDecompressSync} from "node:zlib";
import {
  CHD_MAGIC,
  CHD_V5_HEADER_SIZE,
  CHD_CODEC_ZSTD,
  COMPRESSION_NONE,
  COMPRESSION_SELF,
  lookupChdV5MapEntries,
  prepareChdV5CompressedMap,
} from "./normalization/chd-v5.mjs";
import {
  findIso9660Entry,
  identifyPS2RegionFromSystemCnf,
  parseIso9660Pvd,
} from "../dist/runtime/index.js";

const ISO_SECTOR_BYTES = 2048;
const RAW_CD_SECTOR_BYTES = 2352;
const CHD_CD_UNIT_BYTES = 2448;
const PVD_LBA = 16;
const MAX_ROOT_DIR_BYTES = 256 * 1024;
const MAX_SYSTEM_CNF_BYTES = 4096;
const MAX_CHD_HUNK_BYTES = 524288;
const MAX_CHD_HUNKS = 4_500_000;
const MAX_CHD_MAP_BYTES = 32 * 1024 * 1024;

const CHD_CODEC_ZLIB = 0x7a6c6962; // 'zlib'
const CHD_CODEC_CD_ZLIB = 0x63647a6c; // 'cdzl'
const CHD_CODEC_CD_ZSTD = 0x63647a73; // 'cdzs'

async function readExact(handle, position, length) {
  const out = Buffer.alloc(length);
  let filled = 0;
  while (filled < length) {
    const {bytesRead} = await handle.read(out, filled, length - filled, position + filled);
    if (bytesRead === 0) {return null;}
    filled += bytesRead;
  }
  return out;
}

async function readUserRange(readSector, startLba, byteLength) {
  const sectors = Math.ceil(byteLength / ISO_SECTOR_BYTES);
  const parts = [];
  for (let i = 0; i < sectors; i++) {
    const sector = await readSector(startLba + i);
    if (!sector) {return null;}
    parts.push(sector);
  }
  return Buffer.concat(parts).subarray(0, byteLength);
}

async function detectFromSectorReader(candidates) {
  for (const readSector of candidates) {
    const pvdSector = await readSector(PVD_LBA);
    if (!pvdSector) {continue;}
    const pvd = parseIso9660Pvd(pvdSector);
    if (!pvd) {continue;}
    const rootBytes = Math.min(pvd.rootSize, MAX_ROOT_DIR_BYTES);
    const rootDir = await readUserRange(readSector, pvd.rootLba, rootBytes);
    if (!rootDir) {return null;}
    const entry = findIso9660Entry(rootDir, "SYSTEM.CNF");
    if (!entry || entry.size === 0) {return null;}
    const cnf = await readUserRange(readSector, entry.lba, Math.min(entry.size, MAX_SYSTEM_CNF_BYTES));
    if (!cnf) {return null;}
    return identifyPS2RegionFromSystemCnf(cnf.toString("latin1"));
  }
  return null;
}

function decompressCdBase(raw, hunkBytes, decompressor) {
  if (hunkBytes % CHD_CD_UNIT_BYTES !== 0) {return null;}
  const frames = hunkBytes / CHD_CD_UNIT_BYTES;
  const eccBytes = Math.ceil(frames / 8);
  const compLenBytes = hunkBytes < 65536 ? 2 : 3;
  const headerBytes = eccBytes + compLenBytes;
  if (raw.length < headerBytes) {return null;}
  let compLen = (raw[eccBytes] << 8) | raw[eccBytes + 1];
  if (compLenBytes === 3) {compLen = (compLen << 8) | raw[eccBytes + 2];}
  if (headerBytes + compLen > raw.length) {return null;}
  const expectedBaseBytes = frames * RAW_CD_SECTOR_BYTES;
  const base = decompressor(raw.subarray(headerBytes, headerBytes + compLen), {maxOutputLength: expectedBaseBytes});
  if (base.length !== expectedBaseBytes) {return null;}
  const out = Buffer.alloc(hunkBytes);
  for (let f = 0; f < frames; f++) {
    base.copy(out, f * CHD_CD_UNIT_BYTES, f * RAW_CD_SECTOR_BYTES, (f + 1) * RAW_CD_SECTOR_BYTES);
  }
  return out;
}

function decodeChdHunk(codecTag, raw, hunkBytes) {
  if (codecTag === CHD_CODEC_ZSTD) {
    const decoded = zstdDecompressSync(raw, {maxOutputLength: hunkBytes});
    return decoded.length === hunkBytes ? decoded : null;
  }
  if (codecTag === CHD_CODEC_ZLIB) {
    const decoded = inflateRawSync(raw, {maxOutputLength: hunkBytes});
    return decoded.length === hunkBytes ? decoded : null;
  }
  if (codecTag === CHD_CODEC_CD_ZSTD) {return decompressCdBase(raw, hunkBytes, zstdDecompressSync);}
  if (codecTag === CHD_CODEC_CD_ZLIB) {return decompressCdBase(raw, hunkBytes, inflateRawSync);}
  return null;
}

async function openChdV5UnitReader(handle, fileSize) {
  const header = await readExact(handle, 0, CHD_V5_HEADER_SIZE);
  if (!header || header.subarray(0, 8).toString("ascii") !== CHD_MAGIC) {return null;}
  if (header.readUInt32BE(8) !== CHD_V5_HEADER_SIZE || header.readUInt32BE(12) !== 5) {return null;}
  const compressors = [
    header.readUInt32BE(16), header.readUInt32BE(20),
    header.readUInt32BE(24), header.readUInt32BE(28),
  ];
  const logicalBytes = header.readBigUInt64BE(32);
  const mapOffset = header.readBigUInt64BE(40);
  const hunkBytes = header.readUInt32BE(56);
  const unitBytes = header.readUInt32BE(60);
  if (hunkBytes < ISO_SECTOR_BYTES || hunkBytes > MAX_CHD_HUNK_BYTES ||
      (unitBytes !== ISO_SECTOR_BYTES && unitBytes !== CHD_CD_UNIT_BYTES) ||
      hunkBytes % unitBytes !== 0) {return null;}
  const hunkCountBig = (logicalBytes + BigInt(hunkBytes) - 1n) / BigInt(hunkBytes);
  if (hunkCountBig < 1n || hunkCountBig > BigInt(MAX_CHD_HUNKS)) {return null;}
  const hunkCount = Number(hunkCountBig);
  const compressed = compressors[0] !== 0;

  let prepared = null;
  if (compressed) {
    if (mapOffset + 16n > BigInt(fileSize)) {return null;}
    const mapHeader = await readExact(handle, Number(mapOffset), 16);
    if (!mapHeader) {return null;}
    const payloadLen = mapHeader.readUInt32BE(0);
    if (payloadLen > MAX_CHD_MAP_BYTES || mapOffset + BigInt(16 + payloadLen) > BigInt(fileSize)) {return null;}
    const mapBytes = await readExact(handle, Number(mapOffset), 16 + payloadLen);
    if (!mapBytes) {return null;}
    try {prepared = prepareChdV5CompressedMap(mapBytes, hunkCount);}
    catch {return null;}
  }

  const hunkCache = new Map();
  const readHunk = async (hunkIndex, depth = 0) => {
    if (depth > 4 || hunkIndex < 0 || hunkIndex >= hunkCount) {return null;}
    if (hunkCache.has(hunkIndex)) {return hunkCache.get(hunkIndex);}
    let decoded = null;
    if (!compressed) {
      const entryOff = mapOffset + BigInt(hunkIndex) * 4n;
      if (entryOff + 4n > BigInt(fileSize)) {return null;}
      const idxBuf = await readExact(handle, Number(entryOff), 4);
      if (!idxBuf) {return null;}
      const blockIndex = idxBuf.readUInt32BE(0);
      if (blockIndex === 0) {
        decoded = Buffer.alloc(hunkBytes);
      } else {
        const rawOff = BigInt(blockIndex) * BigInt(hunkBytes);
        if (rawOff + BigInt(hunkBytes) > BigInt(fileSize)) {return null;}
        decoded = await readExact(handle, Number(rawOff), hunkBytes);
      }
    } else {
      let entry;
      try {entry = lookupChdV5MapEntries(prepared, hunkBytes, new Set([hunkIndex])).get(hunkIndex);}
      catch {return null;}
      if (!entry) {return null;}
      if (entry.compression === COMPRESSION_SELF) {
        decoded = await readHunk(Number(entry.offset), depth + 1);
      } else if (entry.compression === COMPRESSION_NONE) {
        if (entry.offset + BigInt(hunkBytes) > BigInt(fileSize)) {return null;}
        decoded = await readExact(handle, Number(entry.offset), hunkBytes);
      } else if (entry.compression <= 3) {
        if (entry.length < 1 || entry.length > hunkBytes || entry.offset + BigInt(entry.length) > BigInt(fileSize)) {return null;}
        const raw = await readExact(handle, Number(entry.offset), entry.length);
        if (!raw) {return null;}
        try {decoded = decodeChdHunk(compressors[entry.compression], raw, hunkBytes);}
        catch {return null;}
      }
    }
    if (!decoded) {return null;}
    hunkCache.set(hunkIndex, decoded);
    return decoded;
  };

  const unitsPerHunk = hunkBytes / unitBytes;
  return {
    unitBytes,
    async readUnit(lba) {
      const hunkIndex = Math.floor(lba / unitsPerHunk);
      const unitInHunk = lba % unitsPerHunk;
      const hunk = await readHunk(hunkIndex);
      if (!hunk) {return null;}
      const start = unitInHunk * unitBytes;
      return hunk.subarray(start, start + unitBytes);
    },
  };
}

/**
 * Inspect bounded ISO-9660 SYSTEM.CNF evidence from a PlayStation 2 disc image
 * (`.iso`, `.bin`, `.img`, or CHD v5) to identify Mainland China (`SCCS`/`SLCS`) titles.
 * Unsupported containers or codecs return `null` cleanly so callers fall back to default BIOS.
 */
export async function readPs2RegionFromDisc(handle, fileSize, logicalKey) {
  const lower = logicalKey.toLowerCase();
  if (lower.endsWith(".chd")) {
    const reader = await openChdV5UnitReader(handle, fileSize);
    if (!reader) {return null;}
    if (reader.unitBytes === ISO_SECTOR_BYTES) {
      return detectFromSectorReader([lba => reader.readUnit(lba)]);
    }
    return detectFromSectorReader([
      async lba => {
        const unit = await reader.readUnit(lba);
        return unit ? unit.subarray(16, 16 + ISO_SECTOR_BYTES) : null;
      },
      async lba => {
        const unit = await reader.readUnit(lba);
        return unit ? unit.subarray(24, 24 + ISO_SECTOR_BYTES) : null;
      },
    ]);
  }
  if (!/\.(?:iso|bin|img)$/u.test(lower)) {return null;}
  const rawReader = (sectorSize, dataOffset) => async lba => {
    const pos = lba * sectorSize + dataOffset;
    if (pos + ISO_SECTOR_BYTES > fileSize) {return null;}
    return readExact(handle, pos, ISO_SECTOR_BYTES);
  };
  return detectFromSectorReader([
    rawReader(ISO_SECTOR_BYTES, 0),
    rawReader(RAW_CD_SECTOR_BYTES, 16),
    rawReader(RAW_CD_SECTOR_BYTES, 24),
  ]);
}
