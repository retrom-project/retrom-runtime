import {catSystem2ProjectRoot} from "../../dist/runtime/index.js";
import {contentStream, readContent} from "../runtime-host-content.mjs";
import {requireLocator, safePath} from "../runtime-archive-input.mjs";
import {normalizationDestination, verifyNormalizationSource} from "./output.mjs";
import {buildCp932CodepageTable, parseUifCharacterSubstitution} from "./uif-codepage.mjs";

const compare = (a, b) => Buffer.from(a).compare(Buffer.from(b));
const fact = file => ({logicalKey: file.logicalKey, sizeBytes: file.sizeBytes, sha256: file.sha256});
const PATCH_ID = "uif-char-sub";
const CODEPAGE_REL = "metadata/text-codepage.bin";

const PLATFORM_SPECS = Object.freeze({
  catsystem2: {
    manifestKind: "CATSYSTEM2_RESOURCE_PATCH",
    textEncoding: "cp932",
    resolveRoot: files => {
      try {return catSystem2ProjectRoot(files);} catch {return null;}
    },
  },
  ai5win: {
    manifestKind: "AI5WIN_RESOURCE_PATCH",
    textEncoding: "sjis",
    resolveRoot: () => "",
  },
});

function parentDirectory(dir) {
  if (!dir) {return null;}
  const trimmed = dir.replace(/\/+$/u, "");
  const slash = trimmed.lastIndexOf("/");
  return slash < 0 ? "" : trimmed.slice(0, slash + 1);
}

function findDirectFile(files, dir, pattern) {
  return files.find(file => {
    if (!file.logicalKey.startsWith(dir) || file.logicalKey.split("/").includes(".retrom")) {return false;}
    const rel = file.logicalKey.slice(dir.length);
    return !rel.includes("/") && pattern.test(rel);
  }) ?? null;
}

function collectSplitRootAssets(files, sourceDir, projectRoot) {
  const extras = [];
  for (const file of files) {
    if (!file.logicalKey.startsWith(sourceDir) || file.logicalKey.startsWith(projectRoot)) {continue;}
    if (file.logicalKey.split("/").includes(".retrom")) {continue;}
    const rel = file.logicalKey.slice(sourceDir.length);
    if (/^update[^/]*\.int$/iu.test(rel) || /^scene\/.+\.cst$/iu.test(rel)) {
      extras.push({source: file, rel});
    }
  }
  return extras.sort((a, b) => compare(a.rel, b.rel));
}

export async function findActiveUifConfig(context, projectRoot, allowParentDir) {
  let sourceDir = projectRoot;
  let configFile = findDirectFile(context.files, projectRoot, /^uif_config\.json$/iu);
  if (!configFile && allowParentDir && projectRoot) {
    const parent = parentDirectory(projectRoot);
    if (parent !== null) {
      const parentConfig = findDirectFile(context.files, parent, /^uif_config\.json$/iu);
      if (parentConfig) {
        sourceDir = parent;
        configFile = parentConfig;
      }
    }
  }
  if (!configFile || configFile.sizeBytes === 0 || configFile.sizeBytes > 1024 * 1024) {return null;}
  const raw = await readContent(requireLocator(context, configFile));
  const sub = parseUifCharacterSubstitution(raw);
  return sub ? {sourceDir, configFile, sub} : null;
}

async function probe(context) {
  const spec = PLATFORM_SPECS[context.platformId];
  if (!spec) {return [];}
  const projectRoot = spec.resolveRoot(context.files);
  if (projectRoot === null) {return [];}
  // If container phase (e.g. EVB) already produced launch manifests for this project root, do not duplicate.
  const launchPrefix = `${projectRoot}.retrom/launches/`;
  if (context.files.some(file => file.logicalKey.startsWith(launchPrefix) && file.logicalKey.endsWith(".json"))) {
    return [];
  }
  const active = await findActiveUifConfig(context, projectRoot, context.platformId === "catsystem2");
  if (!active) {return [];}
  const {sourceDir, configFile, sub} = active;

  const overlayRoot = `${projectRoot}.retrom/patches/${PATCH_ID}`;
  const manifestKey = `${projectRoot}.retrom/launches/${PATCH_ID}.json`;
  const codepageKey = `${overlayRoot}/${CODEPAGE_REL}`;

  const copies = [];
  if (sourceDir !== projectRoot && context.platformId === "catsystem2") {
    for (const extra of collectSplitRootAssets(context.files, sourceDir, projectRoot)) {
      const destKey = `${overlayRoot}/${extra.rel}`;
      if (safePath(destKey)) {copies.push({source: extra.source, logicalKey: destKey});}
    }
  }

  // Optional bundled font beside uif_config.json (prefer single .ttf/.otf if present)
  const fonts = context.files
    .filter(file => {
      if (!file.logicalKey.startsWith(sourceDir) || file.logicalKey.split("/").includes(".retrom")) {return false;}
      const rel = file.logicalKey.slice(sourceDir.length);
      return !rel.includes("/") && /\.(?:ttf|otf)$/iu.test(rel);
    })
    .sort((a, b) => compare(a.logicalKey, b.logicalKey));
  let fontCopy = null;
  if (fonts.length === 1) {
    const rel = fonts[0].logicalKey.slice(sourceDir.length);
    const destKey = `${overlayRoot}/${rel}`;
    if (safePath(destKey)) {fontCopy = {source: fonts[0], logicalKey: destKey};}
  }

  const outputs = [codepageKey, ...copies.map(c => c.logicalKey), ...(fontCopy ? [fontCopy.logicalKey] : []), manifestKey];
  const claims = [...new Set([configFile.logicalKey, ...copies.map(c => c.source.logicalKey), ...(fontCopy ? [fontCopy.source.logicalKey] : [])])].sort(compare);
  const sourceFiles = configFile.logicalKey.startsWith(projectRoot)
    ? [configFile, ...copies.filter(c => c.source.logicalKey.startsWith(projectRoot)).map(c => c.source),
      ...(fontCopy && fontCopy.source.logicalKey.startsWith(projectRoot) ? [fontCopy.source] : [])]
    : [];

  return [{
    format: "uif-char-sub",
    claims,
    outputs: outputs.sort(compare),
    preserveClaims: true,
    uif: {
      spec,
      configFile,
      sources: sub.sources,
      targets: sub.targets,
      overlayRoot,
      manifestKey,
      codepageKey,
      copies,
      fontCopy,
      sourceFiles,
    },
  }];
}

async function convert(context, plan) {
  const {spec, configFile, sources, targets, overlayRoot, manifestKey, codepageKey, copies, fontCopy, sourceFiles} = plan.uif;
  const configLocator = requireLocator(context, configFile);
  await verifyNormalizationSource(configLocator, configFile.sha256, context.signal);

  const codepageBytes = buildCp932CodepageTable(sources, targets);
  const written = [await normalizationDestination(context, codepageKey, [codepageBytes])];

  for (const item of [...copies, ...(fontCopy ? [fontCopy] : [])]) {
    const loc = requireLocator(context, item.source);
    await verifyNormalizationSource(loc, item.source.sha256, context.signal);
    const copied = await normalizationDestination(context, item.logicalKey, contentStream(loc, {signal: context.signal}));
    if (copied.sizeBytes !== item.source.sizeBytes || copied.sha256 !== item.source.sha256) {
      throw new Error("RUNTIME_CONTENT_CHANGED");
    }
    written.push(copied);
  }

  const manifest = {
    kind: spec.manifestKind,
    version: 1,
    label: "中文字符映射补丁 (UIF)",
    overlayRoot,
    textEncoding: spec.textEncoding,
    textCodepagePath: codepageKey,
    ...(fontCopy ? {fontPath: fontCopy.logicalKey} : {}),
    ...(sourceFiles.length ? {sourceFiles: sourceFiles.map(fact).sort((a, b) => compare(a.logicalKey, b.logicalKey))} : {}),
    resources: written.map(fact).sort((a, b) => compare(a.logicalKey, b.logicalKey)),
  };
  const manifestFile = await normalizationDestination(context, manifestKey, [Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8")]);
  return {
    files: [...written, manifestFile],
    summary: {archiveCount: 1, verifiedEntries: written.length},
  };
}

export const uifPatch = Object.freeze({
  id: "uif-char-sub",
  version: 1,
  phase: "resource",
  priority: 120,
  platforms: ["catsystem2", "ai5win"],
  formats: ["uif-char-sub"],
  probe,
  convert,
});
