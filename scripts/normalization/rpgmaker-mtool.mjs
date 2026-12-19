import {posix} from "node:path";
import {readContent} from "../runtime-host-content.mjs";
import {requireLocator, safePath} from "../runtime-archive-input.mjs";
import {normalizationDestination} from "./output.mjs";

const minimumDictBytes = 1024;
const maximumDictBytes = 32 * 1024 * 1024;
const maximumSystemBytes = 8 * 1024 * 1024;
const maximumManifestBytes = 256 * 1024;
const minimumEntries = 50;
const dictionaryFilename = "mtool-translation.json";

const utf8Decoder = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true});
const compareUtf8 = (left, right) => Buffer.from(left).compare(Buffer.from(right));
const fact = file => ({logicalKey: file.logicalKey, sizeBytes: file.sizeBytes, sha256: file.sha256});
const hasIgnoredSegment = path => path.split("/").some(part => {
  const lower = part.toLowerCase();
  return lower === ".retrom" || lower === "node_modules";
});
const excludedJsonPattern = /^(?:package(?:-lock)?\.json|.*\.(?:model3|cdi3|physics3|exp3|motion3|pose3|userdata3)\.json)$/iu;

function findRpgProjects(files) {
  const byLower = new Map();
  for (const file of files) {
    if (hasIgnoredSegment(file.logicalKey)) {continue;}
    const lower = file.logicalKey.toLowerCase();
    if (!byLower.has(lower)) {byLower.set(lower, file);}
  }
  const seenRoots = new Set();
  const projects = [];
  for (const file of files) {
    if (hasIgnoredSegment(file.logicalKey)) {continue;}
    const match = /^(.*\/)?js\/(rpg_core|rmmz_core)\.js$/iu.exec(file.logicalKey);
    if (!match) {continue;}
    const projectRoot = match[1] ?? "";
    const rootLower = projectRoot.toLowerCase();
    if (seenRoots.has(rootLower)) {continue;}
    const isMz = match[2].toLowerCase() === "rmmz_core";
    const hasEntry = byLower.has(`${rootLower}index.html`) || isMz && byLower.has(`${rootLower}fossilindex.html`);
    const systemFile = byLower.get(`${rootLower}data/system.json`);
    if (!hasEntry || !systemFile || systemFile.sizeBytes <= 0 || systemFile.sizeBytes > maximumSystemBytes) {continue;}
    seenRoots.add(rootLower);
    projects.push({projectRoot, systemFile});
  }
  return projects.sort((left, right) => compareUtf8(left.projectRoot, right.projectRoot));
}

function searchDirectories(projectRoot) {
  const dirs = [projectRoot];
  if (projectRoot.toLowerCase().endsWith("www/")) {
    dirs.push(projectRoot.slice(0, -4));
  }
  return dirs;
}

function candidateJsonFiles(files, projectRoot) {
  const dirs = new Set(searchDirectories(projectRoot));
  const candidates = [];
  for (const file of files) {
    if (hasIgnoredSegment(file.logicalKey)) {continue;}
    if (file.sizeBytes < minimumDictBytes || file.sizeBytes > maximumDictBytes) {continue;}
    const dir = file.logicalKey.slice(0, file.logicalKey.lastIndexOf("/") + 1);
    if (!dirs.has(dir)) {continue;}
    const base = posix.basename(file.logicalKey);
    if (!/\.json$/iu.test(base) || excludedJsonPattern.test(base)) {continue;}
    candidates.push(file);
  }
  return candidates.sort((left, right) => compareUtf8(left.logicalKey, right.logicalKey));
}

function addNonEmptyStrings(target, value) {
  if (typeof value === "string") {
    if (value.trim()) {target.add(value);}
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {addNonEmptyStrings(target, item);}
    return;
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) {addNonEmptyStrings(target, item);}
  }
}

function extractSystemTerms(system) {
  if (!system || typeof system !== "object" || Array.isArray(system)) {return null;}
  const terms = system.terms;
  if (!terms || typeof terms !== "object" || Array.isArray(terms)) {return null;}
  const commands = new Set();
  const allTerms = new Set();
  addNonEmptyStrings(commands, terms.commands);
  addNonEmptyStrings(allTerms, terms.commands);
  addNonEmptyStrings(allTerms, terms.basic);
  addNonEmptyStrings(allTerms, terms.params);
  addNonEmptyStrings(allTerms, terms.messages);
  if (typeof system.gameTitle === "string" && system.gameTitle.trim()) {allTerms.add(system.gameTitle);}
  return {commands: [...commands], allTerms: [...allTerms]};
}

function parseJsonc(text) {
  const withoutComments = text.replace(/("(?:\\.|[^"\\])*")|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//gu, (_, quoted) => quoted ?? "");
  const withoutTrailingCommas = withoutComments.replace(/("(?:\\.|[^"\\])*")|,\s*(?=[}\]])/gu, (_, quoted) => quoted ?? "");
  return JSON.parse(withoutTrailingCommas);
}

async function readJsonFile(input, file, {allowJsonc = false} = {}) {
  input.signal?.throwIfAborted();
  let bytes;
  try {
    bytes = await readContent(requireLocator(input, file), {signal: input.signal});
  } catch {
    return null;
  }
  const text = utf8Decoder.decode(bytes);
  try {
    return JSON.parse(text);
  } catch {
    if (!allowJsonc) {return null;}
    try {return parseJsonc(text);} catch {return null;}
  }
}

function parseMtoolDictionary(parsed) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {return null;}
  const keys = Object.keys(parsed);
  if (keys.length < minimumEntries) {return null;}
  const cleaned = {};
  let translatedCount = 0;
  for (const key of keys) {
    const value = parsed[key];
    if (typeof value !== "string") {return null;}
    if (value !== "" && value !== key) {
      cleaned[key] = value;
      if (value.trim() !== "") {translatedCount++;}
    }
  }
  if (translatedCount < minimumEntries) {return null;}
  return {raw: parsed, cleaned, translatedCount};
}

function termMatchStats(dict, terms) {
  let matched = 0;
  let changed = 0;
  for (const term of terms) {
    if (!Object.hasOwn(dict, term)) {continue;}
    matched++;
    if (dict[term] !== term && dict[term].trim() !== "") {changed++;}
  }
  return {matched, changed, total: terms.length};
}

function matchesSystemTerms(dict, systemTerms) {
  if (systemTerms.commands.length >= 5) {
    const stats = termMatchStats(dict, systemTerms.commands);
    return stats.matched / stats.total >= 0.5 && stats.changed >= Math.max(3, Math.ceil(stats.matched * 0.3));
  }
  if (systemTerms.allTerms.length >= 10) {
    const stats = termMatchStats(dict, systemTerms.allTerms);
    return stats.matched / stats.total >= 0.4 && stats.changed >= Math.max(4, Math.ceil(stats.matched * 0.3));
  }
  return false;
}

function inferPatchLabel(cleaned, sourceKey, multiple) {
  let cjkCount = 0;
  let kanaCount = 0;
  let sampled = 0;
  for (const value of Object.values(cleaned)) {
    if (sampled >= 200) {break;}
    sampled++;
    for (const ch of value) {
      const cp = ch.codePointAt(0);
      if (cp >= 0x4e00 && cp <= 0x9fff) {cjkCount++;}
      else if (cp >= 0x3040 && cp <= 0x30ff) {kanaCount++;}
    }
  }
  const base = cjkCount >= 20 && kanaCount * 4 < cjkCount ? "中文翻译补丁（MTool）" : "翻译补丁（MTool）";
  if (!multiple) {return base;}
  const stem = posix.basename(sourceKey).replace(/\.json$/iu, "").replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim();
  if (!stem) {return base;}
  const full = `${base}：${stem}`;
  return full.length <= 80 ? full : `${full.slice(0, 77)}...`;
}

async function detectProjectDictionaries(input, project, claimedSources) {
  const systemObj = await readJsonFile(input, project.systemFile);
  const systemTerms = extractSystemTerms(systemObj);
  if (!systemTerms) {return [];}
  const matched = [];
  for (const file of candidateJsonFiles(input.files, project.projectRoot)) {
    if (claimedSources.has(file.logicalKey)) {continue;}
    const parsed = await readJsonFile(input, file, {allowJsonc: true});
    const dict = parseMtoolDictionary(parsed);
    if (!dict || !matchesSystemTerms(dict.raw, systemTerms)) {continue;}
    matched.push({file, cleaned: dict.cleaned, translatedCount: dict.translatedCount});
  }
  return matched;
}

function buildPlan(projectRoot, item, multiple, existing, existingFolded) {
  const patchId = multiple ? `mtool-${item.file.sha256.slice(0, 8)}` : "mtool";
  const relativeRoot = `.retrom/patches/${patchId}`;
  if (relativeRoot.length > 240) {throw new Error("RUNTIME_MTOOL_PATCH_INVALID");}
  const overlayRoot = `${projectRoot}${relativeRoot}`;
  const dictPath = `${overlayRoot}/${dictionaryFilename}`;
  const manifest = `${projectRoot}.retrom/launches/${patchId}.json`;
  if (existing.has(manifest)) {return null;}
  if (existingFolded.has(manifest.toLowerCase()) || existingFolded.has(dictPath.toLowerCase())) {
    throw new Error("RUNTIME_NORMALIZATION_CONFLICT");
  }
  const outputs = [manifest, dictPath];
  if (!outputs.every(safePath)) {throw new Error("RUNTIME_MTOOL_PATCH_INVALID");}
  return {
    format: "rpgmaker-mtool",
    claims: [item.file.logicalKey],
    preserveClaims: true,
    outputs,
    file: item.file,
    projectRoot,
    overlayRoot,
    dictPath,
    manifest,
    label: inferPatchLabel(item.cleaned, item.file.logicalKey, multiple),
    cleaned: item.cleaned,
    translatedCount: item.translatedCount,
  };
}

async function probe(input) {
  const projects = findRpgProjects(input.files);
  if (!projects.length) {return [];}
  const existing = new Set(input.files.map(file => file.logicalKey));
  const existingFolded = new Set(input.files.map(file => file.logicalKey.toLowerCase()));
  const claimedSources = new Set();
  const plans = [];
  for (const project of projects) {
    const matched = await detectProjectDictionaries(input, project, claimedSources);
    const multiple = matched.length > 1;
    for (const item of matched) {
      const plan = buildPlan(project.projectRoot, item, multiple, existing, existingFolded);
      if (!plan) {continue;}
      claimedSources.add(item.file.logicalKey);
      plans.push(plan);
    }
  }
  return plans;
}

async function convert(input, plan) {
  const dictBytes = Buffer.from(JSON.stringify(plan.cleaned));
  const dictFile = await normalizationDestination(input, plan.dictPath, [dictBytes]);
  const sourceInsideProject = plan.file.logicalKey.startsWith(plan.projectRoot);
  const manifestPayload = {
    kind: "RPGMAKER_TRANSLATION_PATCH",
    version: 1,
    label: plan.label,
    overlayRoot: plan.overlayRoot,
    ...(sourceInsideProject ? {sourceFiles: [fact(plan.file)]} : {}),
    resources: [fact(dictFile)],
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifestPayload));
  if (manifestBytes.length > maximumManifestBytes) {throw new Error("RUNTIME_MTOOL_PATCH_LIMIT");}
  const manifestFile = await normalizationDestination(input, plan.manifest, [manifestBytes]);
  return {
    files: [dictFile, manifestFile],
    summary: {
      archiveCount: 1,
      verifiedEntries: 1,
      details: [{code: "TRANSLATION_PATCH", file: plan.file.logicalKey, member: plan.manifest}],
    },
  };
}

export const rpgMakerMtool = Object.freeze({
  id: "rpgmaker-mtool",
  phase: "resource",
  version: 1,
  priority: 200,
  platforms: ["rpgmaker"],
  formats: ["rpgmaker-mtool"],
  probe,
  convert,
});
