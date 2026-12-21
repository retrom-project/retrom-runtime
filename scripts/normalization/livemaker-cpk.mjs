import {createHash} from "node:crypto";
import {mkdir, writeFile} from "node:fs/promises";
import {join, posix} from "node:path";
import {inflateSync} from "node:zlib";
import {isKirikiriPatchManifest, livemakerProjectRoot, projectLaunchOptions} from "../../dist/runtime/index.js";
import {openContent, readContent} from "../runtime-host-content.mjs";
import {requireLocator, safePath} from "../runtime-archive-input.mjs";
import {normalizationDestination, verifyNormalizationSource} from "./output.mjs";
import {inspectPeModule} from "./softpal-pe.mjs";

const cpkLimits = Object.freeze({
  archiveBytes: 64 * 1024 * 1024,
  dllBytes: 16 * 1024 * 1024,
  entries: 1024,
  entryUncompressed: 32 * 1024 * 1024,
  manifestBytes: 256 * 1024,
  codepageBytes: 131072,
});

const utf8Strict = new TextDecoder("utf-8", {fatal: true});
const shiftJisDecoder = new TextDecoder("shift-jis");
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const fact = file => ({logicalKey: file.logicalKey, sizeBytes: file.sizeBytes, sha256: file.sha256});

function fail(code = "RUNTIME_LIVEMAKER_PATCH_INVALID") {throw new Error(code);}
function requireCpk(condition, code = "RUNTIME_LIVEMAKER_PATCH_INVALID") {if (!condition) {fail(code);}}

export function fnv1a32(bytes) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash = Math.imul((hash ^ bytes[i]) >>> 0, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function parseCpkDirectory(buffer) {
  if (buffer.length < 8 || buffer.toString("latin1", 0, 4) !== "CPK\0") {return null;}
  const count = buffer.readUInt32LE(4);
  requireCpk(count >= 1 && count <= cpkLimits.entries, "RUNTIME_LIVEMAKER_PATCH_LIMIT");
  const headerBytes = 8 + count * 44;
  requireCpk(headerBytes <= buffer.length);
  const entries = [], seen = new Set();
  for (let i = 0; i < count; i++) {
    const base = 8 + i * 44;
    const rawName = buffer.subarray(base, base + 32);
    const nul = rawName.indexOf(0);
    const name = rawName.subarray(0, nul >= 0 ? nul : 32).toString("latin1").trim();
    const offset = buffer.readUInt32LE(base + 32);
    const compSize = buffer.readUInt32LE(base + 36);
    const uncompSize = buffer.readUInt32LE(base + 40);
    requireCpk(name.length > 0 && !seen.has(name.toLowerCase()));
    requireCpk(offset >= headerBytes && compSize > 0 && offset + compSize <= buffer.length);
    requireCpk(uncompSize > 0 && uncompSize <= cpkLimits.entryUncompressed, "RUNTIME_LIVEMAKER_PATCH_LIMIT");
    seen.add(name.toLowerCase());
    entries.push({name, offset, compSize, uncompSize});
  }
  return entries;
}

export function decryptCpkEntry(buffer, entry, password) {
  const nameHash = fnv1a32(Buffer.from(entry.name.toLowerCase(), "latin1"));
  const key = (nameHash ^ fnv1a32(Buffer.from(password, "latin1"))) >>> 0;
  const keyBytes = [key & 0xff, (key >>> 8) & 0xff, (key >>> 16) & 0xff, (key >>> 24) & 0xff];
  const xored = Buffer.allocUnsafe(entry.compSize);
  for (let i = 0; i < entry.compSize; i++) {
    xored[i] = buffer[entry.offset + i] ^ keyBytes[i & 3];
  }
  if (xored.length < 2 || (xored[0] & 0x0f) !== 8 || (((xored[0] << 8) | xored[1]) % 31) !== 0) {
    return null;
  }
  try {
    const inflated = inflateSync(xored, {maxOutputLength: entry.uncompSize});
    return inflated.length === entry.uncompSize ? inflated : null;
  } catch {
    return null;
  }
}

export function parseData2Remap(bytes) {
  let text;
  try {text = utf8Strict.decode(bytes);} catch {return null;}
  const chars = [...text];
  if (chars.length < 2 || chars.length % 2 !== 0) {return null;}
  const table = Buffer.alloc(cpkLimits.codepageBytes);
  const charMap = new Map();
  for (let i = 0; i < chars.length; i += 2) {
    const src = chars[i], dst = chars[i + 1];
    const srcCp = src.codePointAt(0), dstCp = dst.codePointAt(0);
    if (srcCp === undefined || dstCp === undefined || srcCp > 0xffff || dstCp > 0xffff) {return null;}
    if ((srcCp >= 0xd800 && srcCp <= 0xdfff) || (dstCp >= 0xd800 && dstCp <= 0xdfff)) {return null;}
    const existing = charMap.get(src);
    if (existing !== undefined && existing !== dst) {return null;}
    charMap.set(src, dst);
    table.writeUInt16LE(dstCp, srcCp * 2);
  }
  return {codepage: table, charMap, pairs: charMap.size};
}

export function parseData1Replacements(bytes, charMap) {
  const text = shiftJisDecoder.decode(bytes);
  const entries = new Map();
  for (const rawRecord of text.split("[n]")) {
    if (!rawRecord) {continue;}
    const sep = rawRecord.indexOf("[=]");
    if (sep <= 0) {continue;}
    const key = rawRecord.slice(0, sep);
    const rawValue = rawRecord.slice(sep + 3);
    let remapped = "";
    for (const ch of rawValue) {
      remapped += charMap.get(ch) ?? ch;
    }
    entries.set(key, remapped);
  }
  const sorted = [...entries.entries()].sort((a, b) => Buffer.from(a[0]).compare(Buffer.from(b[0])));
  return Object.fromEntries(sorted);
}

function patchIdFromCpk(logicalKey) {
  const base = posix.basename(logicalKey).replace(/\.cpk$/iu, "").trim();
  const clean = base.replace(/[\\/:*?"<>|]/gu, "_");
  requireCpk(clean.length > 0 && clean.length <= 75 && clean !== "." && clean !== ".." && safePath(clean));
  return clean;
}

function stemCandidates(cpkBase) {
  const stem = cpkBase.replace(/\.cpk$/iu, "");
  const out = [];
  const add = value => {if (value && !out.includes(value)) {out.push(value);}};
  const stripped = stem.replace(/(?:_|-)(?:chs|cht|cn|zh|patch)$/iu, "");
  add(stripped);
  add(stripped.toLowerCase());
  add(stem);
  add(stem.toLowerCase());
  return out;
}

async function discoverPasswordAndSources(input, projectRoot, cpkFile, cpkBuffer, data2Entry, data1Entry) {
  const cpkBase = posix.basename(cpkFile.logicalKey);
  const cpkLower = cpkBase.toLowerCase();
  const candidates = [];
  const matchedDlls = [];
  const addCandidate = value => {
    if (typeof value === "string" && value.length >= 1 && value.length <= 64 && /^[\x20-\x7e]+$/u.test(value) && !candidates.includes(value)) {
      candidates.push(value);
    }
  };

  for (const file of input.files) {
    if (!file.logicalKey.startsWith(projectRoot)) {continue;}
    const rel = file.logicalKey.slice(projectRoot.length);
    if (rel.includes("/") || !/\.dll$/iu.test(rel) || file.sizeBytes <= 0 || file.sizeBytes > cpkLimits.dllBytes) {continue;}
    input.signal?.throwIfAborted();
    const locator = requireLocator(input, file);
    const handle = await openContent(locator);
    let info = null;
    try {info = await inspectPeModule(handle, locator.sizeBytes, input.signal);} finally {await handle.close();}
    if (!info?.strings?.length) {continue;}
    const cpkIndex = info.strings.findIndex(s => s.toLowerCase() === cpkLower);
    const hasData2 = info.strings.some(s => s.toLowerCase() === "data2.bin");
    if (cpkIndex < 0 && !hasData2) {continue;}
    matchedDlls.push(file);
    if (cpkIndex >= 0) {
      for (let delta = 1; delta <= 6; delta++) {
        if (cpkIndex - delta >= 0) {addCandidate(info.strings[cpkIndex - delta]);}
        if (cpkIndex + delta < info.strings.length) {addCandidate(info.strings[cpkIndex + delta]);}
      }
    }
    for (const s of info.strings) {addCandidate(s);}
  }

  for (const stem of stemCandidates(cpkBase)) {addCandidate(stem);}

  for (const password of candidates) {
    const data2 = decryptCpkEntry(cpkBuffer, data2Entry, password);
    if (!data2) {continue;}
    const parsed2 = parseData2Remap(data2);
    if (!parsed2) {continue;}
    if (data1Entry) {
      const data1 = decryptCpkEntry(cpkBuffer, data1Entry, password);
      if (!data1) {continue;}
    }
    return {password, sources: [cpkFile, ...matchedDlls]};
  }
  return null;
}

function makePlanMeta(projectRoot, patchId, sources, hasData1) {
  const optionRoot = `.retrom/patches/${patchId}`;
  const overlayRoot = `${projectRoot}${optionRoot}`;
  const manifest = `${projectRoot}.retrom/launches/${patchId}.json`;
  const codepageKey = `${overlayRoot}/metadata/text-codepage.bin`;
  const replaceKey = `${overlayRoot}/metadata/text-replace.json`;
  const outputKeys = hasData1 ? [codepageKey, replaceKey] : [codepageKey];
  requireCpk(optionRoot.length <= 240 && `${optionRoot}/metadata/text-codepage.bin`.length <= 240, "RUNTIME_LIVEMAKER_PATCH_LIMIT");
  const outputs = [manifest, ...outputKeys];
  requireCpk(outputs.every(safePath), "RUNTIME_NORMALIZATION_CONFLICT");
  return {patchId, projectRoot, overlayRoot, optionRoot, manifest, codepageKey, replaceKey: hasData1 ? replaceKey : null, outputs, sources};
}

async function isAlreadyNormalized(input, meta) {
  const reserved = input.files.filter(file => file.logicalKey === meta.manifest || file.logicalKey.startsWith(`${meta.overlayRoot}/`));
  if (!reserved.length) {return false;}
  const previous = reserved.find(file => file.logicalKey === meta.manifest);
  requireCpk(previous && previous.sizeBytes <= cpkLimits.manifestBytes, "RUNTIME_NORMALIZATION_CONFLICT");
  const evidence = {};
  for (const file of input.files.filter(item => isKirikiriPatchManifest(item.logicalKey))) {
    requireCpk(file.sizeBytes <= cpkLimits.manifestBytes, "RUNTIME_NORMALIZATION_CONFLICT");
    const raw = await readContent(requireLocator(input, file));
    requireCpk(digest(raw) === file.sha256, "RUNTIME_CONTENT_CHANGED");
    evidence[file.logicalKey] = {text: utf8Strict.decode(raw)};
  }
  projectLaunchOptions({files: input.files, evidence, configuration: {content: {kind: "LIVEMAKER_PROJECT"}}});
  const parsed = JSON.parse(evidence[meta.manifest].text);
  const expectedSources = meta.sources.map(fact);
  requireCpk(
    parsed.kind === "LIVEMAKER_RESOURCE_PATCH" &&
    parsed.overlayRoot === meta.overlayRoot &&
    parsed.textCodepagePath === meta.codepageKey &&
    Array.isArray(parsed.sourceFiles) &&
    parsed.sourceFiles.length === expectedSources.length &&
    expectedSources.every(src => parsed.sourceFiles.some(item =>
      item.logicalKey === src.logicalKey && item.sizeBytes === src.sizeBytes && item.sha256 === src.sha256)) &&
    reserved.length === meta.outputs.length &&
    reserved.every(file => meta.outputs.includes(file.logicalKey)),
    "RUNTIME_NORMALIZATION_CONFLICT",
  );
  return true;
}

async function probe(input) {
  const projectRoot = livemakerProjectRoot(input.files);
  const plans = [];
  for (const file of input.files) {
    if (!file.logicalKey.startsWith(projectRoot)) {continue;}
    const rel = file.logicalKey.slice(projectRoot.length);
    if (rel.includes("/") || !/\.cpk$/iu.test(rel) || file.sizeBytes < 8 || file.sizeBytes > cpkLimits.archiveBytes) {continue;}
    input.signal?.throwIfAborted();
    const raw = await readContent(requireLocator(input, file));
    requireCpk(digest(raw) === file.sha256, "RUNTIME_CONTENT_CHANGED");
    const entries = parseCpkDirectory(raw);
    if (!entries) {continue;}
    const data2Entry = entries.find(entry => entry.name.toLowerCase() === "data2.bin");
    if (!data2Entry) {continue;}
    const data1Entry = entries.find(entry => entry.name.toLowerCase() === "data1.bin") ?? null;
    const discovered = await discoverPasswordAndSources(input, projectRoot, file, raw, data2Entry, data1Entry);
    requireCpk(discovered !== null, "RUNTIME_LIVEMAKER_PATCH_UNSUPPORTED");
    const patchId = patchIdFromCpk(file.logicalKey);
    const meta = makePlanMeta(projectRoot, patchId, discovered.sources, data1Entry !== null);
    if (await isAlreadyNormalized(input, meta)) {continue;}
    plans.push({
      format: "livemaker-gamehook-cpk",
      claims: meta.sources.map(src => src.logicalKey),
      preserveClaims: true,
      outputs: meta.outputs,
      cpkFile: file,
      password: discovered.password,
      data2Name: data2Entry.name,
      data1Name: data1Entry?.name ?? null,
      meta,
    });
  }
  return plans;
}

async function convert(input, plan) {
  for (const src of plan.meta.sources) {
    await verifyNormalizationSource(requireLocator(input, src), src.sha256, input.signal);
  }
  const cpkBytes = await readContent(requireLocator(input, plan.cpkFile));
  const entries = parseCpkDirectory(cpkBytes);
  requireCpk(entries !== null);
  const data2Entry = entries.find(entry => entry.name === plan.data2Name);
  requireCpk(data2Entry !== undefined);
  const data2Raw = decryptCpkEntry(cpkBytes, data2Entry, plan.password);
  requireCpk(data2Raw !== null);
  const parsed2 = parseData2Remap(data2Raw);
  requireCpk(parsed2 !== null);

  const resourceFiles = [];
  resourceFiles.push(await normalizationDestination(input, plan.meta.codepageKey, [parsed2.codepage]));

  let replacementCount = 0;
  if (plan.data1Name && plan.meta.replaceKey) {
    const data1Entry = entries.find(entry => entry.name === plan.data1Name);
    requireCpk(data1Entry !== undefined);
    const data1Raw = decryptCpkEntry(cpkBytes, data1Entry, plan.password);
    requireCpk(data1Raw !== null);
    const replacements = parseData1Replacements(data1Raw, parsed2.charMap);
    replacementCount = Object.keys(replacements).length;
    const replaceBytes = Buffer.from(JSON.stringify(replacements));
    resourceFiles.push(await normalizationDestination(input, plan.meta.replaceKey, [replaceBytes]));
  }

  const resources = resourceFiles.map(fact).sort((a, b) => Buffer.from(a.logicalKey).compare(Buffer.from(b.logicalKey)));
  const manifestObj = {
    kind: "LIVEMAKER_RESOURCE_PATCH",
    version: 1,
    label: `资源补丁：${plan.meta.patchId}`,
    textEncoding: "sjis",
    overlayRoot: plan.meta.overlayRoot,
    textCodepagePath: plan.meta.codepageKey,
    sourceFiles: plan.meta.sources.map(fact),
    resources,
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifestObj));
  requireCpk(manifestBytes.length <= cpkLimits.manifestBytes, "RUNTIME_LIVEMAKER_PATCH_LIMIT");
  const manifestFile = await normalizationDestination(input, plan.meta.manifest, [manifestBytes]);

  for (const src of plan.meta.sources) {
    await verifyNormalizationSource(requireLocator(input, src), src.sha256, input.signal);
  }
  await mkdir(input.auditRoot, {recursive: true});
  await writeFile(
    join(input.auditRoot, `livemaker-cpk-${digest(Buffer.from(plan.meta.patchId))}.json`),
    JSON.stringify({
      format: plan.format,
      patchId: plan.meta.patchId,
      sources: plan.meta.sources.map(fact),
      codepagePairs: parsed2.pairs,
      textReplacements: replacementCount,
      nativeCodeExecuted: false,
    }, null, 2),
  );

  return {
    files: [manifestFile, ...resourceFiles],
    summary: {
      archiveCount: 1,
      verifiedEntries: resources.length,
      details: [{code: "STATIC_RESOURCE_PATCH", file: plan.cpkFile.logicalKey, member: plan.meta.manifest}],
    },
  };
}

export const livemakerCpkNormalizer = Object.freeze({
  id: "livemaker-gamehook-cpk",
  version: 1,
  phase: "resource",
  priority: 115,
  platforms: ["livemaker"],
  formats: ["livemaker-gamehook-cpk"],
  probe,
  convert,
});
