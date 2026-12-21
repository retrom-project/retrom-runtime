import {createWriteStream} from "node:fs";
import {mkdir, rm} from "node:fs/promises";
import {dirname} from "node:path";
import {createInflate} from "node:zlib";
import {readLocatorRange} from "./artemis-pfs.mjs";
import {requireLocator} from "../runtime-archive-input.mjs";

export const VF_SPLIT_PART_SIZE = 1024 * 1024 * 1024; // 1 GiB
export const VF_COMPRESS = Object.freeze({
  ZLIB: 0,
  NONE: 1,
  ENCRYPTED: 2,
  ENCRYPTED_ZLIB: 3,
});

const XOR_SEED = 0x75d6ee39;
const SCRAMBLE_KEY = 0xf8ea;
const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024;
const MAX_ENTRY_COUNT = 1_000_000;
const MAX_COMPRESSED_ENTRY_BYTES = 512 * 1024 * 1024;
const MAX_UNCOMPRESSED_ENTRY_BYTES = 1024 * 1024 * 1024;
const STREAM_CHUNK_BYTES = 4 * 1024 * 1024;
const shiftJisDecoder = new TextDecoder("shift-jis");

export function normalizeLivemakerKey(raw) {
  let key = String(raw ?? "").replace(/\\/g, "/").replace(/^\/+/, "");
  while (key.startsWith("./")) {key = key.slice(2);}
  return key.replace(/\/+/g, "/").toLowerCase();
}

function isRetromPath(path) {
  return path.replace(/\\/g, "/").split("/").some(part => part.toLowerCase() === ".retrom");
}

function isContainerOrSystemFile(relPath) {
  const lower = relPath.replace(/\\/g, "/").toLowerCase();
  const base = lower.slice(lower.lastIndexOf("/") + 1);
  if (base === "save.dat" || base === "install.dat" || base === "install.exe" || base === "uninstall.exe") {
    return true;
  }
  const dot = base.lastIndexOf(".");
  if (dot >= 0) {
    const ext = base.slice(dot + 1);
    if (ext === "exe" || ext === "dll" || ext === "dat" || ext === "ext" || /^\d{3}$/u.test(ext)) {
      return true;
    }
  }
  return false;
}

class Obfuscator {
  constructor(seed = XOR_SEED) {
    this.key = 0;
    this.seed = seed;
  }
  next() {
    this.key = (this.key * 5 + this.seed) >>> 0;
    return this.key;
  }
}

function truncatedError() {
  const err = new Error("LIVEMAKER_VF_TRUNCATED");
  err.code = "VF_TRUNCATED";
  return err;
}

export function parseVfDirectory(buf) {
  let pos = 0;
  const take = n => {
    if (n < 0 || pos + n > buf.length) {throw truncatedError();}
    const slice = buf.subarray(pos, pos + n);
    pos += n;
    return slice;
  };
  const u32 = () => {
    const s = take(4);
    return s.readUInt32LE(0);
  };
  const u8 = () => take(1)[0];

  const sig = take(2);
  if (sig[0] !== 0x76 || sig[1] !== 0x66) {throw new Error("LIVEMAKER_VF_INVALID_SIGNATURE");}
  const version = u32();
  if (version < 100) {throw new Error(`LIVEMAKER_VF_UNSUPPORTED_VERSION:${version}`);}
  const count = u32();
  if (count > MAX_ENTRY_COUNT) {throw new Error("LIVEMAKER_VF_ENTRY_LIMIT");}

  const obNames = new Obfuscator();
  const names = new Array(count);
  for (let i = 0; i < count; i++) {
    const len = u32();
    const raw = take(len);
    const dec = Buffer.allocUnsafe(len);
    for (let j = 0; j < len; j++) {dec[j] = raw[j] ^ (obNames.next() & 0xff);}
    names[i] = shiftJisDecoder.decode(dec);
  }

  const obLo = new Obfuscator();
  const obHi = new Obfuscator();
  const offsets = new Array(count + 1);
  let carry = 0;
  for (let i = 0; i <= count; i++) {
    const lo = (u32() ^ obLo.next()) >>> 0;
    u32(); // offset_high (sign-extended int32 in v101+ or high word); advance obHi to keep parity
    if (version >= 101) {obHi.next();}
    if (i > 0 && carry + lo < offsets[i - 1]) {
      carry += 0x100000000;
    }
    offsets[i] = carry + lo;
  }

  const comp = new Array(count);
  for (let i = 0; i < count; i++) {comp[i] = u8();}
  const unk1 = new Array(count);
  for (let i = 0; i < count; i++) {unk1[i] = u32();}
  const checksums = new Array(count);
  for (let i = 0; i < count; i++) {checksums[i] = u32();}
  const encryptFlags = new Array(count);
  for (let i = 0; i < count; i++) {encryptFlags[i] = u8();}

  const entries = new Array(count);
  for (let i = 0; i < count; i++) {
    entries[i] = {
      name: names[i],
      offset: offsets[i],
      size: Math.max(0, offsets[i + 1] - offsets[i]),
      compress: comp[i],
      unk1: unk1[i],
      checksum: checksums[i],
      encryptFlag: encryptFlags[i],
    };
  }
  return {version, entries};
}

class Scramble {
  constructor(seed) {
    let cur = (seed === 0 ? 0xffffffff : seed) >>> 0;
    this.state = new Uint32Array(5);
    for (let i = 0; i < 5; i++) {
      cur = (cur ^ ((cur << 13) >>> 0)) >>> 0;
      cur = (cur ^ (cur >>> 17)) >>> 0;
      cur = (cur ^ ((cur << 5) >>> 0)) >>> 0;
      this.state[i] = cur;
    }
    for (let i = 0; i < 19; i++) {this.rand();}
  }
  rand() {
    const s = this.state;
    const x =
      BigInt(s[3]) * 0x7dd4ffc7n +
      BigInt(s[2]) * 0x5d4n +
      BigInt(s[1]) * 0x6f0n +
      BigInt(s[0]) * 0x13fbn +
      BigInt(s[4]);
    s[4] = Number((x >> 32n) & 0xffffffffn);
    s[3] = s[2];
    s[2] = s[1];
    s[1] = s[0];
    s[0] = Number(x & 0xffffffffn);
    return s[0];
  }
  randint(low, high) {
    const f = this.rand() / 4294967296.0;
    return low + Math.trunc(f * (high - low + 1));
  }
}

export function unscrambleVf(data) {
  if (data.length < 8) {return Buffer.from(data);}
  const chunk = data.readInt32LE(0);
  const seed = data.readUInt32LE(4);
  if (chunk <= 0) {throw new Error("LIVEMAKER_VF_SCRAMBLE_INVALID");}
  const body = data.subarray(8);
  const total = Math.ceil(body.length / chunk);
  if (total > 10_000_000) {throw new Error("LIVEMAKER_VF_SCRAMBLE_LIMIT");}
  const sc = new Scramble((seed ^ SCRAMBLE_KEY) >>> 0);
  const values = Array.from({length: total}, (_, i) => i);
  const seq = new Array(total);
  for (let i = 0; i < total; i++) {
    const n = values.length === 1 ? 0 : sc.randint(0, values.length - 2);
    const chosen = values.splice(n, 1)[0];
    seq[chosen] = i;
  }
  const out = Buffer.allocUnsafe(body.length);
  let pos = 0;
  for (let idx = 0; idx < total; idx++) {
    const off = seq[idx] * chunk;
    const end = Math.min(off + chunk, body.length);
    if (off < end) {
      body.copy(out, pos, off, end);
      pos += end - off;
    }
  }
  if (pos !== body.length) {throw new Error("LIVEMAKER_VF_SCRAMBLE_MISMATCH");}
  return out;
}

export async function openLivemakerVf(primaryFile, primaryLocator, lookupByLower, signal) {
  signal?.throwIfAborted();
  const len = primaryFile.sizeBytes;
  if (len < 10) {return null;}
  const head = await readLocatorRange(primaryLocator, 0, 2);
  let isExe = false;
  let archiveOffset = 0;
  if (head.length === 2 && head[0] === 0x4d && head[1] === 0x5a) {
    // MZ executable: check trailing <u32 offset>lv
    const tail = await readLocatorRange(primaryLocator, len - 6, 6);
    if (tail.length !== 6 || tail[4] !== 0x6c || tail[5] !== 0x76) {return null;}
    archiveOffset = tail.readUInt32LE(0);
    isExe = true;
  } else if (head.length === 2 && head[0] === 0x76 && head[1] === 0x66) {
    archiveOffset = 0;
    isExe = false;
  } else {
    return null;
  }
  if (archiveOffset >= len) {return null;}

  const available = len - archiveOffset;
  let want = 64 * 1024;
  let parsed = null;
  while (true) {
    signal?.throwIfAborted();
    const take = Math.min(want, available, MAX_DIRECTORY_BYTES);
    const dirBuf = await readLocatorRange(primaryLocator, archiveOffset, take);
    try {
      parsed = parseVfDirectory(dirBuf);
      break;
    } catch (err) {
      if (err?.code === "VF_TRUNCATED" && take < available && take < MAX_DIRECTORY_BYTES) {
        want *= 4;
        continue;
      }
      return null;
    }
  }

  const path = primaryFile.logicalKey;
  const dot = path.lastIndexOf(".");
  const baseNoExt = dot >= 0 ? path.slice(0, dot) : path;
  const ext = dot >= 0 ? path.slice(dot + 1).toLowerCase() : "";
  const split = !isExe && (ext === "dat" || ext === "ext");
  const parts = [];
  const sourceKeys = [path];

  if (split) {
    if (ext === "ext") {
      const datPart = lookupByLower.get(`${baseNoExt}.dat`.toLowerCase());
      if (!datPart) {return null;}
      parts.push(datPart);
      sourceKeys.push(datPart.file.logicalKey);
    } else {
      parts.push({file: primaryFile, locator: primaryLocator});
    }
    for (let i = 1; i < 100; i++) {
      const partName = `${baseNoExt}.${String(i).padStart(3, "0")}`.toLowerCase();
      const found = lookupByLower.get(partName);
      if (!found) {break;}
      parts.push(found);
      sourceKeys.push(found.file.logicalKey);
    }
  } else {
    parts.push({file: primaryFile, locator: primaryLocator});
  }

  return {
    logicalKey: path,
    version: parsed.version,
    isExe,
    split,
    archiveOffset,
    entries: parsed.entries,
    parts,
    sourceKeys: [...new Set(sourceKeys)],
  };
}

export async function readVfRawRange(vf, relOffset, length, signal) {
  signal?.throwIfAborted();
  if (length <= 0) {return Buffer.alloc(0);}
  let off = vf.archiveOffset + relOffset;
  if (!vf.split) {
    const chunk = await readLocatorRange(vf.parts[0].locator, off, length);
    if (chunk.length !== length) {throw new Error("LIVEMAKER_VF_READ_EOF");}
    return chunk;
  }
  const out = Buffer.allocUnsafe(length);
  let done = 0;
  while (done < length) {
    signal?.throwIfAborted();
    const idx = Math.floor(off / VF_SPLIT_PART_SIZE);
    const within = off % VF_SPLIT_PART_SIZE;
    const part = vf.parts[idx];
    if (!part) {throw new Error("LIVEMAKER_VF_SPLIT_PART_MISSING");}
    const take = Math.min(VF_SPLIT_PART_SIZE - within, length - done);
    const chunk = await readLocatorRange(part.locator, within, take);
    if (chunk.length !== take) {throw new Error("LIVEMAKER_VF_READ_EOF");}
    chunk.copy(out, done);
    done += take;
    off += take;
  }
  return out;
}

export async function readVfEntryHead(vf, entry, maxBytes, signal) {
  if (entry.compress !== VF_COMPRESS.NONE || entry.size <= 0) {return null;}
  const take = Math.min(maxBytes, entry.size);
  return readVfRawRange(vf, entry.offset, take, signal);
}

async function writeBufferChunksToStream(writer, buf) {
  if (!buf.length) {return;}
  if (!writer.write(buf)) {
    await new Promise((resolve, reject) => {
      writer.once("drain", resolve);
      writer.once("error", reject);
    });
  }
}

export async function extractVfEntryToFile(vf, entry, destPath, signal) {
  signal?.throwIfAborted();
  await mkdir(dirname(destPath), {recursive: true});
  if (entry.compress === VF_COMPRESS.NONE) {
    const writer = createWriteStream(destPath, {flags: "wx", mode: 0o600});
    try {
      let pos = 0;
      while (pos < entry.size) {
        signal?.throwIfAborted();
        const take = Math.min(STREAM_CHUNK_BYTES, entry.size - pos);
        const chunk = await readVfRawRange(vf, entry.offset + pos, take, signal);
        await writeBufferChunksToStream(writer, chunk);
        pos += chunk.length;
      }
      await new Promise((resolve, reject) => writer.end(err => err ? reject(err) : resolve()));
      return entry.size;
    } catch (err) {
      writer.destroy();
      await rm(destPath, {force: true});
      throw err;
    }
  }

  if (entry.compress !== VF_COMPRESS.ZLIB &&
      entry.compress !== VF_COMPRESS.ENCRYPTED &&
      entry.compress !== VF_COMPRESS.ENCRYPTED_ZLIB) {
    throw new Error(`LIVEMAKER_VF_UNSUPPORTED_COMPRESS:${entry.compress}`);
  }
  if (entry.size > MAX_COMPRESSED_ENTRY_BYTES) {
    throw new Error("LIVEMAKER_VF_ENTRY_TOO_LARGE");
  }
  const raw = await readVfRawRange(vf, entry.offset, entry.size, signal);
  const payload = (entry.compress === VF_COMPRESS.ENCRYPTED || entry.compress === VF_COMPRESS.ENCRYPTED_ZLIB)
    ? unscrambleVf(raw)
    : raw;

  if (entry.compress === VF_COMPRESS.ENCRYPTED) {
    const writer = createWriteStream(destPath, {flags: "wx", mode: 0o600});
    try {
      await writeBufferChunksToStream(writer, payload);
      await new Promise((resolve, reject) => writer.end(err => err ? reject(err) : resolve()));
      return payload.length;
    } catch (err) {
      writer.destroy();
      await rm(destPath, {force: true});
      throw err;
    }
  }

  // ZLIB or ENCRYPTED_ZLIB: stream-inflate with strict output size bound.
  const writer = createWriteStream(destPath, {flags: "wx", mode: 0o600});
  const inflate = createInflate();
  let totalWritten = 0;
  try {
    await new Promise((resolve, reject) => {
      let settled = false;
      const fail = err => {
        if (settled) {return;}
        settled = true;
        inflate.destroy();
        writer.destroy();
        reject(err);
      };
      const onAbort = () => fail(signal.reason);
      signal?.addEventListener("abort", onAbort, {once: true});
      const done = () => {
        signal?.removeEventListener("abort", onAbort);
        if (!settled) {settled = true; resolve();}
      };
      inflate.on("data", chunk => {
        totalWritten += chunk.length;
        if (totalWritten > MAX_UNCOMPRESSED_ENTRY_BYTES) {
          fail(new Error("LIVEMAKER_VF_ENTRY_TOO_LARGE"));
          return;
        }
        if (!writer.write(chunk)) {
          inflate.pause();
          writer.once("drain", () => inflate.resume());
        }
      });
      inflate.on("error", fail);
      writer.on("error", fail);
      inflate.on("end", () => writer.end());
      writer.on("finish", done);
      inflate.end(payload);
    });
    return totalWritten;
  } catch (err) {
    await rm(destPath, {force: true});
    throw err;
  }
}

function vfLooksLikeGameArchive(vf) {
  return vf.entries.some(e => {
    const lower = e.name.toLowerCase();
    return lower.endsWith(".lpb") || lower.endsWith(".lsb");
  });
}

export async function scanLivemakerVfs(context, projectRoot) {
  const cleanFiles = [];
  const lookupByLower = new Map();
  for (const file of context.files) {
    if (!file.logicalKey.startsWith(projectRoot) || isRetromPath(file.logicalKey)) {continue;}
    const locator = requireLocator(context, file);
    const item = {file, locator};
    cleanFiles.push(item);
    lookupByLower.set(file.logicalKey.toLowerCase(), item);
  }

  const candidates = [];
  for (const item of cleanFiles) {
    const rel = item.file.logicalKey.slice(projectRoot.length);
    const lower = rel.toLowerCase();
    const base = lower.slice(lower.lastIndexOf("/") + 1);
    if (base === "save.dat" || base === "install.dat" || base === "install.exe" || base === "uninstall.exe") {continue;}
    let prio = -1;
    if (base.endsWith(".ext")) {prio = 0;}
    else if (base.endsWith(".dat")) {prio = 1;}
    else if (base.endsWith(".exe")) {prio = 2;}
    if (prio < 0) {continue;}
    const depth = rel.split("/").length - 1;
    candidates.push({depth, prio, key: item.file.logicalKey, item});
  }
  candidates.sort((a, b) => a.depth - b.depth || a.prio - b.prio || Buffer.from(a.key).compare(Buffer.from(b.key)));

  let chosenVf = null;
  let fallbackVf = null;
  for (const candidate of candidates) {
    context.signal?.throwIfAborted();
    const vf = await openLivemakerVf(candidate.item.file, candidate.item.locator, lookupByLower, context.signal);
    if (!vf) {continue;}
    if (vfLooksLikeGameArchive(vf)) {
      chosenVf = vf;
      break;
    }
    fallbackVf ??= vf;
  }
  chosenVf ??= fallbackVf;

  const vfPrefix = chosenVf
    ? chosenVf.logicalKey.slice(0, chosenVf.logicalKey.lastIndexOf("/") + 1)
    : projectRoot;

  const entries = new Map();
  if (chosenVf) {
    for (const entry of chosenVf.entries) {
      const normKey = normalizeLivemakerKey(entry.name);
      if (!normKey) {continue;}
      entries.set(normKey, {
        kind: "vf",
        key: normKey,
        name: entry.name,
        vf: chosenVf,
        entry,
        size: entry.size,
        sourceKeys: chosenVf.sourceKeys,
      });
    }
  }

  for (const {file, locator} of cleanFiles) {
    if (!file.logicalKey.startsWith(vfPrefix)) {continue;}
    const rel = file.logicalKey.slice(vfPrefix.length);
    if (!rel || (chosenVf && isContainerOrSystemFile(rel))) {continue;}
    const normKey = normalizeLivemakerKey(rel);
    if (!normKey) {continue;}
    entries.set(normKey, {
      kind: "loose",
      key: normKey,
      name: rel,
      file,
      locator,
      size: file.sizeBytes,
      sourceKeys: [file.logicalKey],
    });
  }

  return {vf: chosenVf, entries};
}
