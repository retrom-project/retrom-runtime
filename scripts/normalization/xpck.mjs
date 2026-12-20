import {zstdDecompressSync} from "node:zlib";
import {openContent, contentStream} from "../runtime-host-content.mjs";
import {requireLocator, safePath, sha256} from "../runtime-archive-input.mjs";
import {normalizationDestination as destination, verifyNormalizationSource as verifySource} from "./output.mjs";

const MAGIC = Buffer.from("XPCK", "ascii");
const MAX_INDEX_BYTES = 64 * 1024 * 1024;
const MAX_DLL_BYTES = 16 * 1024 * 1024;
const MAX_SEGMENT_ZSTD = 64 * 1024 * 1024;
const MAX_FILES = 10_000;
const STREAM_CHUNK = 1024 * 1024;
const utf8 = new TextDecoder("utf-8", {fatal: true});
const compare = (a, b) => Buffer.from(a).compare(Buffer.from(b));
const fact = file => ({logicalKey: file.logicalKey, sizeBytes: file.sizeBytes, sha256: file.sha256});
const rootOf = key => key.slice(0, key.lastIndexOf("/") + 1);

function requireXpck(condition, code = "RUNTIME_XPCK_INVALID") {
  if (!condition) {throw new Error(code);}
}

async function readAt(handle, sizeBytes, offset, length, signal) {
  signal?.throwIfAborted();
  requireXpck(Number.isSafeInteger(offset) && Number.isSafeInteger(length) && offset >= 0 && length >= 0 && offset <= sizeBytes && length <= sizeBytes - offset);
  const bytes = Buffer.alloc(length);
  for (let at = 0; at < length;) {
    signal?.throwIfAborted();
    const {bytesRead} = await handle.read(bytes, at, length - at, offset + at);
    requireXpck(bytesRead > 0);
    at += bytesRead;
  }
  return bytes;
}

function readU64Safe(buf, offset) {
  const value = buf.readBigUInt64LE(offset);
  requireXpck(value <= BigInt(Number.MAX_SAFE_INTEGER), "RUNTIME_XPCK_LIMIT");
  return Number(value);
}

function parseEntry(body, indexOffset) {
  let info = null, segm = null;
  for (let at = 0; at < body.length;) {
    requireXpck(at + 12 <= body.length);
    const tag = body.toString("ascii", at, at + 4), len = readU64Safe(body, at + 4), start = at + 12;
    requireXpck(len <= body.length - start);
    const sub = body.subarray(start, start + len);
    if (tag === "info") {requireXpck(!info); info = sub;}
    else if (tag === "segm") {requireXpck(!segm); segm = sub;}
    at = start + len;
  }
  requireXpck(info && info.length >= 14 && segm && segm.length > 0 && segm.length % 16 === 0);
  const flags = info.readUInt32LE(0), origSize = info.readUInt32LE(4), packedSize = info.readUInt32LE(8), nameLen = info.readUInt16LE(12);
  requireXpck(flags === 0, "RUNTIME_XPCK_UNSUPPORTED");
  requireXpck(14 + nameLen === info.length && nameLen > 0 && nameLen <= 4096);
  let name;
  try {name = utf8.decode(info.subarray(14, 14 + nameLen)).replace(/\\/gu, "/");}
  catch {throw new Error("RUNTIME_XPCK_INVALID");}
  requireXpck(safePath(name) && !name.split("/").some(part => part.toLowerCase() === ".retrom"), "RUNTIME_XPCK_PATH_INVALID");
  const segments = [];
  let sumOrig = 0, sumPacked = 0;
  for (let i = 0; i < segm.length; i += 16) {
    const mode = segm.readUInt32LE(i), offset = segm.readUInt32LE(i + 4);
    const segOrig = segm.readUInt32LE(i + 8), segPacked = segm.readUInt32LE(i + 12);
    requireXpck(mode === 0 || mode === 2, "RUNTIME_XPCK_UNSUPPORTED");
    requireXpck(mode === 2 ? segOrig <= MAX_SEGMENT_ZSTD : segOrig === segPacked);
    requireXpck(offset >= 14 && offset <= indexOffset && segPacked <= indexOffset - offset);
    sumOrig += segOrig; sumPacked += segPacked;
    segments.push({mode, offset, origSize: segOrig, packedSize: segPacked});
  }
  requireXpck(sumOrig === origSize && sumPacked === packedSize);
  return {name, sizeBytes: origSize, segments};
}

async function inspectXpck(context, file) {
  if (file.sizeBytes < 31) {return null;}
  const locator = requireLocator(context, file), handle = await openContent(locator);
  try {
    const head = await readAt(handle, locator.sizeBytes, 0, 14, context.signal);
    if (!head.subarray(0, 4).equals(MAGIC)) {return null;}
    const version = head.readUInt32BE(4), flags = head.readUInt16LE(8), indexOffset = head.readUInt32LE(10);
    requireXpck(version === 1 && flags === 0, "RUNTIME_XPCK_UNSUPPORTED");
    requireXpck(indexOffset >= 14 && indexOffset + 17 <= locator.sizeBytes);
    const idxHead = await readAt(handle, locator.sizeBytes, indexOffset, 17, context.signal);
    const mode = idxHead[0], packed = readU64Safe(idxHead, 1), unpacked = readU64Safe(idxHead, 9);
    requireXpck(mode === 0 || mode === 2, "RUNTIME_XPCK_UNSUPPORTED");
    requireXpck(unpacked > 0 && unpacked <= MAX_INDEX_BYTES, "RUNTIME_XPCK_LIMIT");
    requireXpck(indexOffset + 17 + packed === locator.sizeBytes);
    const payload = await readAt(handle, locator.sizeBytes, indexOffset + 17, packed, context.signal);
    let raw;
    if (mode === 0) {requireXpck(packed === unpacked); raw = payload;}
    else {
      try {raw = zstdDecompressSync(payload, {maxOutputLength: unpacked});}
      catch {throw new Error("RUNTIME_XPCK_INVALID");}
      requireXpck(raw.length === unpacked);
    }
    const rows = [];
    for (let at = 0; at < raw.length;) {
      requireXpck(at + 12 <= raw.length);
      const tag = raw.toString("ascii", at, at + 4), len = readU64Safe(raw, at + 4), start = at + 12;
      requireXpck(tag === "File" && len <= raw.length - start);
      rows.push(parseEntry(raw.subarray(start, start + len), indexOffset));
      requireXpck(rows.length <= MAX_FILES, "RUNTIME_XPCK_LIMIT");
      at = start + len;
    }
    requireXpck(rows.length > 0);
    return {file, rows};
  } finally {await handle.close();}
}

async function readLibxpckDllGroups(context, dllFiles) {
  const marker = Buffer.from('"PatchSettings"', "ascii"), groups = [];
  for (const dll of dllFiles) {
    if (dll.sizeBytes < 64 || dll.sizeBytes > MAX_DLL_BYTES) {continue;}
    const chunks = [];
    for await (const bytes of contentStream(requireLocator(context, dll), {signal: context.signal})) {chunks.push(bytes);}
    const data = Buffer.concat(chunks);
    if (data.length !== dll.sizeBytes || sha256(data) !== dll.sha256) {throw new Error("RUNTIME_CONTENT_CHANGED");}
    const at = data.indexOf(marker);
    if (at < 1) {continue;}
    const start = data.lastIndexOf(0x7b, at);
    if (start < 0 || at - start > 64) {continue;}
    const end = data.indexOf(0, start);
    const slice = data.subarray(start, end > start ? Math.min(end, start + 4096) : Math.min(data.length, start + 4096));
    let parsed = null;
    for (let close = slice.lastIndexOf(0x7d); close > 0; close = slice.lastIndexOf(0x7d, close - 1)) {
      try {parsed = JSON.parse(slice.subarray(0, close + 1).toString("utf8")); break;} catch { /* continue */ }
    }
    const settings = parsed?.PatchSettings;
    if (settings?.EnablePatch === true && Array.isArray(settings.PatchPacks) &&
        settings.PatchPacks.length > 0 && settings.PatchPacks.length <= 32 &&
        settings.PatchPacks.every(name => typeof name === "string" && safePath(name) && !name.includes("/"))) {
      groups.push({dll, packs: settings.PatchPacks});
    }
  }
  return groups;
}

function buildOverlayPlan(root, moduleName, sourceFiles, archives) {
  const overlayRoot = `${root}.retrom/patches/${moduleName}`, manifestKey = `${root}.retrom/launches/${moduleName}.json`;
  const byFolded = new Map();
  for (const archive of archives) {
    for (const row of archive.rows) {
      byFolded.set(row.name.toLowerCase(), {archiveFile: archive.file, row, logicalKey: `${overlayRoot}/${row.name}`});
    }
  }
  requireXpck(byFolded.size > 0 && byFolded.size <= MAX_FILES, "RUNTIME_XPCK_LIMIT");
  const items = [...byFolded.values()].sort((a, b) => compare(a.logicalKey, b.logicalKey));
  return {
    format: "xpck-zstd",
    claims: sourceFiles.map(file => file.logicalKey),
    outputs: [...items.map(item => item.logicalKey), manifestKey],
    preserveClaims: true,
    overlayRoot,
    manifestKey,
    sourceFiles,
    items,
  };
}

async function probe(context) {
  const byRoot = new Map();
  for (const file of context.files) {
    if (file.logicalKey.split("/").includes(".retrom")) {continue;}
    const root = rootOf(file.logicalKey);
    if (!byRoot.has(root)) {byRoot.set(root, []);}
    byRoot.get(root).push(file);
  }
  const plans = [];
  for (const root of [...byRoot.keys()].sort(compare)) {
    const rootFiles = byRoot.get(root).sort((a, b) => compare(a.logicalKey, b.logicalKey));
    const pckArchives = new Map();
    for (const file of rootFiles.filter(f => /\.pck$/iu.test(f.name))) {
      context.signal?.throwIfAborted();
      const parsed = await inspectXpck(context, file);
      if (parsed) {pckArchives.set(file.name.toLowerCase(), parsed);}
    }
    if (!pckArchives.size) {continue;}
    const claimedPcks = new Set();
    const dllGroups = await readLibxpckDllGroups(context, rootFiles.filter(f => /\.dll$/iu.test(f.name)));
    for (const group of dllGroups) {
      const matched = group.packs.map(name => pckArchives.get(name.toLowerCase())).filter(Boolean);
      if (matched.length !== group.packs.length || matched.some(item => claimedPcks.has(item.file.logicalKey))) {continue;}
      for (const item of matched) {claimedPcks.add(item.file.logicalKey);}
      plans.push(buildOverlayPlan(root, group.dll.name, [group.dll, ...matched.map(m => m.file)], matched));
    }
    for (const archive of [...pckArchives.values()].sort((a, b) => compare(a.file.logicalKey, b.file.logicalKey))) {
      if (claimedPcks.has(archive.file.logicalKey)) {continue;}
      plans.push(buildOverlayPlan(root, archive.file.name, [archive.file], [archive]));
    }
  }
  return plans;
}

async function *segmentBlocks(handle, sizeBytes, row, signal) {
  let emitted = 0;
  for (const seg of row.segments) {
    if (seg.mode === 2) {
      const packed = await readAt(handle, sizeBytes, seg.offset, seg.packedSize, signal);
      let plain;
      try {plain = zstdDecompressSync(packed, {maxOutputLength: seg.origSize});}
      catch {throw new Error("RUNTIME_XPCK_INVALID");}
      requireXpck(plain.length === seg.origSize);
      emitted += plain.length;
      yield plain;
    } else {
      for (let pos = 0; pos < seg.packedSize; pos += STREAM_CHUNK) {
        const take = Math.min(STREAM_CHUNK, seg.packedSize - pos);
        const chunk = await readAt(handle, sizeBytes, seg.offset + pos, take, signal);
        emitted += chunk.length;
        yield chunk;
      }
    }
  }
  requireXpck(emitted === row.sizeBytes);
}

async function convert(context, plan) {
  for (const sourceFile of plan.sourceFiles) {
    await verifySource(requireLocator(context, sourceFile), sourceFile.sha256, context.signal);
  }
  const handles = new Map();
  const resources = [];
  try {
    for (const item of plan.items) {
      context.signal?.throwIfAborted();
      const key = item.archiveFile.logicalKey;
      if (!handles.has(key)) {
        const locator = requireLocator(context, item.archiveFile);
        handles.set(key, {handle: await openContent(locator), sizeBytes: locator.sizeBytes});
      }
      const {handle, sizeBytes} = handles.get(key);
      const out = await destination(context, item.logicalKey, segmentBlocks(handle, sizeBytes, item.row, context.signal));
      requireXpck(out.sizeBytes === item.row.sizeBytes);
      resources.push(out);
    }
  } finally {
    for (const {handle} of handles.values()) {await handle.close();}
  }
  for (const sourceFile of plan.sourceFiles) {
    await verifySource(requireLocator(context, sourceFile), sourceFile.sha256, context.signal);
  }
  const manifest = {
    kind: "KIRIKIRI_RESOURCE_PATCH",
    version: 1,
    sourceFiles: plan.sourceFiles.map(fact),
    overlayRoot: plan.overlayRoot,
    resources: resources.map(fact),
  };
  const manifestFile = await destination(context, plan.manifestKey, [Buffer.from(JSON.stringify(manifest))]);
  return {files: [...resources, manifestFile], summary: {archiveCount: plan.sourceFiles.length, verifiedEntries: resources.length, details: []}};
}

export const xpckResourcePatch = Object.freeze({
  id: "kirikiri-xpck-patch",
  version: 1,
  phase: "resource",
  priority: 120,
  platforms: ["kirikiri"],
  formats: ["xpck-zstd"],
  probe,
  convert,
});
