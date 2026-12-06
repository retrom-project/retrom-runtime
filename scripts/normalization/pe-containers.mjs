import {enigmaLayout} from "./enigma-pe.mjs";
import {readEnigma} from "./enigma-codec.mjs";
import {virtualBoxPE, virtualBoxTree} from "./enigma-virtualbox.mjs";

const imageLimit = 64 * 1024 * 1024;
function requirePE(value, code = "INVALID") {if (!value) {throw new Error("RUNTIME_PE_CONTAINER_" + code);}}
const bounded = (at, length, limit) => Number.isSafeInteger(at) && Number.isSafeInteger(length) && at >= 0 && length >= 0 && at <= limit && length <= limit - at;

/** Validate file-backed PE sections; this does not grant an engine ABI or execute code. */
function imageRange(bytes, start = 0, virtualBoxHeader = false) {
  if (!bounded(start, 64, bytes.length) || bytes.toString("ascii", start, start + 2) !== "MZ") {return null;}
  const nt = bytes.readUInt32LE(start + 60);
  if (nt < 64 || nt > 1024 * 1024 || !bounded(start + nt, 24, bytes.length) || bytes.readUInt32LE(start + nt) !== 0x4550) {return null;}
  const count = bytes.readUInt16LE(start + nt + 6), optionalSize = bytes.readUInt16LE(start + nt + 20), optional = start + nt + 24;
  const machine = bytes.readUInt16LE(start + nt + 4), is64 = machine === 0x8664;
  if ((machine !== 0x14c && !is64) || !count || count > 96 || optionalSize < (is64 ? 112 : 96) || optionalSize > 4096 ||
      !bounded(optional, optionalSize + count * 40, bytes.length) || bytes.readUInt16LE(optional) !== (is64 ? 0x20b : 0x10b)) {return null;}
  const headerSize = bytes.readUInt32LE(optional + 60);
  if (headerSize < nt + 24 + optionalSize + count * 40 || !bounded(start, headerSize, bytes.length)) {return null;}
  // A verified VirtualBox image can enlarge SizeOfHeaders without moving the
  // original section payloads. Their floor remains the complete section table.
  const sectionFloor = virtualBoxHeader ? nt + 24 + optionalSize + count * 40 : headerSize;
  const sections = []; let sizeBytes = headerSize;
  for (let i = 0; i < count; i++) {
    const at = optional + optionalSize + i * 40, size = bytes.readUInt32LE(at + 16), raw = bytes.readUInt32LE(at + 20);
    if (size && (raw < sectionFloor || !bounded(start + raw, size, bytes.length) ||
        sections.some(s => s.size && raw < s.raw + s.size && s.raw < raw + size))) {return null;}
    const rva = bytes.readUInt32LE(at + 12), virtual = bytes.readUInt32LE(at + 8);
    if (rva + virtual > 0x100000000) {return null;}
    sections.push({raw, size, rva, virtual, flags: bytes.readUInt32LE(at + 36)}); sizeBytes = Math.max(sizeBytes, raw + size);
  }
  if (!sections.some(s => s.size && (s.flags & 0x20000020))) {return null;}
  return {sizeBytes, sections, optional: optional - start, optionalSize, table: optional - start + optionalSize, count, nt, is64};
}

function completeDirectories(bytes, image, start = 0) {
  const opt = start + image.optional, directories = image.is64 ? 112 : 96;
  const count = bytes.readUInt32LE(opt + directories - 4);
  if (count > 16 || directories + count * 8 > image.optionalSize) {return false;}
  const fromRva = (rva, size) => {
    const section = image.sections.find(s => rva >= s.rva && rva - s.rva <= s.size && size <= s.size - (rva - s.rva));
    return section ? start + section.raw + rva - section.rva : -1;
  };
  const entry = bytes.readUInt32LE(opt + 16);
  if (!image.sections.some(s => (s.flags & 0x20000020) && entry >= s.rva && entry - s.rva < s.size)) {return false;}
  for (let i = 0; i < count; i++) {
    const rva = bytes.readUInt32LE(opt + directories + i * 8), size = bytes.readUInt32LE(opt + directories + i * 8 + 4);
    if (!rva && !size) {continue;}
    if (!rva || !size || (i === 4 ? !bounded(rva, size, image.sizeBytes) : fromRva(rva, size) < 0)) {return false;}
    if (i !== 2) {continue;}
    const root = fromRva(rva, size), seen = new Set(); let nodes = 0;
    const visit = (offset, depth) => {
      if (depth > 8 || ++nodes > 16384 || seen.has(offset) || !bounded(offset, 16, size)) {return false;}
      seen.add(offset);
      const at = root + offset, entries = bytes.readUInt16LE(at + 12) + bytes.readUInt16LE(at + 14);
      if (!bounded(offset + 16, entries * 8, size)) {return false;}
      for (let j = 0; j < entries; j++) {
        const item = at + 16 + j * 8, name = bytes.readUInt32LE(item), value = bytes.readUInt32LE(item + 4), target = value & 0x7fffffff;
        if (name & 0x80000000) {
          const text = name & 0x7fffffff;
          if (!bounded(text, 2, size) || !bounded(text + 2, bytes.readUInt16LE(root + text) * 2, size)) {return false;}
        }
        if (value & 0x80000000) {if (!visit(target, depth + 1)) {return false;}}
        else if (!bounded(target, 16, size) || fromRva(bytes.readUInt32LE(root + target), bytes.readUInt32LE(root + target + 4)) < 0) {return false;}
      }
      return true;
    };
    if (!visit(0, 0)) {return false;}
  }
  return true;
}

async function sourceBytes(handle, size, signal) {
  requirePE(Number.isSafeInteger(size) && size >= 64 && size <= imageLimit, "LIMIT");
  return readEnigma(handle, size, 0, size, signal);
}

/** Return the unique complete PE in a validated outer PE's overlay, keeping its source range. */
export async function readEmbeddedPE(handle, size, signal) {
  const bytes = await sourceBytes(handle, size, signal), outer = imageRange(bytes);
  if (!outer) {return null;}
  const found = []; let at = outer.sizeBytes, probes = 0;
  while ((at = bytes.indexOf("MZ", at, "ascii")) >= 0) {
    signal?.throwIfAborted(); requirePE(++probes <= 8192, "LIMIT");
    const image = imageRange(bytes, at);
    if (image && completeDirectories(bytes, image, at)) {
      found.push({bytes: Buffer.from(bytes.subarray(at, at + image.sizeBytes)), sourceOffset: at, sizeBytes: image.sizeBytes});
    }
    requirePE(found.length <= 1, "AMBIGUOUS"); at += 2;
  }
  return found[0] ?? null;
}

function originalDirectory(bytes, pe, index, rva, length) {
  requirePE(!rva && !length || rva > 0 && length > 0 && pe.sections.some(s =>
    rva >= s.rva && rva - s.rva <= s.size && length <= s.size - (rva - s.rva)));
  const at = pe.optional + 96 + index * 8;
  bytes.writeUInt32LE(rva, at); bytes.writeUInt32LE(length, at + 4);
}

/**
 * Recover a static PE32 image from the verified full-mask VirtualBox layout.
 * The native code bytes remain unchanged; retained original directory fields
 * replace wrapper-owned imports/TLS/relocations. A caller must still validate
 * the recovered engine's own structure. No Windows execution is performed.
 */
export async function restoreVirtualBoxPE(handle, size, signal) {
  const loader = await virtualBoxPE(handle, size, signal);
  if (loader?.evidence.configurationLayout !== "full-masks-pe32") {return null;}
  requirePE(await virtualBoxTree(handle, size, loader.internal.base, loader.internal.size, signal));
  const layout = await enigmaLayout(handle, size, signal);
  requirePE(layout && !layout.is64 && layout.sections.length >= 3 && loader.evidence.configSection === layout.sections.length - 2);
  const wrapped = await sourceBytes(handle, size, signal), parsed = imageRange(wrapped, 0, true);
  requirePE(parsed && !parsed.is64);
  const cut = layout.sections.at(-2).raw, originalSections = parsed.sections.slice(0, -2);
  requirePE(originalSections.every(s => s.raw + s.size <= cut));
  const bytes = Buffer.from(wrapped.subarray(0, cut)), config = wrapped.subarray(cut, cut + 160), count = parsed.count - 2;
  requirePE(config.length === 160);
  bytes.writeUInt16LE(count, parsed.nt + 6); bytes.fill(0, parsed.table + count * 40, parsed.table + parsed.count * 40);
  const headerBytes = Math.min(...originalSections.filter(s => s.size).map(s => s.raw));
  requirePE(headerBytes >= parsed.table + count * 40); bytes.writeUInt32LE(headerBytes, parsed.optional + 60);
  const restored = imageRange(bytes); requirePE(restored && restored.count === count);
  const entry = bytes.readUInt32LE(restored.optional + 16);
  requirePE(originalSections.some(s => (s.flags & 0x20000020) && entry >= s.rva && entry - s.rva < s.size));
  for (const [index, at] of [[1, 80], [5, 88], [9, 96]]) {
    originalDirectory(bytes, restored, index, config.readUInt32LE(at), config.readUInt32LE(at + 4));
  }
  const alignment = bytes.readUInt32LE(restored.optional + 32);
  requirePE(alignment >= 512 && alignment <= 1024 * 1024 && !(alignment & (alignment - 1)));
  const virtualEnd = Math.max(...originalSections.map(s => s.rva + s.virtual));
  bytes.writeUInt32LE(Math.ceil(virtualEnd / alignment) * alignment, restored.optional + 56);
  bytes.writeUInt32LE(0, restored.optional + 64);
  requirePE(completeDirectories(bytes, restored));
  return {bytes, evidence: {...loader.evidence, sourcePrefixBytes: cut, originalSections: count, nativeCodeExecuted: false}};
}
