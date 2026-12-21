import {createHash} from "node:crypto";
import {inflateSync} from "node:zlib";
import {safePath} from "../runtime-archive-input.mjs";
import {decodeMolebox, moleboxKey, moleboxLimits, readMoleboxAt, requireMolebox} from "./molebox-codec.mjs";

const STUB_SIG = Buffer.from("e80000000060e84f000000", "hex");
const CHUNK_SIZE = 0x10000;
const MAX_EXE_SCAN = 32 * 1024 * 1024;
const MAX_STAGE_PACKED = 4 * 1024 * 1024;
const CONFIG_OFFSET = 0x32;
const CONFIG_SIZE = 512;
const FOOTER_SIZE = 44;
const utf8 = new TextDecoder("utf-8", {fatal: true});
const gbk = new TextDecoder("gb18030", {fatal: false});

function parsePe32Sections(exe) {
  if (exe.length < 0x100 || exe[0] !== 0x4d || exe[1] !== 0x5a) {return null;}
  const pe = exe.readUInt32LE(0x3c);
  if (pe + 0x58 > exe.length || exe.readUInt32LE(pe) !== 0x00004550) {return null;}
  const nsec = exe.readUInt16LE(pe + 6), optSize = exe.readUInt16LE(pe + 20);
  if (optSize < 0x40 || exe.readUInt16LE(pe + 24) !== 0x10b) {return null;}
  const imageBase = exe.readUInt32LE(pe + 0x34), table = pe + 24 + optSize;
  if (table + nsec * 40 > exe.length) {return null;}
  const sections = [];
  for (let i = 0; i < nsec; i++) {
    const o = table + i * 40;
    sections.push({
      vsize: exe.readUInt32LE(o + 8), va: exe.readUInt32LE(o + 12),
      rsize: exe.readUInt32LE(o + 16), raw: exe.readUInt32LE(o + 20),
    });
  }
  const cert = optSize >= 0x80 && pe + 0xa0 <= exe.length
    ? {offset: exe.readUInt32LE(pe + 0x98), size: exe.readUInt32LE(pe + 0x9c)}
    : null;
  return {imageBase, sections, cert: cert && cert.offset > 0 && cert.size > 0 ? cert : null};
}

function rawToVa(rawOffset, pe) {
  for (const sec of pe.sections) {
    if (rawOffset >= sec.raw && rawOffset < sec.raw + sec.rsize) {
      return (pe.imageBase + sec.va + (rawOffset - sec.raw)) >>> 0;
    }
  }
  return null;
}

function vaToRaw(va, pe) {
  const rva = va >= pe.imageBase ? (va - pe.imageBase) >>> 0 : va >>> 0;
  for (const sec of pe.sections) {
    const span = Math.max(sec.vsize, sec.rsize);
    if (rva >= sec.va && rva < sec.va + span) {
      const offset = sec.raw + (rva - sec.va);
      return offset < sec.raw + sec.rsize ? offset : null;
    }
  }
  return null;
}

function lcgXorDwords(buf, seed, addConst) {
  let state = seed >>> 0;
  for (let i = 0; i + 4 <= buf.length; i += 4) {
    state = (Math.imul(state, 0x19660d) + addConst) >>> 0;
    buf.writeUInt32LE((buf.readUInt32LE(i) ^ state) >>> 0, i);
  }
}

export function decompressLzssOkumura(src, unpackedSize) {
  requireMolebox(unpackedSize > 0 && unpackedSize <= moleboxLimits.stage, "RUNTIME_MOLEBOX_LIMIT");
  const ring = Buffer.alloc(4096, 0x20), out = Buffer.alloc(unpackedSize);
  let r = 0xfee, si = 0, oi = 0, flags = 0;
  while (oi < unpackedSize && si < src.length) {
    flags >>>= 1;
    if ((flags & 0x100) === 0) {flags = src[si++] | 0xff00;}
    if (flags & 1) {
      requireMolebox(si < src.length);
      const b = src[si++];
      out[oi++] = b; ring[r] = b; r = (r + 1) & 0xfff;
    } else {
      requireMolebox(si + 1 < src.length);
      const b1 = src[si++], b2 = src[si++], pos = b1 | ((b2 & 0xf0) << 4), len = (b2 & 0x0f) + 3;
      for (let k = 0; k < len && oi < unpackedSize; k++) {
        const b = ring[(pos + k) & 0xfff];
        out[oi++] = b; ring[r] = b; r = (r + 1) & 0xfff;
      }
    }
  }
  requireMolebox(oi === unpackedSize);
  return out;
}

function ideaMul(a, b) {
  const x = (a & 0xffff) || 0x10000, y = (b & 0xffff) || 0x10000;
  const prod = Number((BigInt(x) * BigInt(y)) % 65537n);
  return prod === 0x10000 ? 0 : prod;
}

function ideaMulInv(x) {
  let a = x & 0xffff;
  if (a <= 1) {return a;}
  let t1 = Math.floor(0x10001 / a), y = 0x10001 % a;
  if (y === 1) {return (1 - t1) & 0xffff;}
  let t0 = 1;
  while (y !== 1) {
    let q = Math.floor(a / y);
    a %= y; t0 = (t0 + q * t1) & 0xffff;
    if (a === 1) {return t0;}
    q = Math.floor(y / a);
    y %= a; t1 = (t1 + q * t0) & 0xffff;
  }
  return (1 - t1) & 0xffff;
}

export function makeIdeaDecrypt(key16) {
  requireMolebox(key16.length >= 16);
  const ek = new Uint16Array(52);
  for (let i = 0; i < 8; i++) {ek[i] = key16.readUInt16BE(i * 2);}
  for (let i = 8; i < 52; i++) {
    const base = (i - 8) & ~7, j = i & 7;
    ek[i] = ((ek[base + ((j + 1) & 7)] << 9) | (ek[base + ((j + 2) & 7)] >>> 7)) & 0xffff;
  }
  const dk = new Uint16Array(52);
  dk[0] = ideaMulInv(ek[48]); dk[1] = (-ek[49]) & 0xffff; dk[2] = (-ek[50]) & 0xffff; dk[3] = ideaMulInv(ek[51]);
  for (let r = 0; r < 7; r++) {
    const o = 4 + r * 6, e = 42 - r * 6;
    dk[o] = ek[e + 4]; dk[o + 1] = ek[e + 5];
    dk[o + 2] = ideaMulInv(ek[e]); dk[o + 3] = (-ek[e + 2]) & 0xffff;
    dk[o + 4] = (-ek[e + 1]) & 0xffff; dk[o + 5] = ideaMulInv(ek[e + 3]);
  }
  dk[46] = ek[4]; dk[47] = ek[5];
  dk[48] = ideaMulInv(ek[0]); dk[49] = (-ek[1]) & 0xffff; dk[50] = (-ek[2]) & 0xffff; dk[51] = ideaMulInv(ek[3]);

  return bytes => {
    const out = Buffer.from(bytes), end = out.length & ~7;
    for (let off = 0; off < end; off += 8) {
      let x1 = out.readUInt16BE(off), x2 = out.readUInt16BE(off + 2);
      let x3 = out.readUInt16BE(off + 4), x4 = out.readUInt16BE(off + 6), k = 0;
      for (let r = 0; r < 8; r++) {
        x1 = ideaMul(x1, dk[k++]); x2 = (x2 + dk[k++]) & 0xffff;
        x3 = (x3 + dk[k++]) & 0xffff; x4 = ideaMul(x4, dk[k++]);
        let t0 = ideaMul(x1 ^ x3, dk[k++]);
        const t1 = ideaMul(((x2 ^ x4) + t0) & 0xffff, dk[k++]);
        t0 = (t0 + t1) & 0xffff;
        x1 ^= t1; x4 ^= t0; t0 ^= x2; x2 = x3 ^ t1; x3 = t0;
      }
      out.writeUInt16BE(ideaMul(x1, dk[48]), off);
      out.writeUInt16BE((x3 + dk[49]) & 0xffff, off + 2);
      out.writeUInt16BE((x2 + dk[50]) & 0xffff, off + 4);
      out.writeUInt16BE(ideaMul(x4, dk[51]), off + 6);
    }
    return out;
  };
}

function findSboxVa(stage) {
  const counts = new Map();
  for (let i = 0; i + 6 <= stage.length; i++) {
    if (stage[i] !== 0x8a) {continue;}
    const modrm = stage[i + 1];
    if ((modrm & 0xc0) !== 0x80 || (modrm & 7) > 3) {continue;}
    const va = stage.readUInt32LE(i + 2);
    if (va >= 0x400000 && va < 0x10000000) {counts.set(va, (counts.get(va) ?? 0) + 1);}
  }
  let best = null, bestCount = 0;
  for (const [va, count] of counts) {
    if (count > bestCount) {best = va; bestCount = count;}
  }
  return bestCount >= 8 ? best : null;
}

function readCString(buf, start, end) {
  const nul = buf.indexOf(0, start);
  const stop = nul === -1 || nul > end ? end : nul;
  if (stop <= start) {return "";}
  const slice = buf.subarray(start, stop);
  try {return utf8.decode(slice);} catch {return gbk.decode(slice);}
}

function makeFeistelDecrypt(pwd16, sbox) {
  const key60 = moleboxKey(pwd16);
  return bytes => {
    const aligned = bytes.length & ~7;
    if (aligned === 0) {return Buffer.from(bytes);}
    const head = decodeMolebox(bytes.subarray(0, aligned), key60, sbox, false);
    if (aligned === bytes.length) {return head;}
    return Buffer.concat([head, bytes.subarray(aligned)]);
  };
}

export async function inspectMolebox2Exe(handle, sizeBytes, signal) {
  const scanLen = Math.min(sizeBytes, MAX_EXE_SCAN);
  if (scanLen < 0x200) {return null;}
  const head = await readMoleboxAt(handle, sizeBytes, 0, Math.min(scanLen, 0x1000), signal);
  const pe = parsePe32Sections(head);
  if (!pe) {return null;}
  const peEnd = pe.sections.reduce((max, sec) => Math.max(max, sec.raw + sec.rsize), 0);
  if (peEnd <= 0 || peEnd > MAX_EXE_SCAN || peEnd > sizeBytes) {return null;}
  const exe = await readMoleboxAt(handle, sizeBytes, 0, peEnd, signal);
  const idx = exe.indexOf(STUB_SIG);
  if (idx < 0 || idx + 0x5f + 12 > exe.length) {return null;}
  const hdrRaw = idx + 0x5f, hdrVa = rawToVa(hdrRaw, pe);
  if (hdrVa === null) {return null;}
  const unpacked = exe.readUInt32LE(hdrRaw), packed = exe.readUInt32LE(hdrRaw + 4);
  if (unpacked < CONFIG_OFFSET + CONFIG_SIZE || unpacked > moleboxLimits.stage ||
      packed === 0 || packed > MAX_STAGE_PACKED || hdrRaw + 12 + packed > exe.length) {return null;}
  const startVa = (hdrVa + 12) & ~3, startRaw = hdrRaw + (startVa - hdrVa);
  const alignedLen = Math.min(exe.length - startRaw, ((hdrRaw + 12 + packed - startRaw) + 3) & ~3);
  const work = Buffer.from(exe.subarray(startRaw, startRaw + alignedLen));
  lcgXorDwords(work, hdrVa, 0x3c6ef375);
  const skip = hdrRaw + 12 - startRaw;
  const stage = decompressLzssOkumura(work.subarray(skip, skip + packed), unpacked);
  const cfg = Buffer.from(stage.subarray(CONFIG_OFFSET, CONFIG_OFFSET + CONFIG_SIZE));
  lcgXorDwords(cfg, (hdrVa + CONFIG_OFFSET) >>> 0, 0x3c6ef35f);
  if (cfg.readUInt32LE(0) !== 0xf3) {return null;}

  const pwd16 = Buffer.from(cfg.subarray(0x20, 0x30));
  const xorByte = stage[0x1c];
  const packageName = readCString(cfg, 0x30, 0x71);
  const externalMask = readCString(cfg, 0x71, 0x100);
  const sboxVa = findSboxVa(stage);
  if (sboxVa !== null) {
    const sboxRaw = vaToRaw(sboxVa, pe);
    requireMolebox(sboxRaw !== null && sboxRaw + 256 <= exe.length);
    const sbox = Buffer.from(exe.subarray(sboxRaw, sboxRaw + 256));
    requireMolebox(new Set(sbox).size === 256);
    return {format: "molebox2-feistel", decrypt: makeFeistelDecrypt(pwd16, sbox), xorByte, packageName, externalMask, cert: pe.cert};
  }
  return {format: "molebox2-idea", decrypt: makeIdeaDecrypt(pwd16), xorByte, packageName, externalMask, cert: pe.cert};
}

function decodeEntryName(raw, offset) {
  const end = raw.indexOf(0, offset);
  requireMolebox(end > offset, "RUNTIME_MOLEBOX_PATH_INVALID");
  const slice = raw.subarray(offset, end);
  let text;
  try {text = utf8.decode(slice);} catch {text = gbk.decode(slice);}
  const name = text.replace(/\\/gu, "/");
  requireMolebox(safePath(name) && !name.split("/").some(part => part.toLowerCase() === ".retrom"), "RUNTIME_MOLEBOX_PATH_INVALID");
  return name;
}

async function inspectMolebox2AtEnd(handle, endOffset, profile, signal) {
  if (endOffset < FOOTER_SIZE + 8) {return null;}
  const footer = await readMoleboxAt(handle, endOffset, endOffset - FOOTER_SIZE, FOOTER_SIZE, signal);
  const dirSize = footer.readUInt32LE(0), dirOffset = footer.readUInt32LE(8);
  const namesSize = footer.readUInt32LE(12), fileCount = footer.readUInt32LE(16), archSize = footer.readUInt32LE(20);
  if (archSize !== endOffset || fileCount === 0 || fileCount > moleboxLimits.entries ||
      dirSize === 0 || (dirSize & 7) !== 0 || dirSize > moleboxLimits.metadata ||
      dirOffset + dirSize > endOffset - FOOTER_SIZE || namesSize + fileCount * 16 > dirSize) {return null;}
  const dirRaw = await readMoleboxAt(handle, endOffset, dirOffset, dirSize, signal);
  const plain = profile.decrypt(dirRaw);
  const expectedMd5 = footer.subarray(24, 40);
  if (!createHash("md5").update(plain).digest().equals(expectedMd5)) {return null;}
  const rows = [];
  for (let i = 0; i < fileCount; i++) {
    const at = namesSize + i * 16;
    const nameOffset = plain.readUInt32LE(at), dataOffset = plain.readUInt32LE(at + 4);
    const entrySize = plain.readUInt32LE(at + 8), flags = plain.readUInt32LE(at + 12);
    requireMolebox(nameOffset < namesSize && entrySize <= moleboxLimits.file);
    if (flags & 1) {
      const mode = flags & 0x30;
      requireMolebox(mode === 0x10 || mode === 0x30, "RUNTIME_MOLEBOX_UNSUPPORTED");
    }
    const name = decodeEntryName(plain, nameOffset);
    const chunkCount = entrySize === 0 ? 0 : Math.ceil(entrySize / CHUNK_SIZE);
    const tableOffset = dataOffset - chunkCount * 4;
    requireMolebox(tableOffset >= 0 && dataOffset <= dirOffset);
    rows.push({name, dataOffset, tableOffset, chunkCount, sizeBytes: entrySize, flags, dirOffset});
  }
  return {rows, signature: footer.readUInt32LE(40), fileCount};
}

export async function inspectMolebox2Package(handle, sizeBytes, profile, signal, {inlineExe = false} = {}) {
  const direct = await inspectMolebox2AtEnd(handle, sizeBytes, profile, signal);
  if (direct) {return direct;}
  // Authenticode-signed MoleBox 2.x EXEs append an 8-byte-aligned PE Security
  // Directory certificate table after the MoleBox archive footer.
  if (!inlineExe || !profile.cert || profile.cert.offset + profile.cert.size !== sizeBytes) {return null;}
  const certStart = profile.cert.offset;
  if (certStart < FOOTER_SIZE + 8) {return null;}
  const padProbe = await readMoleboxAt(handle, sizeBytes, certStart - 7, 7, signal);
  for (let pad = 0; pad <= 7; pad++) {
    if (pad > 0 && padProbe[7 - pad] !== 0) {break;}
    const found = await inspectMolebox2AtEnd(handle, certStart - pad, profile, signal);
    if (found) {return found;}
  }
  return null;
}

export async function* molebox2Resource(handle, sizeBytes, row, profile, signal) {
  if (row.sizeBytes === 0) {return;}
  const table = await readMoleboxAt(handle, sizeBytes, row.tableOffset, row.chunkCount * 4, signal);
  const mode = (row.flags & 1) ? (row.flags & 0x30) : 0;
  let pos = row.dataOffset, written = 0;
  for (let i = 0; i < row.chunkCount; i++) {
    signal?.throwIfAborted();
    const rawLen = table.readUInt32LE(i * 4);
    const uncompressed = Boolean(rawLen & 0x80000000);
    const storedLen = rawLen & 0x7fffffff;
    requireMolebox(storedLen > 0 && pos + storedLen <= row.dirOffset);
    let chunk = await readMoleboxAt(handle, sizeBytes, pos, storedLen, signal);
    pos += storedLen;
    if (mode === 0x10) {
      chunk = Buffer.from(chunk);
      for (let j = 0; j < chunk.length; j++) {chunk[j] ^= profile.xorByte;}
    } else if (mode === 0x30) {
      chunk = profile.decrypt(chunk);
    }
    const expected = Math.min(CHUNK_SIZE, row.sizeBytes - written);
    if (!uncompressed) {
      try {chunk = inflateSync(chunk, {maxOutputLength: expected});}
      catch {throw new Error("RUNTIME_MOLEBOX_INVALID");}
    }
    requireMolebox(chunk.length === expected);
    written += chunk.length;
    yield chunk;
  }
  requireMolebox(written === row.sizeBytes);
}
