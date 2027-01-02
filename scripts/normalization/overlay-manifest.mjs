import {open} from "node:fs/promises";
import {catSystem2ProjectRoot, majiroProjectRoot, n2systemProjectRoot, nexasProjectRoot, qlieProjectRoot, shiinaProjectRoot} from "../../dist/runtime/index.js";
import {safePath} from "../runtime-archive-input.mjs";
import {detectCatSystem2OverlayTextEncoding} from "./catsystem2-encoding.mjs";
import {detectQlieOverlayOptions, hasIncompatibleQlieOverlayPayload} from "./qlie-encoding.mjs";

const compare = (a, b) => Buffer.from(a).compare(Buffer.from(b));
const fact = file => ({logicalKey: file.logicalKey, sizeBytes: file.sizeBytes, sha256: file.sha256});
const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_ENCODING_PROBE_FILES = 16;
const MAX_ENCODING_PROBE_BYTES = 64 * 1024;
const MAX_BGI_PROBE_ROWS = 48;
const utf8Fatal = new TextDecoder("utf-8", {fatal: true});
const sjisFatal = new TextDecoder("shift-jis", {fatal: true});
const BGI_SCRIPT_MAGICS = [
  Buffer.from("BurikoCompiledScriptVer1.00\0", "latin1"),
  Buffer.from("DSC FORMAT 1.00", "latin1"),
  Buffer.from("BSE 1.", "latin1"),
];
const BGI_ASSET_MAGICS = [
  Buffer.from("CompressedBG___", "latin1"),
  Buffer.from("PackFile    ", "latin1"),
  Buffer.from("BURIKO ARC20", "latin1"),
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("OggS", "latin1"),
  Buffer.from("RIFF", "latin1"),
];

function resolveBgiRoot(files, fallbackPrefix) {
  const candidates = files
    .filter(file => !file.logicalKey.split("/").includes(".retrom") && /(?:^|\/)system\.arc$/iu.test(file.logicalKey))
    .map(file => file.logicalKey.slice(0, file.logicalKey.lastIndexOf("/") + 1));
  if (!candidates.length) {return fallbackPrefix;}
  const unique = [...new Set(candidates)];
  const minDepth = Math.min(...unique.map(dir => dir.split("/").length));
  const shallowest = unique.filter(dir => dir.split("/").length === minDepth);
  return shallowest.length === 1 ? shallowest[0] : fallbackPrefix;
}

const OVERLAY_PLATFORM_SPECS = Object.freeze({
  kirikiri: {
    kind: "KIRIKIRI_RESOURCE_PATCH",
    hasEncoding: false,
    alwaysIsolate: false,
    fontExtensions: [],
    cp932FontRemapScriptExts: [],
    supportsUifCodepage: false,
    resolveRoot: (_files, fallbackPrefix) => fallbackPrefix,
  },
  bgi: {
    kind: "BGI_RESOURCE_PATCH",
    hasEncoding: true,
    alwaysIsolate: true,
    fontExtensions: [".ttf", ".otf"],
    cp932FontRemapScriptExts: [],
    supportsUifCodepage: false,
    resolveRoot: resolveBgiRoot,
  },
  shiina: {
    kind: "SHIINA_RESOURCE_PATCH",
    hasEncoding: true,
    alwaysIsolate: true,
    fontExtensions: [".ttf", ".otf"],
    cp932FontRemapScriptExts: [".txt"],
    supportsUifCodepage: false,
    resolveRoot: (files, fallbackPrefix) => {
      try {return shiinaProjectRoot(files);} catch {return fallbackPrefix;}
    },
  },
  catsystem2: {
    kind: "CATSYSTEM2_RESOURCE_PATCH",
    hasEncoding: true,
    alwaysIsolate: true,
    fontExtensions: [".ttf", ".otf"],
    cp932FontRemapScriptExts: [],
    supportsUifCodepage: true,
    resolveRoot: (files, fallbackPrefix) => {
      try {return catSystem2ProjectRoot(files);} catch {return fallbackPrefix;}
    },
  },
  yuris: {
    kind: "YURIS_RESOURCE_PATCH",
    hasEncoding: true,
    alwaysIsolate: true,
    fontExtensions: [".ttf", ".otf"],
    cp932FontRemapScriptExts: [],
    supportsUifCodepage: false,
    resolveRoot: () => "",
  },
  reallive: {
    kind: "REALLIVE_RESOURCE_PATCH",
    hasEncoding: true,
    alwaysIsolate: true,
    fontExtensions: [".ttf", ".otf"],
    cp932FontRemapScriptExts: [],
    supportsUifCodepage: false,
    resolveRoot: () => "",
  },
  qlie: {
    kind: "QLIE_RESOURCE_PATCH",
    hasEncoding: true,
    alwaysIsolate: true,
    fontExtensions: [".ttf", ".otf"],
    cp932FontRemapScriptExts: [],
    supportsUifCodepage: false,
    supportsGbkWrappers: true,
    resolveRoot: (files, fallbackPrefix) => {
      try {return qlieProjectRoot(files);} catch {return fallbackPrefix;}
    },
  },
  n2system: {
    kind: "N2SYSTEM_RESOURCE_PATCH",
    hasEncoding: true,
    alwaysIsolate: true,
    fontExtensions: [".ttf", ".otf"],
    cp932FontRemapScriptExts: [],
    supportsUifCodepage: false,
    resolveRoot: (files, fallbackPrefix) => {
      try {return n2systemProjectRoot(files);} catch {return fallbackPrefix;}
    },
  },
  majiro: {
    kind: "MAJIRO_RESOURCE_PATCH",
    hasEncoding: true,
    alwaysIsolate: true,
    fontExtensions: [".ttf", ".otf"],
    cp932FontRemapScriptExts: [],
    supportsUifCodepage: false,
    resolveRoot: (files, fallbackPrefix) => {
      try {return majiroProjectRoot(files);} catch {return fallbackPrefix;}
    },
  },
  nexas: {
    kind: "NEXAS_RESOURCE_PATCH",
    hasEncoding: true,
    alwaysIsolate: true,
    fontExtensions: [".ttf", ".otf"],
    cp932FontRemapScriptExts: [],
    supportsUifCodepage: false,
    resolveRoot: (files, fallbackPrefix) => {
      try {return nexasProjectRoot(files);} catch {return fallbackPrefix;}
    },
  },
});

export function overlayPlatformSpec(platformId) {
  return OVERLAY_PLATFORM_SPECS[platformId] ?? null;
}

export function detectOverlayFontPath(files, projectRoot, fontExtensions) {
  if (!fontExtensions?.length) {return undefined;}
  const matches = files
    .filter(file => {
      const rel = file.logicalKey.slice(projectRoot.length);
      return rel.length <= 240 && fontExtensions.some(ext => file.logicalKey.toLowerCase().endsWith(ext));
    })
    .sort((a, b) => compare(a.logicalKey, b.logicalKey));
  return matches.length ? matches[0].logicalKey : undefined;
}

const isCp932Punct = (b0, b1) =>
  b0 === 0x81 && (b1 === 0x41 || b1 === 0x42 || b1 === 0x75 || b1 === 0x76 || b1 === 0x79 || b1 === 0x7a);
const isGbkPunct = (b0, b1) =>
  (b0 === 0xa1 && (b1 === 0xa3 || b1 === 0xb0 || b1 === 0xb1)) ||
  (b0 === 0xa3 && (b1 === 0xac || b1 === 0xa1 || b1 === 0xbf));
const isFatalDecodable = (decoder, bytes) => {try {decoder.decode(bytes); return true;} catch {return false;}};

function scoreCp932Sample(bytes) {
  let cp932Punct = 0, gbkPunct = 0, singleA1DF = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b0 = bytes[i];
    if (b0 < 0x80) {continue;}
    if ((b0 >= 0x81 && b0 <= 0x9f) || (b0 >= 0xe0 && b0 <= 0xfc)) {
      if (i + 1 >= bytes.length) {break;}
      if (isCp932Punct(b0, bytes[++i])) {cp932Punct++;}
      continue;
    }
    if (b0 >= 0xa1 && b0 <= 0xdf) {
      singleA1DF++;
      if (i + 1 < bytes.length && isGbkPunct(b0, bytes[i + 1])) {gbkPunct++;}
    }
  }
  return {cp932Punct, gbkPunct, singleA1DF};
}

async function readScriptSample(file) {
  const handle = await open(file.path, "r");
  try {
    const len = Math.min(file.sizeBytes, MAX_ENCODING_PROBE_BYTES);
    const buf = Buffer.alloc(len);
    const {bytesRead} = await handle.read(buf, 0, len, 0);
    let slice = buf.subarray(0, bytesRead);
    if (file.sizeBytes > len) {
      const lastNewline = slice.lastIndexOf(0x0a);
      if (lastNewline > 0) {slice = slice.subarray(0, lastNewline);}
    }
    return slice;
  } finally {await handle.close();}
}

/**
 * Font-remapped Shift-JIS translation overlays pair a custom .ttf/.otf font with
 * CP932 scripts whose rare Kanji codepoints render Chinese glyphs. Auto-detection
 * can mistake dense rare Kanji for GBK, so pin "cp932" when all sampled non-ASCII
 * scripts are valid CP932 with CP932 punctuation and no UTF-8 or GBK markers.
 */
export async function detectOverlayTextEncoding(spec, writtenFiles, resolvedFontPath, signal) {
  if (!spec.hasEncoding) {return undefined;}
  if (spec.kind === "CATSYSTEM2_RESOURCE_PATCH") {
    return detectCatSystem2OverlayTextEncoding(writtenFiles, resolvedFontPath, signal);
  }
  if (!resolvedFontPath || !spec.cp932FontRemapScriptExts?.length) {return undefined;}
  const candidates = writtenFiles
    .filter(file => file.path && file.sizeBytes > 0 &&
      spec.cp932FontRemapScriptExts.some(ext => file.logicalKey.toLowerCase().endsWith(ext)))
    .sort((a, b) => compare(a.logicalKey, b.logicalKey));
  let nonAsciiSamples = 0, cp932Punct = 0, gbkPunct = 0, singleA1DF = 0;
  for (const file of candidates) {
    if (nonAsciiSamples >= MAX_ENCODING_PROBE_FILES) {break;}
    const sample = await readScriptSample(file);
    if (!sample.some(byte => byte >= 0x80)) {continue;}
    nonAsciiSamples++;
    if (isFatalDecodable(utf8Fatal, sample) || !isFatalDecodable(sjisFatal, sample)) {return undefined;}
    const score = scoreCp932Sample(sample);
    cp932Punct += score.cp932Punct;
    gbkPunct += score.gbkPunct;
    singleA1DF += score.singleA1DF;
  }
  if (nonAsciiSamples === 0 || cp932Punct < 4 || gbkPunct > 0 || singleA1DF >= cp932Punct) {return undefined;}
  return "cp932";
}

export async function readStreamHead(stream, maxBytes = 32) {
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    chunks.push(chunk);
    total += chunk.length;
    if (total >= maxBytes) {break;}
  }
  return Buffer.concat(chunks).subarray(0, maxBytes);
}

const hasAnyMagic = (head, magics) =>
  magics.some(magic => head.length >= magic.length && head.subarray(0, magic.length).equals(magic));

function isRawBgiImage(head, totalSize) {
  if (head.length < 16 || totalSize < 16) {return false;}
  const w = head.readUInt16LE(0), h = head.readUInt16LE(2), bpp = head.readUInt16LE(4);
  if (w === 0 || w > 8192 || h === 0 || h > 8192 || (bpp !== 8 && bpp !== 24 && bpp !== 32)) {return false;}
  if (head.readUInt16LE(6) !== 0 || head.readUInt32LE(8) !== 0 || head.readUInt32LE(12) !== 0) {return false;}
  return 16 + w * h * (bpp / 8) === totalSize;
}

function classifyBgiExtlessPayload(head, totalSize) {
  if (hasAnyMagic(head, BGI_SCRIPT_MAGICS)) {return "script";}
  if (hasAnyMagic(head, BGI_ASSET_MAGICS) || isRawBgiImage(head, totalSize)) {return "asset";}
  if (head.length >= 14 && head[0] === 0x42 && head[1] === 0x4d && head.readUInt32LE(2) <= totalSize) {return "asset";}
  if (head.length >= 16 && head.readUInt32LE(0) < 0x1000) {return "script";}
  return "unknown";
}

/**
 * BGI wrapper patches occasionally bundle custom-encrypted extensionless
 * scenario scripts that require the wrapper executable's native runtime hook
 * to decrypt. Skip such overlays fail-closed so the playable base game is not
 * replaced with undecodable scripts.
 */
export async function hasEncryptedBgiScriptOverlay(rows, readRowHead) {
  const extless = rows
    .filter(row => row.sizeBytes >= 32 && !row.name.split("/").at(-1).includes("."))
    .sort((a, b) => compare(a.name, b.name));
  if (extless.length < 4) {return false;}
  let validScripts = 0, unknownScripts = 0, inspectedNonAssets = 0;
  for (const row of extless) {
    if (inspectedNonAssets >= MAX_BGI_PROBE_ROWS) {break;}
    const head = await readRowHead(row);
    if (!head) {continue;}
    const kind = classifyBgiExtlessPayload(head, row.sizeBytes);
    if (kind === "asset") {continue;}
    inspectedNonAssets++;
    if (kind === "script") {validScripts++;} else {unknownScripts++;}
  }
  return unknownScripts >= 4 && unknownScripts > validScripts * 4;
}

export {detectQlieOverlayOptions, hasIncompatibleQlieOverlayPayload};

export function buildOverlayManifestBytes({spec, projectRoot, overlayRoot, writtenFiles, sourceFiles, textEncoding, textCodepagePath, fontPath, gbkWrappers, label}) {
  const validSources = sourceFiles
    .filter(file => file.logicalKey.startsWith(projectRoot) && file.logicalKey.slice(projectRoot.length).split("/")[0] !== ".retrom")
    .map(fact)
    .sort((a, b) => compare(a.logicalKey, b.logicalKey));
  const resources = writtenFiles.map(fact).sort((a, b) => compare(a.logicalKey, b.logicalKey));
  const resolvedFontPath = fontPath ?? detectOverlayFontPath(writtenFiles, projectRoot, spec.fontExtensions);
  const manifest = {
    kind: spec.kind,
    version: 1,
    ...(label ? {label} : {}),
    overlayRoot,
    ...(spec.hasEncoding && textEncoding ? {textEncoding} : {}),
    ...(spec.hasEncoding && resolvedFontPath ? {fontPath: resolvedFontPath} : {}),
    ...(spec.supportsUifCodepage && textCodepagePath ? {textCodepagePath} : {}),
    ...(spec.supportsGbkWrappers && gbkWrappers ? {gbkWrappers: true} : {}),
    ...(validSources.length ? {sourceFiles: validSources} : {}),
    resources,
  };
  const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  if (bytes.length > MAX_MANIFEST_BYTES) {throw new Error("RUNTIME_NORMALIZATION_OUTPUT_INVALID");}
  return bytes;
}

export function makeOverlayPaths(projectRoot, id) {
  const relativeRoot = `.retrom/patches/${id}`;
  const overlayRoot = `${projectRoot}${relativeRoot}`;
  const manifest = `${projectRoot}.retrom/launches/${id}.json`;
  if (relativeRoot.length > 240 || !safePath(overlayRoot) || !safePath(manifest)) {
    throw new Error("RUNTIME_NORMALIZATION_OUTPUT_INVALID");
  }
  return {overlayRoot, manifest};
}
