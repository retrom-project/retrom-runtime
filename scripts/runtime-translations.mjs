import {createHash} from "node:crypto";
import {createReadStream, createWriteStream} from "node:fs";
import {readFile, rename, rm, stat} from "node:fs/promises";
import {dirname, isAbsolute, join} from "node:path";
import {pipeline} from "node:stream/promises";
import {createGunzip} from "node:zlib";
import {
  VN_TRANSLATION_MAX_BYTES,
  applyInlineTranslationEdits,
  buildExportSourceDocument,
  buildTranslationDeltaDocument,
  contentHash,
  createVnTranslationDocument,
  extractSoftpalTextDat,
  extractTyranoScriptScenario,
  mergeTranslationWithSource,
  parseRuntimeConfiguration,
  parseVnTranslationBytes,
  patchTranslationWithSource,
  resolveRuntimeTarget,
} from "../dist/runtime/index.js";
import {openContent, readContent} from "./runtime-host-content.mjs";
import {requireLocator} from "./runtime-archive-input.mjs";
import {
  decryptPalDollar,
  detectTextDatEncoding,
  normalizeLooseTextDat,
  readPacMember,
  softpalLimits,
} from "./normalization/softpal-codec.mjs";

export const EXTRACTOR_VERSION = 1;
const maximumTyranoFiles = 4096;
const maximumTyranoFileBytes = 16 * 1024 * 1024;
const utf8Decoder = new TextDecoder("utf-8", {fatal: false, ignoreBOM: true});
const compareUtf8 = (left, right) => Buffer.from(left).compare(Buffer.from(right));

function isRetromSegment(path) {
  return path.split("/").some(part => part.toLowerCase() === ".retrom");
}

function requireAbsolutePath(value, code) {
  if (typeof value !== "string" || !isAbsolute(value) || value.includes("\0")) {
    throw new Error(code);
  }
  return value;
}

async function writeAtomicJson(outputPath, value) {
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + "\n", "utf8");
  if (bytes.byteLength > VN_TRANSLATION_MAX_BYTES) {
    throw new Error("RUNTIME_TRANSLATION_TOO_LARGE");
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const temp = join(dirname(outputPath), `.extract-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
  try {
    const stream = createWriteStream(temp, {flags: "wx", mode: 0o600});
    await new Promise((resolve, reject) => {
      stream.once("error", reject);
      stream.end(bytes, err => err ? reject(err) : resolve());
    });
    await rename(temp, outputPath);
  } catch (error) {
    await rm(temp, {force: true}).catch(() => {});
    throw error;
  }
  return {sizeBytes: bytes.byteLength, sha256};
}

async function readBoundedUploadBytes(uploadPath, signal) {
  const info = await stat(uploadPath);
  if (!info.isFile() || info.size <= 0 || info.size > VN_TRANSLATION_MAX_BYTES) {
    throw new Error("RUNTIME_TRANSLATION_INVALID");
  }
  const raw = await readFile(uploadPath, {signal});
  if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
    const chunks = [];
    let total = 0;
    const gunzip = createGunzip();
    const source = createReadStream(uploadPath);
    try {
      await pipeline(source, gunzip, async function (stream) {
        for await (const chunk of stream) {
          signal?.throwIfAborted();
          total += chunk.length;
          if (total > VN_TRANSLATION_MAX_BYTES) {throw new Error("RUNTIME_TRANSLATION_TOO_LARGE");}
          chunks.push(chunk);
        }
      }, {signal});
    } catch (error) {
      if (error instanceof Error && error.message === "RUNTIME_TRANSLATION_TOO_LARGE") {throw error;}
      throw new Error("RUNTIME_TRANSLATION_INVALID");
    }
    if (total === 0) {throw new Error("RUNTIME_TRANSLATION_INVALID");}
    return Buffer.concat(chunks, total);
  }
  return raw;
}

async function extractSoftpal(input, signal) {
  let plain = null;
  let sourcePath = "TEXT.DAT";
  const dataPac = input.files.find(file => !isRetromSegment(file.logicalKey) && file.logicalKey.toLowerCase() === "data.pac");
  if (dataPac) {
    const locator = requireLocator(input, dataPac);
    const handle = await openContent(locator);
    try {
      const member = await readPacMember(handle, locator.sizeBytes, "TEXT.DAT", signal);
      if (member) {
        plain = member.legacyV1 ? member.bytes : decryptPalDollar(member.bytes);
        sourcePath = "data.pac/TEXT.DAT";
      }
    } finally {
      await handle.close();
    }
  }
  if (!plain) {
    const loose = input.files.find(file => {
      if (isRetromSegment(file.logicalKey)) {return false;}
      const lower = file.logicalKey.toLowerCase();
      return lower === "data/text.dat" || lower === "text.dat";
    });
    if (loose) {
      if (loose.sizeBytes <= 0 || loose.sizeBytes > softpalLimits.textDat) {
        throw new Error("RUNTIME_SOFTPAL_TEXT_INVALID");
      }
      plain = normalizeLooseTextDat(await readContent(requireLocator(input, loose), {signal}));
      sourcePath = loose.logicalKey;
    }
  }
  if (!plain) {throw new Error("RUNTIME_TRANSLATION_SOURCE_MISSING");}
  const encoding = detectTextDatEncoding(plain);
  const {entries, speakers} = extractSoftpalTextDat(plain, encoding);
  const speakerMap = Object.fromEntries(speakers.map(name => [name, ""]));
  return {
    engine: "softpal",
    speakers: speakerMap,
    files: entries.length > 0 ? [{path: sourcePath, entries}] : [],
  };
}

async function extractTyranoScript(input, config, signal) {
  if (config.content.kind !== "TYRANOSCRIPT_PROJECT") {
    throw new Error("RUNTIME_TRANSLATION_UNSUPPORTED");
  }
  const entry = config.content.entryFile;
  const projectRoot = entry.slice(0, entry.lastIndexOf("/") + 1);
  const scenarioPrefix = `${projectRoot}data/scenario/`.toLowerCase();
  const candidates = input.files
    .filter(file => !isRetromSegment(file.logicalKey) &&
      file.logicalKey.toLowerCase().startsWith(scenarioPrefix) &&
      file.logicalKey.toLowerCase().endsWith(".ks"))
    .sort((left, right) => compareUtf8(left.logicalKey, right.logicalKey));
  if (candidates.length > maximumTyranoFiles) {throw new Error("RUNTIME_TRANSLATION_TOO_LARGE");}

  const files = [];
  const speakerSet = new Set();
  for (const file of candidates) {
    signal?.throwIfAborted();
    if (file.sizeBytes <= 0 || file.sizeBytes > maximumTyranoFileBytes) {continue;}
    const bytes = await readContent(requireLocator(input, file), {signal});
    const text = utf8Decoder.decode(bytes);
    const extracted = extractTyranoScriptScenario(text);
    for (const speaker of extracted.speakers) {speakerSet.add(speaker);}
    if (extracted.entries.length > 0) {
      files.push({path: file.logicalKey.slice(projectRoot.length), entries: extracted.entries});
    }
  }
  const speakerMap = Object.fromEntries([...speakerSet].sort().map(name => [name, ""]));
  return {engine: "tyranoscript", speakers: speakerMap, files};
}

export async function extractText(input, signal) {
  signal?.throwIfAborted();
  if (!input || typeof input !== "object" || typeof input.platformId !== "string" ||
    typeof input.coreId !== "string" || !Array.isArray(input.files)) {
    throw new Error("RUNTIME_TRANSLATION_INPUT_INVALID");
  }
  const outputPath = requireAbsolutePath(input.outputPath, "RUNTIME_TRANSLATION_INPUT_INVALID");
  const config = parseRuntimeConfiguration(input.config);
  const {target} = resolveRuntimeTarget(input.platformId, input.coreId, config.content);
  if (!target.inputs.some(item => item.role === "translation" && item.kind === "ROM_BLOB")) {
    throw new Error("RUNTIME_TRANSLATION_UNSUPPORTED");
  }
  const sourceDigest = contentHash(input.files, "TREE");
  let extracted;
  switch (target.id) {
  case "softpal":
    extracted = await extractSoftpal(input, signal);
    break;
  case "tyranoscript":
    extracted = await extractTyranoScript(input, config, signal);
    break;
  default:
    throw new Error("RUNTIME_TRANSLATION_UNSUPPORTED");
  }
  const doc = createVnTranslationDocument({
    engine: extracted.engine,
    sourceDigest,
    extractedAt: new Date().toISOString(),
    speakers: extracted.speakers,
    files: extracted.files,
  });
  const written = await writeAtomicJson(outputPath, doc);
  return {
    format: doc.format,
    engine: doc.engine,
    sourceDigest: doc.sourceDigest,
    extractorVersion: EXTRACTOR_VERSION,
    sizeBytes: written.sizeBytes,
    sha256: written.sha256,
    stats: doc.stats,
  };
}

function parseExistingIssues(raw) {
  if (!Array.isArray(raw)) {return [];}
  return raw.filter(item => item && typeof item === "object" &&
    typeof item.code === "string" && typeof item.file === "string" &&
    typeof item.id === "string" && typeof item.original === "string" &&
    typeof item.rejectedTranslation === "string" && typeof item.message === "string");
}

async function readUploadedJson(uploadPath, signal) {
  const checkedPath = requireAbsolutePath(uploadPath, "RUNTIME_TRANSLATION_INPUT_INVALID");
  const uploadBytes = await readBoundedUploadBytes(checkedPath, signal);
  try {
    return JSON.parse(new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(uploadBytes));
  } catch {
    throw new Error("RUNTIME_TRANSLATION_INVALID");
  }
}

export async function validateTranslation(input, signal) {
  signal?.throwIfAborted();
  if (!input || typeof input !== "object") {throw new Error("RUNTIME_TRANSLATION_INPUT_INVALID");}
  const sourcePath = requireAbsolutePath(input.sourcePath, "RUNTIME_TRANSLATION_INPUT_INVALID");
  const outputPath = requireAbsolutePath(input.outputPath, "RUNTIME_TRANSLATION_INPUT_INVALID");
  const sourceBytes = await readFile(sourcePath, {signal});
  const source = parseVnTranslationBytes(sourceBytes, "RUNTIME_TRANSLATION_SOURCE_INVALID");

  let result;
  if (typeof input.basePath === "string" && input.basePath.length > 0) {
    const basePath = requireAbsolutePath(input.basePath, "RUNTIME_TRANSLATION_INPUT_INVALID");
    const existing = parseVnTranslationBytes(await readFile(basePath, {signal}), "RUNTIME_TRANSLATION_INVALID");
    const existingIssues = parseExistingIssues(input.existingIssues);
    result = Array.isArray(input.inlineEdits)
      ? applyInlineTranslationEdits(source, existing, existingIssues, input.inlineEdits)
      : patchTranslationWithSource(source, existing, existingIssues, await readUploadedJson(input.uploadPath, signal));
  } else {
    result = mergeTranslationWithSource(source, await readUploadedJson(input.uploadPath, signal));
  }

  const written = await writeAtomicJson(outputPath, result.document);
  return {
    format: result.document.format,
    engine: result.document.engine,
    sourceDigest: result.document.sourceDigest,
    sizeBytes: written.sizeBytes,
    sha256: written.sha256,
    report: result.report,
    issues: result.issues,
  };
}

export async function exportTranslationSource(input, signal) {
  signal?.throwIfAborted();
  if (!input || typeof input !== "object") {throw new Error("RUNTIME_TRANSLATION_INPUT_INVALID");}
  const sourcePath = requireAbsolutePath(input.sourcePath, "RUNTIME_TRANSLATION_INPUT_INVALID");
  const outputPath = requireAbsolutePath(input.outputPath, "RUNTIME_TRANSLATION_INPUT_INVALID");
  const sourceBytes = await readFile(sourcePath, {signal});
  const source = parseVnTranslationBytes(sourceBytes, "RUNTIME_TRANSLATION_SOURCE_INVALID");
  const exported = buildExportSourceDocument(source, {tokenized: input.tokenized === true});
  const written = await writeAtomicJson(outputPath, exported);
  return {
    sizeBytes: written.sizeBytes,
    sha256: written.sha256,
    stats: exported.stats,
    tokenized: exported.tokenized === true,
  };
}

export async function exportTranslationDelta(input, signal) {
  signal?.throwIfAborted();
  if (!input || typeof input !== "object") {throw new Error("RUNTIME_TRANSLATION_INPUT_INVALID");}
  const sourcePath = requireAbsolutePath(input.sourcePath, "RUNTIME_TRANSLATION_INPUT_INVALID");
  const translationPath = requireAbsolutePath(input.translationPath, "RUNTIME_TRANSLATION_INPUT_INVALID");
  const outputPath = requireAbsolutePath(input.outputPath, "RUNTIME_TRANSLATION_INPUT_INVALID");
  const scope = input.scope === "issues" || input.scope === "untranslated" ? input.scope : "pending";
  const source = parseVnTranslationBytes(await readFile(sourcePath, {signal}), "RUNTIME_TRANSLATION_SOURCE_INVALID");
  const current = parseVnTranslationBytes(await readFile(translationPath, {signal}), "RUNTIME_TRANSLATION_INVALID");
  const issues = parseExistingIssues(input.existingIssues);
  const delta = buildTranslationDeltaDocument(source, current, issues, {
    scope,
    tokenized: input.tokenized === true,
  });
  const written = await writeAtomicJson(outputPath, delta.document);
  return {
    sizeBytes: written.sizeBytes,
    sha256: written.sha256,
    stats: delta.document.stats,
    issueCount: delta.issueCount,
    untranslatedCount: delta.untranslatedCount,
    scope,
    tokenized: delta.document.tokenized === true,
  };
}
