#!/usr/bin/env node
import {mkdir, readdir, stat} from "node:fs/promises";
import {basename, join, relative, resolve} from "node:path";
import {
  buildMetaFromExternalOriginals,
  exportExternalBundle,
  exportExternalDeltaBundle,
  importExternalTranslations,
  parseVnTranslationBytes,
  validateStandaloneTranslationPack,
} from "../dist/runtime/index.js";
import {readBoundedJson, readBoundedUploadBytes, writeAtomicJson} from "./runtime-translations.mjs";
import {joinTranslationChunks, splitTranslationChunks} from "./translate-chunks.mjs";
import {extractLocalGame} from "./translate-game-io.mjs";

const META_FILENAME = ".retrom-meta.json";
const FORMATS = new Set(["galtransl", "paratranz", "mtool"]);
const SCOPES = new Set(["pending", "issues", "untranslated"]);

function usage() {
  return [
    "retrom-translate — Offline VN translation validator, format bridge, and fallback extractor for Retrom",
    "",
    "Commands:",
    "  extract <game-dir-or-zip> -o <out-dir> [--format galtransl|paratranz|mtool] [--engine softpal|tyranoscript|nexas] [--tokenized]",
    "  prepare <external-orig-dir-or-file> --engine <engine> -o <out-dir> [--format galtransl|paratranz|mtool] [--tokenized]",
    "  split   <prepared-or-gt-dir> -o <chunks-dir> [--chunk-size 120] [--context 3] [--translated <chunks-out-dir>]",
    "  join    <chunks-dir> <chunks-out-dir> -o <gt-output-dir> [--speakers <speakers-zh.json>] [--allow-partial]",
    "  build   <translated-dir-or-file> (--meta <meta.json> | --orig <orig-dir-or-file> --engine <engine> | --engine <engine>) -o <ready.json> [--report <report.json>] [--strict]",
    "  delta   <ready-or-translated> (--meta <meta.json> | --orig <orig-dir-or-file> --engine <engine> | --engine <engine>) -o <delta-dir> [--format galtransl|paratranz|mtool] [--scope pending|issues|untranslated] [--tokenized]",
    "  patch   <base-ready.json> <delta-translated> (--meta <meta.json> | --orig <orig-dir-or-file> --engine <engine>) -o <merged.json> [--delta-meta <meta.json>] [--report <report.json>] [--strict]",
    "  check   <ready-or-mtool.json> [--engine <engine>] [--strict]",
    "",
  ].join("\n");
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "-h" || token === "--help") {flags.help = true; continue;}
    if (token === "--tokenized" || token === "--strict" || token === "--json" || token === "--allow-partial") {
      flags[token.slice(2)] = true;
      continue;
    }
    if (token === "-o" || token === "--out" || token === "--output") {flags.out = argv[++i]; continue;}
    if (token.startsWith("--")) {
      flags[token.slice(2)] = argv[++i];
      continue;
    }
    positional.push(token);
  }
  return {positional, flags};
}

function requireOption(value, label) {
  if (!value || typeof value !== "string") {throw new Error(`Missing required option: ${label}`);}
  return value;
}

async function readJsonFileMap(inputPath) {
  const abs = resolve(inputPath);
  const info = await stat(abs);
  const map = new Map();
  if (info.isFile()) {
    map.set(basename(abs), await readBoundedJson(abs));
    return map;
  }
  async function walk(dir) {
    const entries = await readdir(dir, {withFileTypes: true});
    for (const entry of entries) {
      if (entry.name.startsWith(".")) {continue;}
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {await walk(full); continue;}
      if (!entry.isFile() || !/\.json(?:\.gz)?$/iu.test(entry.name)) {continue;}
      const rel = relative(abs, full).replace(/\\/gu, "/");
      map.set(rel, await readBoundedJson(full));
    }
  }
  await walk(abs);
  if (map.size === 0) {throw new Error(`No translation JSON files found under: ${abs}`);}
  return map;
}

async function writeBundle(outDir, bundle) {
  const absOut = resolve(outDir);
  await mkdir(absOut, {recursive: true});
  const writtenPaths = [];
  for (const artifact of bundle.artifacts) {
    const dest = join(absOut, artifact.relativePath);
    await writeAtomicJson(dest, artifact.content);
    writtenPaths.push(dest);
  }
  const metaPath = join(absOut, META_FILENAME);
  await writeAtomicJson(metaPath, bundle.meta);
  return {metaPath, writtenPaths};
}

async function loadMetaFile(metaPath) {
  const resolved = resolve(metaPath);
  const info = await stat(resolved);
  const target = info.isDirectory() ? join(resolved, META_FILENAME) : resolved;
  const meta = await readBoundedJson(target);
  if (!meta || typeof meta !== "object" || meta.metaVersion !== 1 || !meta.source) {
    throw new Error(`Invalid retrom-translate metadata file: ${target}`);
  }
  return meta;
}

async function resolveMeta(flags, selfContainedFiles) {
  if (flags.meta) {return loadMetaFile(flags.meta);}
  if (flags.orig) {
    const engine = requireOption(flags.engine, "--engine <engine> (required with --orig)");
    const origFiles = await readJsonFileMap(flags.orig);
    return buildMetaFromExternalOriginals(origFiles, engine, {filterNoise: false});
  }
  if (flags.engine && selfContainedFiles) {
    return buildMetaFromExternalOriginals(selfContainedFiles, flags.engine, {filterNoise: false});
  }
  throw new Error("Provide --meta <meta.json>, --orig <orig-dir> --engine <engine>, or --engine <engine> for ParaTranz/MTool input.");
}

async function runExtract(positional, flags) {
  const gamePath = requireOption(positional[0], "<game-dir-or-zip>");
  const outDir = requireOption(flags.out, "-o <out-dir>");
  const format = flags.format || "galtransl";
  if (!FORMATS.has(format)) {throw new Error(`Unsupported format "${format}". Expected galtransl, paratranz, or mtool.`);}
  const source = await extractLocalGame(gamePath, flags.engine);
  const bundle = exportExternalBundle(source, {format, tokenized: Boolean(flags.tokenized)});
  const {metaPath, writtenPaths} = await writeBundle(outDir, bundle);
  return {
    command: "extract",
    engine: source.engine,
    format,
    tokenized: Boolean(flags.tokenized),
    stats: source.stats,
    metaPath,
    files: writtenPaths,
  };
}

async function runPrepare(positional, flags) {
  const origPath = requireOption(positional[0], "<external-orig-dir-or-file>");
  const engine = requireOption(flags.engine, "--engine <engine>");
  const outDir = requireOption(flags.out, "-o <out-dir>");
  const format = flags.format || "galtransl";
  if (!FORMATS.has(format)) {throw new Error(`Unsupported format "${format}". Expected galtransl, paratranz, or mtool.`);}
  const origFiles = await readJsonFileMap(origPath);
  const baseMeta = buildMetaFromExternalOriginals(origFiles, engine, {filterNoise: true});
  const bundle = exportExternalBundle(baseMeta.source, {format, tokenized: Boolean(flags.tokenized)});
  const {metaPath, writtenPaths} = await writeBundle(outDir, bundle);
  return {
    command: "prepare",
    engine: baseMeta.source.engine,
    format,
    tokenized: Boolean(flags.tokenized),
    stats: baseMeta.source.stats,
    metaPath,
    files: writtenPaths,
  };
}

async function runBuild(positional, flags) {
  const translatedPath = requireOption(positional[0], "<translated-dir-or-file>");
  const outPath = requireOption(flags.out, "-o <ready.json>");
  const translatedFiles = await readJsonFileMap(translatedPath);
  const meta = await resolveMeta(flags, translatedFiles);
  const merged = importExternalTranslations(meta.source, meta, translatedFiles);
  const written = await writeAtomicJson(resolve(outPath), merged.document);
  if (flags.report) {
    await writeAtomicJson(resolve(flags.report), {report: merged.report, issues: merged.issues});
  }
  if (flags.strict && merged.issues.length > 0) {
    process.exitCode = 2;
  }
  return {
    command: "build",
    engine: merged.document.engine,
    outputPath: resolve(outPath),
    sizeBytes: written.sizeBytes,
    sha256: written.sha256,
    report: merged.report,
    issueCount: merged.issues.length,
  };
}

async function runDelta(positional, flags) {
  const inputPath = requireOption(positional[0], "<ready-or-translated>");
  const outDir = requireOption(flags.out, "-o <delta-dir>");
  const translatedFiles = await readJsonFileMap(inputPath);
  const meta = await resolveMeta(flags, translatedFiles);
  const format = flags.format || meta.format || "galtransl";
  const scope = flags.scope || "pending";
  if (!FORMATS.has(format)) {throw new Error(`Unsupported format "${format}".`);}
  if (!SCOPES.has(scope)) {throw new Error(`Unsupported scope "${scope}". Expected pending, issues, or untranslated.`);}
  const merged = importExternalTranslations(meta.source, meta, translatedFiles);
  const tokenized = flags.tokenized !== undefined ? Boolean(flags.tokenized) : Boolean(meta.tokenized);
  const bundle = exportExternalDeltaBundle(meta.source, merged.document, merged.issues, {
    format, scope, tokenized,
  });
  const {metaPath: deltaMetaPath, writtenPaths} = await writeBundle(outDir, bundle);
  return {
    command: "delta",
    engine: meta.source.engine,
    format,
    scope,
    tokenized,
    stats: bundle.meta.source.stats,
    metaPath: deltaMetaPath,
    files: writtenPaths,
  };
}

async function runPatch(positional, flags) {
  const basePath = requireOption(positional[0], "<base-ready.json>");
  const deltaPath = requireOption(positional[1], "<delta-translated>");
  const outPath = requireOption(flags.out, "-o <merged.json>");
  const meta = await resolveMeta(flags);
  const baseBytes = await readBoundedUploadBytes(resolve(basePath));
  const baseDoc = parseVnTranslationBytes(baseBytes, "RUNTIME_TRANSLATION_INVALID");
  const baseCheck = importExternalTranslations(meta.source, meta, new Map([["base.json", baseDoc]]));
  const deltaMeta = flags["delta-meta"] ? await loadMetaFile(flags["delta-meta"]) : meta;
  const deltaFiles = await readJsonFileMap(deltaPath);
  const merged = importExternalTranslations(meta.source, deltaMeta, deltaFiles, {
    base: baseCheck.document,
    existingIssues: baseCheck.issues,
  });
  const written = await writeAtomicJson(resolve(outPath), merged.document);
  if (flags.report) {
    await writeAtomicJson(resolve(flags.report), {report: merged.report, issues: merged.issues});
  }
  if (flags.strict && merged.issues.length > 0) {
    process.exitCode = 2;
  }
  return {
    command: "patch",
    engine: merged.document.engine,
    outputPath: resolve(outPath),
    sizeBytes: written.sizeBytes,
    sha256: written.sha256,
    report: merged.report,
    issueCount: merged.issues.length,
  };
}

async function runCheck(positional, flags) {
  const inputPath = requireOption(positional[0], "<ready-or-mtool.json>");
  const parsed = await readBoundedJson(resolve(inputPath));
  const checked = validateStandaloneTranslationPack(parsed, flags.engine);
  if (flags.strict && checked.issues.length > 0) {
    process.exitCode = 2;
  }
  return {
    command: "check",
    engine: checked.document.engine,
    stats: checked.document.stats,
    report: checked.report,
    issueCount: checked.issues.length,
  };
}

async function runSplit(positional, flags) {
  const inputPath = requireOption(positional[0], "<prepared-or-gt-dir>");
  const outDir = requireOption(flags.out, "-o <chunks-dir>");
  return splitTranslationChunks({
    inputPath,
    outDir,
    chunkSize: flags["chunk-size"],
    contextLines: flags.context,
    translatedDir: flags.translated,
  });
}

async function runJoin(positional, flags) {
  const chunksDir = requireOption(positional[0], "<chunks-dir>");
  const translatedDir = requireOption(positional[1], "<chunks-out-dir>");
  const outDir = requireOption(flags.out, "-o <gt-output-dir>");
  return joinTranslationChunks({
    chunksDir,
    translatedDir,
    outDir,
    speakersPath: flags.speakers,
    allowPartial: Boolean(flags["allow-partial"]),
  });
}

export async function runCli(argv) {
  const [command, ...rest] = argv;
  if (!command || command === "-h" || command === "--help") {
    process.stdout.write(usage());
    return null;
  }
  const {positional, flags} = parseArgs(rest);
  if (flags.help) {
    process.stdout.write(usage());
    return null;
  }
  switch (command) {
  case "extract": return runExtract(positional, flags);
  case "prepare": return runPrepare(positional, flags);
  case "split": return runSplit(positional, flags);
  case "join": return runJoin(positional, flags);
  case "build": return runBuild(positional, flags);
  case "delta": return runDelta(positional, flags);
  case "patch": return runPatch(positional, flags);
  case "check": return runCheck(positional, flags);
  default: throw new Error(`Unknown command "${command}". Run with --help for usage.`);
  }
}

const isEntrypoint = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname);
if (isEntrypoint) {
  try {
    const result = await runCli(process.argv.slice(2));
    if (result) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
