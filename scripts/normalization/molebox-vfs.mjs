import {createHash} from "node:crypto";
import {crc32} from "node:zlib";
import {openContent} from "../runtime-host-content.mjs";
import {safePath} from "../runtime-archive-input.mjs";
import {moleboxLimits, requireMolebox, moleboxRange, readMoleboxAt, moleboxKey, decodeMolebox,
  makeMoleboxBlowfish, inflateMoleboxBlock, moleboxCRC16} from "./molebox-codec.mjs";
import {readMoleboxLoader, readMoleboxResourceLoader} from "./molebox-pe.mjs";

const folded = name => name.toUpperCase();
function stringAt(bytes, offset) {
  requireMolebox(offset > 0 && offset < bytes.length);
  const end = bytes.indexOf(0, offset);
  requireMolebox(end >= offset && end - offset <= 4096);
  try {return new TextDecoder("utf-8", {fatal: true}).decode(bytes.subarray(offset, end));}
  catch {throw new Error("RUNTIME_MOLEBOX_INVALID");}
}
function nodeName(metadata, offset, count, root) {
  if (root) {requireMolebox(offset === 0 && count === 0); return "";}
  requireMolebox(offset > 0 && count > 0 && count <= 2048, "RUNTIME_MOLEBOX_UNSUPPORTED");
  let name;
  try {name = new TextDecoder("utf-16le", {fatal: true}).decode(moleboxRange(metadata, offset, count * 2));}
  catch {throw new Error("RUNTIME_MOLEBOX_PATH_INVALID");}
  requireMolebox(!/[\\/:*?"<>|]/u.test(name) && !/[. ]$/u.test(name) && safePath(name),
    "RUNTIME_MOLEBOX_PATH_INVALID");
  return name;
}
function blocksAt(metadata, offset, count, fileSize, base, dataEnd, spans, budget) {
  requireMolebox(count === Math.ceil(fileSize / moleboxLimits.block));
  requireMolebox(count <= 1000000 - budget.blocks, "RUNTIME_MOLEBOX_LIMIT"); budget.blocks += count;
  moleboxRange(metadata, offset, count * 12);
  const blocks = [];
  for (let i = 0; i < count; i++) {
    const at = offset + i * 12, packed = metadata.readUInt16LE(at), sizeBytes = metadata.readUInt16LE(at + 2),
      flags = metadata.readUInt16LE(at + 4), crc16 = metadata.readUInt16LE(at + 6), position = base + metadata.readUInt32LE(at + 8);
    requireMolebox((flags & ~6) === 0, "RUNTIME_MOLEBOX_UNSUPPORTED");
    requireMolebox(packed > 0 && sizeBytes === Math.min(fileSize - i * moleboxLimits.block, moleboxLimits.block) &&
      position >= base && position <= dataEnd && packed <= dataEnd - position && (!(flags & 4) || packed % 8 === 0) &&
      (flags & 2 || (flags & 4 ? packed === Math.ceil(sizeBytes / 8) * 8 : packed === sizeBytes)));
    blocks.push({offset: position, packed, sizeBytes, flags, crc16});
    spans.push({start: position, end: position + packed, sizeBytes, flags, crc16});
  }
  return blocks;
}
function treeRows(metadata, rootOffset, listOffset, count, base, dataEnd, decrypt, key, table, budget, packageIndex, resourceFacts) {
  requireMolebox(count > 0 && count <= moleboxLimits.entries, "RUNTIME_MOLEBOX_LIMIT");
  const listed = moleboxRange(metadata, listOffset, count * 4), expected = new Set();
  for (let i = 0; i < count; i++) {expected.add(listed.readUInt32LE(i * 4));}
  requireMolebox(expected.size === count);
  const visited = new Set(), paths = new Set(), rows = [], spans = [];
  function walk(offset, parent, depth, root = false) {
    requireMolebox(depth <= 32 && visited.size < moleboxLimits.entries + 1, "RUNTIME_MOLEBOX_LIMIT");
    requireMolebox(!visited.has(offset)); visited.add(offset);
    const node = moleboxRange(metadata, offset, 52), flags = node.readUInt32LE(40), directory = (flags & 0x80000000) !== 0;
    requireMolebox(node.readUInt32LE() === 0 && node.readUInt32LE(4) === 0 && node.readUInt32LE(36) === 0);
    // Static data inspection records flags with unsupported native semantics.
    // The launch-plan reader still admits only its reviewed behavior set.
    requireMolebox(resourceFacts || (directory ? flags === 0x80000000 : (flags & ~0x17) === 0), "RUNTIME_MOLEBOX_UNSUPPORTED");
    if (resourceFacts && (directory ? flags !== 0x80000000 : flags & ~0x17)) {
      budget.nativeFlags.push({packageIndex, offset, directory, flags});
    }
    // Bit 0 removes a file's name and enumeration, not its MD5 lookup. Bit 4
    // marks an executable; conditional physical fallback is bits 5/6.
    const hidden = !directory && Boolean(flags & 1), hash = node.subarray(20, 36).toString("hex");
    const name = hidden ? null : nodeName(metadata, node.readUInt32LE(8), node.readUInt32LE(12), root);
    const path = root ? "" : hidden ? null : parent + name;
    if (!root) {
      if (path !== null) {requireMolebox(safePath(path), "RUNTIME_MOLEBOX_PATH_INVALID");}
      else {requireMolebox(!node.readUInt32LE(8) && !node.readUInt32LE(12));}
      const identity = directory ? folded(path) : hash;
      const duplicateHiddenExec = !directory && hidden && Boolean(flags & 0x10) && paths.has(identity);
      requireMolebox(expected.has(offset) && (!paths.has(identity) || duplicateHiddenExec));
      paths.add(identity);
      if (duplicateHiddenExec) {return;}
    } else {requireMolebox(directory);}
    const length = node.readUInt32LE(44), children = node.readUInt32LE(48);
    if (directory) {
      requireMolebox(length === 0 && children <= moleboxLimits.entries, "RUNTIME_MOLEBOX_LIMIT");
      const pointers = moleboxRange(metadata, offset + 52, children * 4);
      for (let i = 0; i < children; i++) {walk(pointers.readUInt32LE(i * 4), path ? path + "/" : "", depth + 1);}
    } else {
      requireMolebox(length <= moleboxLimits.file && budget.tree + length <= moleboxLimits.tree, "RUNTIME_MOLEBOX_LIMIT");
      budget.tree += length;
      rows.push({name: path, hash, directory: parent.replace(/\/$/u, ""), sizeBytes: length, flags, decrypt, key, table, packageIndex,
        physicalFallback: flags & 0x60,
        blocks: blocksAt(metadata, offset + 52, children, length, base, dataEnd, spans, budget)});
    }
  }
  walk(rootOffset, "", 0, true);
  requireMolebox(visited.size === expected.size + 1 && [...expected].every(offset => visited.has(offset)));
  spans.sort((a, b) => a.start - b.start);
  requireMolebox(spans.every((span, i) => {
    const previous = spans[i - 1];
    return !previous || span.start >= previous.end || span.start === previous.start && span.end === previous.end &&
      span.sizeBytes === previous.sizeBytes && span.flags === previous.flags && span.crc16 === previous.crc16;
  }));
  return rows;
}
function packageCipher(loader, seed) {
  if (loader.blowfish) {
    return {decrypt: makeMoleboxBlowfish(loader.blowfish.p, loader.blowfish.s, seed.subarray(0, 15)),
      marker: Buffer.from("STELPACK"), key: Uint8Array.from(seed.subarray(0, 15)), table: loader.table};
  }
  const key = moleboxKey(seed), repeated = Uint8Array.from({length: 60}, (_, i) => seed[i % 15]);
  const marker = decodeMolebox(decodeMolebox(Buffer.from("STELPACK"), repeated, loader.table, false), repeated, loader.table, false);
  return {decrypt: (bytes, cbc = true) => decodeMolebox(bytes, key, loader.table, cbc), marker, key, table: loader.table};
}
async function packageRows(handle, sourceSize, footerOffset, seed, loader, budget, signal, packageIndex, nativeMetadata) {
  const {decrypt, marker, key, table} = packageCipher(loader, seed), encoded = await readMoleboxAt(handle, sourceSize, footerOffset, 48, signal),
    header = decrypt(encoded, true);
  requireMolebox(header.subarray(40, 48).equals(marker), "RUNTIME_MOLEBOX_UNSUPPORTED");
  const metadataOffset = header.readUInt32LE(), length = header.readUInt32LE(4), base = footerOffset - header.readUInt32LE(12);
  requireMolebox(length > 0 && length <= moleboxLimits.metadata && budget.metadata + length <= moleboxLimits.image, "RUNTIME_MOLEBOX_LIMIT");
  requireMolebox(base >= loader.dataStart && metadataOffset >= base && metadataOffset === footerOffset - length && length % 8 === 0);
  const offset = header.readUInt32LE(32), sizeBytes = header.readUInt32LE(36);
  if (nativeMetadata) {
    requireMolebox(!offset && !sizeBytes || offset >= base && sizeBytes > 0 && sizeBytes <= moleboxLimits.metadata &&
      offset <= metadataOffset && sizeBytes <= metadataOffset - offset);
    if (sizeBytes) {nativeMetadata.push({packageIndex, offset, sizeBytes});}
  } else {requireMolebox(!offset && !sizeBytes, "RUNTIME_MOLEBOX_INJECTION_UNSUPPORTED");}
  const bytes = await readMoleboxAt(handle, sourceSize, metadataOffset, length, signal), metadata = decrypt(bytes, true);
  requireMolebox(crc32(metadata) === header.readUInt32LE(16)); budget.metadata += length;
  return treeRows(metadata, header.readUInt32LE(8), header.readUInt32LE(20), header.readUInt32LE(24),
    base, metadataOffset, decrypt, key, table, budget, packageIndex, Boolean(nativeMetadata));
}

/** Stream verified blocks for one MoleBox virtual file row. */
export async function *moleboxResourceBlocks(input, source, row) {
  const handle = await openContent(source);
  try {
    yield* moleboxResource(handle, source.sizeBytes, row, input.signal);
  } finally {await handle.close();}
}

/** Inspect one immutable PE slice; named VFS files retain the native mount order.
 * This exposes resources only. Additional DLL/registry injection, external mounts,
 * Hidden files retain their native hash identity and are not loose-file names.
 * Physical-file fallback still needs separate support.
 */
export async function inspectMolebox(handle, sourceSize, signal) {
  const loader = await readMoleboxLoader(handle, sourceSize, signal);
  if (!loader) {return null;}
  return inspectPackages(handle, sourceSize, loader, signal);
}

/** Offline data inventory: hook facts remain unsupported and cannot become a launch plan. */
export async function inspectMoleboxResources(handle, sourceSize, signal) {
  const loader = await readMoleboxResourceLoader(handle, sourceSize, signal);
  if (!loader) {return null;}
  const nativeMetadata = [], result = await inspectPackages(handle, sourceSize, loader, signal, nativeMetadata);
  return {...result, nativeHooks: {...loader.nativeHooks, packageMetadata: nativeMetadata, nodeFlags: result.evidence.nativeFlags}};
}

async function inspectPackages(handle, sourceSize, loader, signal, nativeMetadata) {
  const {catalogOffset, password} = loader;
  requireMolebox(catalogOffset >= loader.dataStart + 8);
  const {decrypt} = packageCipher(loader, createHash("md5").update(password).digest()),
    footer = decrypt(await readMoleboxAt(handle, sourceSize, catalogOffset, 8, signal), false),
    length = footer.readUInt32LE();
  requireMolebox(length > 0 && length <= 65536 && length % 8 === 0, "RUNTIME_MOLEBOX_LIMIT");
  requireMolebox(catalogOffset - length >= loader.dataStart);
  const encoded = await readMoleboxAt(handle, sourceSize, catalogOffset - length, length, signal), catalog = decrypt(encoded, true);
  requireMolebox(crc32(catalog) === footer.readUInt32LE(4) && length >= 16);
  const list = catalog.readUInt32LE(), count = catalog.readUInt32LE(4), mounts = catalog.readUInt32LE(8), mountCount = catalog.readUInt32LE(12);
  requireMolebox(count > 0 && count <= moleboxLimits.packages && mountCount === count, "RUNTIME_MOLEBOX_UNSUPPORTED");
  moleboxRange(catalog, list, count * 8); moleboxRange(catalog, mounts, count * 24);
  const selected = new Map(), budget = {metadata: length, tree: 0, blocks: 0, nativeFlags: []};
  for (let i = 0; i < count; i++) {
    signal?.throwIfAborted();
    const mount = mounts + i * 24, entry = list + i * 8;
    // Native mount records use their ordinal to select the embedded package;
    // the name is descriptive, not a password lookup or a file selector.
    requireMolebox(catalog.readUInt32LE(mount) === 1, "RUNTIME_MOLEBOX_UNSUPPORTED");
    stringAt(catalog, catalog.readUInt32LE(mount + 4)); stringAt(catalog, catalog.readUInt32LE(entry + 4));
    const position = catalog.readUInt32LE(entry);
    requireMolebox(position + 48 <= catalogOffset - length);
    const rows = await packageRows(handle, sourceSize, position, catalog.subarray(mount + 8, mount + 24), loader, budget, signal, i, nativeMetadata);
    for (const row of rows) {selected.set(row.hash, row);}
  }
  requireMolebox(selected.size > 0 && selected.size <= moleboxLimits.entries, "RUNTIME_MOLEBOX_LIMIT");
  return {rows: [...selected.values()].sort((a, b) => Buffer.from(a.name ?? a.hash).compare(Buffer.from(b.name ?? b.hash))),
    evidence: {...loader.evidence, packageCount: count, metadataBytes: budget.metadata, verifiedMetadataCRC32: count + 1,
      sourceBlocks: budget.blocks, nativeFlags: budget.nativeFlags}};
}

/** Decode only data blocks, enforcing each output length and CRC16. */
export async function *moleboxResource(handle, sourceSize, row, signal) {
  let length = 0;
  for (const block of row.blocks) {
    signal?.throwIfAborted();
    let bytes = await readMoleboxAt(handle, sourceSize, block.offset, block.packed, signal);
    if (block.flags & 4) {bytes = row.decrypt ? row.decrypt(bytes, true) : decodeMolebox(bytes, row.key, row.table);}
    if (block.flags & 2) {bytes = inflateMoleboxBlock(bytes, block.sizeBytes);}
    else {bytes = bytes.subarray(0, block.sizeBytes);}
    requireMolebox(bytes.length === block.sizeBytes && moleboxCRC16(bytes) === block.crc16);
    length += bytes.length; requireMolebox(length <= row.sizeBytes); yield bytes;
  }
  requireMolebox(length === row.sizeBytes);
}

