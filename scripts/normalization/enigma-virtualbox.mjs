import {openContent} from "../runtime-host-content.mjs";
import {requireLocator, safePath} from "../runtime-archive-input.mjs";
import {enigmaLayout} from "./enigma-pe.mjs";
import {enigmaLimits, enigmaNumber, enigmaRange, readEnigma, requireEnigma} from "./enigma-codec.mjs";
import {enigmaConvertPlan, enigmaVirtualRows, finalizeEnigmaPlans} from "./enigma-plan.mjs";
import {enigmaResource} from "./enigma-vfs.mjs";

const compare = (a, b) => Buffer.from(a).compare(Buffer.from(b));
const u32le = value => [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
const match = (b, at, pattern) => at >= 0 && at + pattern.length <= b.length && pattern.every((v, i) => v === null || b[at + i] === v);
const find = (b, pattern) => {for (let at = 0; at + pattern.length <= b.length; at++) {if (match(b, at, pattern)) {return at;}} return -1;};
const defaultFolder = "%DEFAULT FOLDER%";
const MAX_MASK_SECTION_BYTES = 16 * 1024 * 1024;
const MAX_MASK_SCAN_BYTES = 32 * 1024 * 1024;
const KIF_MAGIC = Buffer.from("KIF\0", "latin1");
const ASCII_MASK_NEEDLE = Buffer.from("??.", "ascii");
const UTF16_MASK_NEEDLE = Buffer.from("??.", "utf16le");
const isAsciiAlpha = c => (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
const isAsciiIdent = c => isAsciiAlpha(c) || (c >= 0x30 && c <= 0x39) || c === 0x5f;
const isMaskBoundary = c => c === 0 || c === 0x5c || c === 0x2f;
// Loader reads: section[count - 2].VirtualAddress/PointerToRawData + config[packageOffsetOff],
// then prefix length, prefix start and external package count across EVB 9.x/10.x/11.x layouts.
const configSection = [0x0f, 0xb7, 0x40, 6, 0x8d, 4, 0x80, 0x8b, 0x55, null, 0x8b, 0x94, 0xc2, 0xb4, 0, 0, 0];
const prefixMaskLayouts = [
  {prefixLengthOff: 0x9c, packageCountOff: 0xa4, packageOffsetOff: 0xa8, prefixStartOff: 0xb0, sizeOff: 0x70,
    prefixStore: [0x8b, 0x16, 0x89, 0x42, 0x70], checkSize: false},
  {prefixLengthOff: 0xc8, packageCountOff: 0xd0, packageOffsetOff: 0xd4, prefixStartOff: 0xd8, sizeOff: 0x70,
    prefixStore: [0x8b, 0x16, 0x89, 0x82, 0x9c, 0, 0, 0], checkSize: true},
  {prefixLengthOff: 0xd0, packageCountOff: 0xd8, packageOffsetOff: 0xdc, prefixStartOff: 0xe0, sizeOff: 0x74,
    prefixStore: [0x8b, 0x16, 0x89, 0x82, 0xac, 0, 0, 0], checkSize: true},
  {prefixLengthOff: 0x10c, packageCountOff: 0x114, packageOffsetOff: 0x118, prefixStartOff: 0x120, sizeOff: 0x74,
    prefixStore: [0x8b, 0x16, 0x89, 0x82, 0xf0, 0, 0, 0], checkSize: true},
];
const matchPrefixMaskLayout = (init, select) => prefixMaskLayouts.find(layout =>
  find(init.subarray(select), [0x8b, 0x84, 0xc2, 0xbc, 0, 0, 0, 0x8b, 0x55, null, 3, 0x82, ...u32le(layout.packageOffsetOff)]) >= 0 &&
  find(init, [0x8b, 0x80, ...u32le(layout.prefixLengthOff), ...layout.prefixStore]) >= 0 &&
  find(init, [5, ...u32le(layout.prefixStartOff)]) >= 0 &&
  find(init, [0x8b, 0x80, ...u32le(layout.packageCountOff), 0x50]) >= 0 &&
  (!layout.checkSize || find(init.subarray(select), [0x8b, 0x40, layout.sizeOff]) >= 0));
// The full-mask PE32 loader reads internal offset +0x9c, external count +0x98,
// and counted UTF-16LE full masks beginning at +0xa0. Its internal size is +0x70.
const fullMaskOffset = [0x8b, 0x84, 0xc2, 0xbc, 0, 0, 0, 0x8b, 0x55, null, 3, 0x82, 0x9c, 0, 0, 0];
const fullMaskCount = [0x8b, 0x80, 0x98, 0, 0, 0, 0x50];
const fullMaskList = [5, 0xa0, 0, 0, 0];
const hasFullMaskList = bytes => {
  if (find(bytes, fullMaskList) >= 0) {return true;}
  for (let at = 0; at + 6 <= bytes.length; at++) {
    if (bytes[at] === 0x81 && (bytes[at + 1] & 0xf8) === 0xc0 && bytes.readUInt32LE(at + 2) === 0xa0) {return true;}
  }
  return false;
};
const fullMaskSize70 = [0x8b, 0x40, 0x70];
const fullMaskSize6c = [0x8b, 0x40, 0x6c];
const fullMaskSizeOffset = bytes => find(bytes, fullMaskSize70) >= 0 ? 112 : find(bytes, fullMaskSize6c) >= 0 ? 108 : -1;
// PE32+ (x86-64) loader reads section[count - 2].VirtualAddress (+0xc4) and
// PointerToRawData (+0xcc), then internal offset +0xbc, size +0x8c, external
// package count +0xb8 and length-prefixed UTF-16LE mask entries starting at +0xc0.
const x64InitCall = [0x48, 0xba, 0, 0, 0, 0, 0, 0, 0, 0, 0xb9, 0, 0, 0, 0, 0xe8];
const x64ConfigSection = [0x0f, 0xb7, 0x40, 6, 0x48, 0x6b, 0xc0, 0x28, 0x8b, 0x84, 2, 0xc4, 0, 0, 0];
const x64RawSection = [0x0f, 0xb7, 0x40, 6, 0x48, 0x6b, 0xc0, 0x28, 0x8b, 0x84, 2, 0xcc, 0, 0, 0];
const x64InternalOffset = [0x8b, 0x80, 0xbc, 0, 0, 0];
const x64InternalSize = [0x8b, 0x80, 0x8c, 0, 0, 0];
const x64PackageCount = [0x48, 0x63, 0x80, 0xb8, 0, 0, 0];
const x64PackageList = [0x48, 0x8d, 0x80, 0xc0, 0, 0, 0];
const evbMagic = Buffer.from("EVB\0", "latin1");

function fullMaskConfiguration(section, config, evidence, sizeOffset) {
  const {masks, end: at} = parseInlineMasks(config, 160, config.readUInt32LE(152));
  const offset = config.readUInt32LE(156), size = config.readUInt32LE(sizeOffset);
  requireEnigma(offset >= at && size >= 64 && size <= section.length - offset, "UNSUPPORTED");
  return {masks, internal: {base: section.raw + offset, size},
    evidence: {...evidence, masks: masks.length, configurationLayout: "full-masks-pe32"}};
}

function wide(bytes, at, units) {
  const raw = enigmaRange(bytes, at, units * 2);
  try {return new TextDecoder("utf-16le", {fatal: true, ignoreBOM: true}).decode(raw);} catch {return requireEnigma(false);}
}
function cstring(bytes, start) {
  let at = start;
  while (enigmaRange(bytes, at, 2).readUInt16LE() !== 0) {at += 2; requireEnigma(at - start <= 8192, "LIMIT");}
  return {text: wide(bytes, start, (at - start) / 2), end: at + 2};
}

function parseInlineMasks(config, start, count) {
  requireEnigma(count <= 64, "UNSUPPORTED");
  let at = start; const masks = [], prefix = defaultFolder + "\\";
  for (let i = 0; i < count; i++) {
    const units = enigmaRange(config, at, 2).readUInt16LE(), entry = wide(config, at + 2, units); at += 2 + units * 2;
    let mask;
    if (entry.startsWith(prefix)) {mask = entry.slice(prefix.length);}
    else {
      requireEnigma(!entry.includes("%") && !/[\\/:]/u.test(entry), "UNSUPPORTED");
      mask = entry;
    }
    requireEnigma(mask.length > 0 && !/[\\/:%]/u.test(mask) && [...mask].every(c => c.charCodeAt(0) >= 32), "PATH_INVALID");
    masks.push(mask);
  }
  return {masks, end: at};
}

function rvaFromVa64(pe, va) {
  if (va <= pe.imageBase64) {return -1;}
  const diff = va - pe.imageBase64;
  return diff <= 0xffffffffn ? Number(diff) : -1;
}

async function virtualBoxPE64(pe, tls, handle, size, signal) {
  const tlsAt = pe.fromRva(tls.rva, 32);
  if (tlsAt < 0) {return null;}
  const callbacksRva = rvaFromVa64(pe, (await readEnigma(handle, size, tlsAt + 24, 8, signal)).readBigUInt64LE());
  const callbacksAt = callbacksRva >= 0 ? pe.fromRva(callbacksRva, 8) : -1;
  if (callbacksAt < 0) {return null;}
  const callbackRva = rvaFromVa64(pe, (await readEnigma(handle, size, callbacksAt, 8, signal)).readBigUInt64LE());
  const callbackAt = callbackRva >= 0 ? pe.fromRva(callbackRva, 128) : -1;
  if (callbackAt < 0) {return null;}
  const callback = await readEnigma(handle, size, callbackAt, 128, signal);
  let initRva = -1;
  const checkInit = async candidate => {
    const at = pe.fromRva(candidate, 4096);
    if (at < 0) {return;}
    const init = await readEnigma(handle, size, at, 4096, signal), select = find(init, x64ConfigSection);
    if (select >= 0 && find(init.subarray(select), x64RawSection) >= 0 && find(init.subarray(select), x64InternalOffset) >= 0 &&
        find(init.subarray(select), x64InternalSize) >= 0 && find(init.subarray(select), x64PackageCount) >= 0 &&
        find(init.subarray(select), x64PackageList) >= 0 && candidate > initRva) {initRva = candidate;}
  };
  const scanAttach = async (fnRva, fn) => {
    for (let pos = 0; pos + x64InitCall.length + 4 <= fn.length; pos++) {
      if (!match(fn, pos, x64InitCall)) {continue;}
      await checkInit(fnRva + pos + x64InitCall.length + 4 + fn.readInt32LE(pos + x64InitCall.length));
    }
  };
  // The TLS callback either calls the attach helper directly or via its reason dispatcher.
  await scanAttach(callbackRva, callback);
  for (let call = 0; call + 5 <= callback.length && initRva < 0; call++) {
    if (callback[call] !== 0xe8) {continue;}
    const dispRva = callbackRva + call + 5 + callback.readInt32LE(call + 1), dispAt = pe.fromRva(dispRva, 256);
    if (dispAt < 0) {continue;}
    const disp = await readEnigma(handle, size, dispAt, 256, signal);
    await scanAttach(dispRva, disp);
    for (let sub = 0; sub + 5 <= disp.length; sub++) {
      if (disp[sub] !== 0xe8) {continue;}
      const attachRva = dispRva + sub + 5 + disp.readInt32LE(sub + 1), attachAt = pe.fromRva(attachRva, 256);
      if (attachAt < 0) {continue;}
      await scanAttach(attachRva, await readEnigma(handle, size, attachAt, 256, signal));
    }
  }
  if (initRva < 0) {return null;}
  const section = pe.sections.at(-2);
  requireEnigma(section.length >= 192, "UNSUPPORTED");
  const config = await readEnigma(handle, size, section.raw, Math.min(section.length, 64 * 1024), signal);
  const {masks, end: at} = parseInlineMasks(config, 192, config.readUInt32LE(184));
  const internalOffset = config.readUInt32LE(188), internalSize = config.readUInt32LE(140);
  requireEnigma(internalOffset >= at && internalSize >= 64 && internalSize <= section.length - internalOffset, "UNSUPPORTED");
  return {masks, internal: {base: section.raw + internalOffset, size: internalSize},
    evidence: {tlsCallbackRva: callbackRva, loaderRva: initRva, configSection: pe.sections.length - 2, masks: masks.length}};
}

/** Recognize the connected TLS loader and its section-relative package configuration. */
export async function virtualBoxPE(handle, size, signal) {
  const pe = await enigmaLayout(handle, size, signal), tls = pe?.directory(9);
  if (!pe || !tls?.rva || pe.sections.length < 3) {return null;}
  if (pe.is64) {return virtualBoxPE64(pe, tls, handle, size, signal);}
  const tlsAt = pe.fromRva(tls.rva, 24);
  if (tlsAt < 0) {return null;}
  const callbacksVa = (await readEnigma(handle, size, tlsAt + 12, 4, signal)).readUInt32LE();
  const callbacksAt = callbacksVa > pe.imageBase ? pe.fromRva(callbacksVa - pe.imageBase, 4) : -1;
  if (callbacksAt < 0) {return null;}
  const callbackVa = (await readEnigma(handle, size, callbacksAt, 4, signal)).readUInt32LE();
  const callbackAt = callbackVa > pe.imageBase ? pe.fromRva(callbackVa - pe.imageBase, 128) : -1;
  if (callbackAt < 0) {return null;}
  const callback = await readEnigma(handle, size, callbackAt, 128, signal);
  // The callback passes (0, 0) to the loader initializer; choose the nearest such
  // call target whose code contains every connected configuration read.
  let initRva = -1, fullMasks = false, fullSizeOffset = 112, matchedPrefixLayout = null;
  for (let call = 0; call + 9 <= callback.length; call++) {
    if (!match(callback, call, [0x33, 0xd2, 0x33, 0xc0, 0xe8])) {continue;}
    const target = callbackVa - pe.imageBase + call + 9 + callback.readInt32LE(call + 5), targetAt = pe.fromRva(target, 4096);
    if (targetAt < 0) {continue;}
    const init = await readEnigma(handle, size, targetAt, 4096, signal), select = find(init, configSection);
    if (select < 0 || !match(init, select + 17, [0x8b, 0x0d]) || target <= initRva) {continue;}
    const prefixLayout = matchPrefixMaskLayout(init, select);
    const sizeOff = fullMaskSizeOffset(init);
    const countedMasks = find(init.subarray(select), fullMaskOffset) >= 0 && sizeOff > 0 &&
      find(init, fullMaskCount) >= 0 && hasFullMaskList(init);
    if (prefixLayout || countedMasks) {
      initRva = target; fullMasks = countedMasks && !prefixLayout;
      matchedPrefixLayout = prefixLayout ?? null;
      if (sizeOff > 0) {fullSizeOffset = sizeOff;}
    }
  }
  if (initRva < 0) {return null;}
  const section = pe.sections.at(-2);
  const layout = matchedPrefixLayout ?? prefixMaskLayouts[0];
  requireEnigma(section.length >= (fullMasks ? 160 : layout.prefixStartOff), "UNSUPPORTED");
  const config = await readEnigma(handle, size, section.raw, Math.min(section.length, 64 * 1024), signal);
  if (fullMasks) {return fullMaskConfiguration(section, config,
    {tlsCallbackRva: callbackVa - pe.imageBase, loaderRva: initRva, configSection: pe.sections.length - 2}, fullSizeOffset);}
  const prefixUnits = config.readUInt32LE(layout.prefixLengthOff), count = config.readUInt32LE(layout.packageCountOff);
  requireEnigma(wide(config, layout.prefixStartOff, prefixUnits) === defaultFolder + "\\" && count <= 64, "UNSUPPORTED");
  let at = layout.prefixStartOff + prefixUnits * 2; const masks = [];
  for (let i = 0; i < count; i++) {
    const units = enigmaRange(config, at, 2).readUInt16LE(), mask = wide(config, at + 2, units); at += 2 + units * 2;
    requireEnigma(units > 0 && !/[\\/:%]/u.test(mask) && [...mask].every(c => c.charCodeAt(0) >= 32), "PATH_INVALID");
    masks.push(mask);
  }
  const internalOffset = config.readUInt32LE(layout.packageOffsetOff), internalSize = config.readUInt32LE(layout.sizeOff);
  requireEnigma(internalOffset >= at && internalSize >= 64 && internalSize <= section.length - internalOffset, "UNSUPPORTED");
  return {masks, internal: {base: section.raw + internalOffset, size: internalSize},
    evidence: {tlsCallbackRva: callbackVa - pe.imageBase, loaderRva: initRva, configSection: pe.sections.length - 2, masks: masks.length}};
}

async function header(handle, sourceSize, base, size, signal) {
  if (size < 64) {return null;}
  const bytes = await readEnigma(handle, sourceSize, base, 64, signal);
  if (!bytes.subarray(0, 4).equals(evbMagic)) {return null;}
  requireEnigma(bytes.readUInt32LE(4) === 64, "UNSUPPORTED");
  const timestamp = bytes.readDoubleLE(8), files = bytes.readUInt32LE(16), layout = bytes.readUInt32LE(20);
  const fsOffset = enigmaNumber(bytes, 24), fsSpan = enigmaNumber(bytes, 32);
  const registry = bytes.readUInt32LE(40), registryOffset = enigmaNumber(bytes, 48), registrySpan = enigmaNumber(bytes, 56);
  requireEnigma(Number.isFinite(timestamp) && files <= 1 && registry <= 1, "UNSUPPORTED");
  requireEnigma(!files || layout === 1 || layout === 3, "UNSUPPORTED");
  requireEnigma(!files || fsOffset >= 64 && fsSpan >= 4 && fsSpan <= size - fsOffset);
  requireEnigma(!registry || registryOffset >= 64 && registrySpan <= size - registryOffset);
  return {timestamp, files: Boolean(files), layout, fsOffset, fsSpan};
}

function validateNodePath(depth, kind, level, nameText, parentPath) {
  if (!depth) {requireEnigma(kind === 0 && nameText === "" && level !== 1, "UNSUPPORTED"); return "";}
  if (depth === 1) {requireEnigma(kind === 3 && level === 1 && nameText === defaultFolder, "UNSUPPORTED"); return "";}
  requireEnigma(level !== 1 && !/[\\/%:]/u.test(nameText) && safePath(nameText), "PATH_INVALID");
  const path = parentPath ? parentPath + "/" + nameText : nameText;
  requireEnigma(safePath(path), "PATH_INVALID");
  return path;
}

/** Layout 1 interleaves each node header with its inline file payload. */
async function virtualBoxTreeLayout1(handle, sourceSize, start, end, head, signal) {
  const rows = [], seen = new Map(), stack = [{count: 1, path: "", depth: 0}];
  let cur = start, count = 0, total = 0, metadataBytes = 0;
  while (stack.length) {
    signal?.throwIfAborted(); const parent = stack.at(-1);
    if (!parent.count) {stack.pop(); continue;}
    parent.count--; requireEnigma(++count <= enigmaLimits.entries && stack.length <= 128, "LIMIT");
    requireEnigma(cur + 4 <= end);
    const recLen = (await readEnigma(handle, sourceSize, cur, 4, signal)).readUInt32LE();
    requireEnigma(recLen >= 15 && recLen <= enigmaLimits.metadata && (metadataBytes += 4 + recLen) <= enigmaLimits.metadata && cur + 4 + recLen <= end, "LIMIT");
    const node = await readEnigma(handle, sourceSize, cur + 4, recLen, signal); cur += 4 + recLen;
    const level = node.readUInt32LE(4), children = node.readUInt32LE(8);
    const name = cstring(node, 12), kind = enigmaRange(node, name.end, 1)[0], depth = parent.depth;
    requireEnigma(children <= enigmaLimits.entries, "LIMIT");
    const path = validateNodePath(depth, kind, level, name.text, parent.path);
    const at = name.end + 1;
    if (kind === 3) {requireEnigma(at + 29 === recLen);}
    else if (kind === 2) {
      requireEnigma(depth > 1 && children === 0, "UNSUPPORTED");
      const flags = enigmaRange(node, at, 1)[0], fileAction = node[at + 1], sizeBytes = enigmaNumber(node, at + 2);
      const action = enigmaRange(node, at + 38, 1)[0], target = cstring(node, at + 39);
      const stored = enigmaNumber(node, target.end);
      requireEnigma(target.end + 8 === recLen && flags === 0 && (fileAction === 0 || fileAction === 3) && action === 0 && target.text === "", "UNSUPPORTED");
      requireEnigma(sizeBytes <= enigmaLimits.file && (total += sizeBytes) <= enigmaLimits.tree, "LIMIT");
      requireEnigma(stored <= end - cur);
      const key = path.toUpperCase(), previous = seen.get(key);
      requireEnigma(previous === undefined || previous === kind, "CONFLICT");
      if (previous === undefined) {seen.set(key, kind); rows.push({name: path, offset: cur, sizeBytes,
        stored, compressed: stored !== sizeBytes, ...(fileAction === 3 ? {preservePhysical: true} : {})});}
      cur += stored;
    } else {requireEnigma(kind === 0 && !depth && at === recLen, "UNSUPPORTED");}
    if (kind === 3 && depth > 1) {
      const key = path.toUpperCase(), previous = seen.get(key);
      requireEnigma(previous === undefined || previous === kind, "CONFLICT"); seen.set(key, kind);
    }
    if (children) {requireEnigma(kind !== 2, "UNSUPPORTED"); stack.push({count: children, path, depth: depth + 1});}
  }
  requireEnigma(cur === end, "UNSUPPORTED");
  return {...head, rows, metadataBytes};
}

/** Layout 3 stores one metadata block followed by payloads addressed from its end. */
export async function virtualBoxTree(handle, sourceSize, base, size, signal) {
  const head = await header(handle, sourceSize, base, size, signal);
  if (!head) {return null;}
  if (!head.files) {return {...head, rows: [], metadataBytes: 0};}
  const start = base + head.fsOffset, end = start + head.fsSpan;
  if (head.layout === 1) {return virtualBoxTreeLayout1(handle, sourceSize, start, end, head, signal);}
  const length = (await readEnigma(handle, sourceSize, start, 4, signal)).readUInt32LE();
  requireEnigma(length >= 15 && length <= enigmaLimits.metadata && length <= head.fsSpan - 4, "LIMIT");
  const metadata = await readEnigma(handle, sourceSize, start + 4, length, signal), payload = start + 4 + length;
  const rows = [], seen = new Map(), stack = [{count: 1, path: "", depth: 0}];
  let at = 0, count = 0, total = 0;
  while (stack.length) {
    signal?.throwIfAborted(); const parent = stack.at(-1);
    if (!parent.count) {stack.pop(); continue;}
    parent.count--; requireEnigma(++count <= enigmaLimits.entries && stack.length <= 128, "LIMIT");
    const level = enigmaRange(metadata, at + 4, 4).readUInt32LE(), children = metadata.readUInt32LE(at + 8);
    const name = cstring(metadata, at + 12), kind = enigmaRange(metadata, name.end, 1)[0], depth = parent.depth;
    requireEnigma(children <= enigmaLimits.entries, "LIMIT"); at = name.end + 1;
    let path = "";
    if (!depth) {requireEnigma(kind === 0 && name.text === "" && level !== 1, "UNSUPPORTED");}
    else if (depth === 1) {requireEnigma(kind === 3 && level === 1 && name.text === defaultFolder, "UNSUPPORTED");}
    else {
      requireEnigma(level !== 1 && !/[\\/%:]/u.test(name.text) && safePath(name.text), "PATH_INVALID");
      path = parent.path ? parent.path + "/" + name.text : name.text; requireEnigma(safePath(path), "PATH_INVALID");
    }
    if (kind === 3) {enigmaRange(metadata, at, 29); at += 29;}
    else if (kind === 2) {
      requireEnigma(depth > 1 && children === 0, "UNSUPPORTED");
      const flags = enigmaRange(metadata, at, 1)[0], fileAction = metadata[at + 1], sizeBytes = enigmaNumber(metadata, at + 2);
      const action = enigmaRange(metadata, at + 38, 1)[0], target = cstring(metadata, at + 39);
      const offset = enigmaNumber(metadata, target.end), stored = enigmaNumber(metadata, target.end + 8); at = target.end + 16;
      // File Action 0 (always virtual) and Action 3 (use physical file if present)
      // require no native registration or redirect target.
      requireEnigma(flags === 0 && (fileAction === 0 || fileAction === 3) && action === 0 && target.text === "", "UNSUPPORTED");
      requireEnigma(sizeBytes <= enigmaLimits.file && (total += sizeBytes) <= enigmaLimits.tree, "LIMIT");
      requireEnigma(offset <= end - payload && stored <= end - payload - offset);
      const key = path.toUpperCase(), previous = seen.get(key);
      requireEnigma(previous === undefined || previous === kind, "CONFLICT");
      // The native tree keeps the first same-kind sibling and skips later records.
      if (previous === undefined) {seen.set(key, kind); rows.push({name: path, offset: payload + offset, sizeBytes,
        stored, compressed: stored !== sizeBytes, ...(fileAction === 3 ? {preservePhysical: true} : {})});}
    } else {requireEnigma(kind === 0 && !depth, "UNSUPPORTED");}
    if (kind === 3 && depth > 1) {
      const key = path.toUpperCase(), previous = seen.get(key);
      requireEnigma(previous === undefined || previous === kind, "CONFLICT"); seen.set(key, kind);
    }
    if (children) {requireEnigma(kind !== 2, "UNSUPPORTED"); stack.push({count: children, path, depth: depth + 1});}
  }
  requireEnigma(at === length, "UNSUPPORTED");
  return {...head, rows, metadataBytes: length};
}

function maskFiles(context, prefix, masks) {
  const files = new Map();
  for (const mask of masks) {
    const pattern = "^" + mask.replace(/[.*+?^${}()|[\]\\]/gu, value => value === "*" ? "[^/]*" : value === "?" ? "[^/]" : "\\" + value) + "$";
    const regexp = new RegExp(pattern, "iu");
    for (const file of context.files) {
      if (file.logicalKey.startsWith(prefix) && !file.logicalKey.slice(prefix.length).includes("/") &&
          regexp.test(file.logicalKey.slice(prefix.length))) {files.set(file.logicalKey, file);}
    }
  }
  requireEnigma(files.size <= 64, "LIMIT"); return [...files.values()];
}
function extractUtf16UpdateMasks(buf, found) {
  for (let at = buf.indexOf(UTF16_MASK_NEEDLE, 12); at >= 0; at = buf.indexOf(UTF16_MASK_NEEDLE, at + 2)) {
    if (at + 12 > buf.length) {break;}
    const extOk = buf[at + 7] === 0 && buf[at + 9] === 0 && buf[at + 11] === 0 &&
      (buf[at + 6] | 0x20) === 0x69 && (buf[at + 8] | 0x20) === 0x6e && (buf[at + 10] | 0x20) === 0x74;
    if (!extOk) {continue;}
    if (at + 14 <= buf.length && (buf[at + 12] !== 0 || buf[at + 13] !== 0)) {continue;}
    if (at >= 14 && (buf[at - 13] !== 0 || !isMaskBoundary(buf[at - 14]))) {continue;}
    let text = "";
    for (let k = 0; k < 6; k++) {
      const lo = buf[at - 12 + k * 2], hi = buf[at - 12 + k * 2 + 1];
      if (hi !== 0 || !(k === 0 ? isAsciiAlpha(lo) : isAsciiIdent(lo))) {text = ""; break;}
      text += String.fromCharCode(lo);
    }
    const lower = text.toLowerCase();
    if (lower.length === 6 && lower !== "update") {found.add(lower);}
  }
}

function extractAsciiUpdateMasks(buf, found) {
  for (let at = buf.indexOf(ASCII_MASK_NEEDLE, 6); at >= 0; at = buf.indexOf(ASCII_MASK_NEEDLE, at + 1)) {
    if (at + 6 > buf.length) {break;}
    const extOk = (buf[at + 3] | 0x20) === 0x69 && (buf[at + 4] | 0x20) === 0x6e && (buf[at + 5] | 0x20) === 0x74;
    if (!extOk) {continue;}
    if (at + 6 < buf.length && buf[at + 6] !== 0) {continue;}
    if (at > 6 && !isMaskBoundary(buf[at - 7])) {continue;}
    let text = "";
    for (let k = 0; k < 6; k++) {
      const c = buf[at - 6 + k];
      if (!(k === 0 ? isAsciiAlpha(c) : isAsciiIdent(c))) {text = ""; break;}
      text += String.fromCharCode(c);
    }
    const lower = text.toLowerCase();
    if (lower.length === 6 && lower !== "update") {found.add(lower);}
  }
}

async function detectCatSystem2UpdateMaskPrefixes(handle, size, signal) {
  const pe = await enigmaLayout(handle, size, signal);
  if (!pe || pe.sections.length < 3) {return [];}
  const found = new Set();
  let scanned = 0;
  for (let i = 0; i < pe.sections.length - 2; i++) {
    const sec = pe.sections[i];
    if ((sec.flags & 0x20000000) !== 0 || sec.length < 12 || sec.length > MAX_MASK_SECTION_BYTES) {continue;}
    if (scanned + sec.length > MAX_MASK_SCAN_BYTES) {continue;}
    scanned += sec.length;
    const bytes = await readEnigma(handle, size, sec.raw, sec.length, signal);
    extractUtf16UpdateMasks(bytes, found);
    extractAsciiUpdateMasks(bytes, found);
  }
  return [...found].sort(compare);
}

function assignUpdateSlots(matched, maxBaseUpdate, maxVirtualUpdate, usedVirtualUpper) {
  const seenSlots = new Set();
  const canKeepNatural = matched.every(item => {
    const targetUpper = `UPDATE${String(item.slot).padStart(2, "0")}.INT`;
    if (item.slot <= maxBaseUpdate || usedVirtualUpper.has(targetUpper) || seenSlots.has(item.slot)) {return false;}
    seenSlots.add(item.slot);
    return true;
  });
  if (canKeepNatural) {
    return matched.map(item => `update${String(item.slot).padStart(2, "0")}.int`);
  }
  const names = [];
  let nextSlot = Math.max(maxBaseUpdate, maxVirtualUpdate) + 1;
  for (let i = 0; i < matched.length; i++) {
    while (nextSlot <= 99 && usedVirtualUpper.has(`UPDATE${String(nextSlot).padStart(2, "0")}.INT`)) {nextSlot++;}
    requireEnigma(nextSlot <= 99, "LIMIT");
    const name = `update${String(nextSlot).padStart(2, "0")}.int`;
    usedVirtualUpper.add(name.toUpperCase());
    names.push(name);
    nextSlot++;
  }
  return names;
}

async function collectPatchedUpdateKifs(context, prefix, maskPrefixes, existingSources, existingRows) {
  if (!maskPrefixes?.length) {return {extraSources: [], extraRows: []};}
  const maskSet = new Set(maskPrefixes);
  const sourceKeysUpper = new Set(existingSources.map(item => item.logicalKey.toUpperCase()));
  const usedVirtualUpper = new Set(existingRows.map(row => row.name.toUpperCase()));
  let maxBaseUpdate = -1, maxVirtualUpdate = -1;
  for (const row of existingRows) {
    const m = /^update(\d{2})\.int$/iu.exec(row.name);
    if (m) {maxVirtualUpdate = Math.max(maxVirtualUpdate, Number(m[1]));}
  }
  const matched = [];
  for (const file of context.files) {
    if (!file.logicalKey.startsWith(prefix) || file.logicalKey.split("/").includes(".retrom")) {continue;}
    const rel = file.logicalKey.slice(prefix.length);
    if (rel.includes("/")) {continue;}
    const baseMatch = /^update(\d{2})\.int$/iu.exec(rel);
    if (baseMatch) {maxBaseUpdate = Math.max(maxBaseUpdate, Number(baseMatch[1])); continue;}
    if (sourceKeysUpper.has(file.logicalKey.toUpperCase()) || file.sizeBytes < 8 || file.sizeBytes > enigmaLimits.file) {continue;}
    const maskMatch = /^([a-z][a-z0-9_]{5})(\d{2})\.int$/iu.exec(rel);
    if (!maskMatch || !maskSet.has(maskMatch[1].toLowerCase())) {continue;}
    const locator = requireLocator(context, file);
    const handle = await openContent(locator);
    let head;
    try {head = await readEnigma(handle, locator.sizeBytes, 0, 4, context.signal);} finally {await handle.close();}
    if (!head.equals(KIF_MAGIC)) {continue;}
    matched.push({file, maskPrefix: maskMatch[1].toLowerCase(), slot: Number(maskMatch[2])});
  }
  if (!matched.length) {return {extraSources: [], extraRows: []};}
  matched.sort((a, b) => a.slot - b.slot || compare(a.maskPrefix, b.maskPrefix) || compare(a.file.logicalKey, b.file.logicalKey));
  const assignedNames = assignUpdateSlots(matched, maxBaseUpdate, maxVirtualUpdate, usedVirtualUpper);
  const extraSources = matched.map(item => item.file);
  const extraRows = matched.map((item, i) => ({
    name: assignedNames[i],
    offset: 0,
    sizeBytes: item.file.sizeBytes,
    stored: item.file.sizeBytes,
    compressed: false,
    sourceKey: item.file.logicalKey,
    logicalKey: prefix + assignedNames[i],
  }));
  return {extraSources, extraRows};
}

/** Probe one executable for an Enigma Virtual Box loader and its mounted packages. */
export async function probeVirtualBoxExecutable(context, file) {
  const source = requireLocator(context, file), handle = await openContent(source); let loader, internal, updateMaskPrefixes = [];
  try {
    loader = await virtualBoxPE(handle, source.sizeBytes, context.signal);
    if (loader) {
      internal = await virtualBoxTree(handle, source.sizeBytes, loader.internal.base, loader.internal.size, context.signal);
      requireEnigma(internal, "UNSUPPORTED");
      if (context.platformId === "catsystem2") {
        updateMaskPrefixes = await detectCatSystem2UpdateMaskPrefixes(handle, source.sizeBytes, context.signal);
      }
    }
  } finally {await handle.close();}
  if (!loader) {return null;}
  const prefix = file.logicalKey.includes("/") ? file.logicalKey.slice(0, file.logicalKey.lastIndexOf("/") + 1) : "";
  const packages = [{...internal, sourceKey: file.logicalKey}];
  let candidateRows = internal.rows.length, metadataBytes = internal.metadataBytes;
  for (const item of maskFiles(context, prefix, loader.masks)) {
    if (item.logicalKey === file.logicalKey) {continue;}
    const locator = requireLocator(context, item), externalHandle = await openContent(locator);
    try {
      // Native enumeration ignores matched files without the package signature.
      const found = await virtualBoxTree(externalHandle, locator.sizeBytes, 0, locator.sizeBytes, context.signal);
      if (!found) {continue;}
      requireEnigma((candidateRows += found.rows.length) <= enigmaLimits.entries &&
        (metadataBytes += found.metadataBytes) <= 32 * 1024 * 1024, "LIMIT");
      packages.push({...found, sourceKey: item.logicalKey});
    } finally {await externalHandle.close();}
  }
  const sources = [file, ...packages.filter(pack => pack.sourceKey !== file.logicalKey)
    .map(pack => context.files.find(item => item.logicalKey === pack.sourceKey))];
  return {loader, prefix, packages, sources, candidateRows, updateMaskPrefixes};
}

async function probe(context) {
  const plans = [];
  for (const file of context.files.filter(file => /\.exe$/iu.test(file.logicalKey))) {
    context.signal?.throwIfAborted();
    const found = await probeVirtualBoxExecutable(context, file);
    if (!found) {continue;}
    const {loader, prefix, packages, sources, candidateRows, updateMaskPrefixes} = found;
    // Native adjacent swaps order packages by descending timestamp and are stable for ties.
    const {rows, overrides} = enigmaVirtualRows(context, prefix, packages, sources);
    const siblingKifs = context.platformId === "catsystem2"
      ? await collectPatchedUpdateKifs(context, prefix, updateMaskPrefixes, sources, rows)
      : {extraSources: [], extraRows: []};
    const allSources = [...sources, ...siblingKifs.extraSources];
    const allRows = [...rows, ...siblingKifs.extraRows];
    if (!allRows.length) {continue;}
    plans.push({format: "enigma-virtualbox", claims: allSources.map(item => item.logicalKey),
      outputs: [...allSources.map(item => item.logicalKey), ...allRows.map(row => row.logicalKey)], overrides, launchDomain: file.logicalKey,
      prefix, file, sources: allSources, rows: allRows,
      evidence: {...loader.evidence, externalPackages: sources.length - 1,
        ...(siblingKifs.extraRows.length ? {patchedUpdateArchives: siblingKifs.extraRows.length} : {}),
        shadowedVirtualFiles: candidateRows - rows.length}});
  }
  return finalizeEnigmaPlans(context, plans, "enigma-virtualbox", enigmaResource);
}
async function convert(context, plan) {
  const files = await enigmaConvertPlan(context, plan, enigmaResource, "enigma-virtualbox-",
    {packages: plan.sources.map(item => ({logicalKey: item.logicalKey, sha256: item.sha256}))});
  return {files, summary: {archiveCount: plan.sources.length, verifiedEntries: plan.rows.length, details: []}};
}
export const enigmaVirtualBox = Object.freeze({id: "enigma-virtualbox", version: 1, phase: "container", priority: 100,
  platforms: ["kirikiri", "artemis", "bgi", "shiina", "catsystem2", "yuris", "qlie"], formats: ["enigma-virtualbox"], probe, convert});
export {enigmaResource as virtualBoxResource, enigmaResource as virtualBoxSlice};
