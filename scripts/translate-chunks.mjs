import {access, mkdir, readdir, rename, rm, stat, writeFile} from "node:fs/promises";
import {basename, dirname, join, relative, resolve} from "node:path";
import {readBoundedJson, writeAtomicJson} from "./runtime-translations.mjs";

const MANIFEST_FILENAME = "manifest.json";
const DEFAULT_CHUNK_SIZE = 120;
const DEFAULT_CONTEXT_LINES = 3;

function parseBoundedInt(value, fallback, min, max, label) {
  if (value === undefined || value === null || value === "") {return fallback;}
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new Error(`Invalid ${label} "${value}". Expected integer in ${min}..${max}.`);
  }
  return parsed;
}

async function fileExists(path) {
  try {
    const info = await stat(path);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

async function resolveInputSources(inputPath) {
  const abs = resolve(inputPath);
  const info = await stat(abs);
  if (info.isFile()) {
    return {rootDir: abs, files: [[basename(abs), abs]], speakersFile: null};
  }
  let scanRoot = abs;
  let speakersFile = null;
  const gtInputDir = join(abs, "gt_input");
  try {
    if ((await stat(gtInputDir)).isDirectory()) {scanRoot = gtInputDir;}
  } catch {
    // scanRoot remains abs
  }
  const speakersCandidate = join(abs, "speakers.json");
  if (await fileExists(speakersCandidate)) {speakersFile = speakersCandidate;}

  const files = [];
  async function walk(dir) {
    const entries = (await readdir(dir, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith(".")) {continue;}
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {await walk(full); continue;}
      if (!entry.isFile() || !/\.json(?:\.gz)?$/iu.test(entry.name)) {continue;}
      if (full === speakersFile || entry.name === "speakers.json") {
        speakersFile ??= full;
        continue;
      }
      files.push([relative(scanRoot, full).replace(/\\/gu, "/"), full]);
    }
  }
  await walk(scanRoot);
  if (files.length === 0) {
    throw new Error(`No GalTransl JSON files found under: ${scanRoot}`);
  }
  return {rootDir: scanRoot, files, speakersFile};
}

function normalizeGalTranslItems(raw, filePath) {
  if (!Array.isArray(raw)) {
    throw new Error(`Expected GalTransl JSON array in ${filePath}`);
  }
  return raw.map((item, idx) => {
    if (!item || typeof item !== "object" || typeof item.message !== "string") {
      throw new Error(`Invalid GalTransl item at ${filePath}[${idx}]`);
    }
    const name = typeof item.name === "string" && item.name.length > 0 ? item.name : undefined;
    return name ? {name, message: item.message} : {message: item.message};
  });
}

function formatCompactChunkJson({chunkId, sourceFile, startIndex, count, prevContext, items}) {
  const header = {
    chunkId,
    sourceFile,
    startIndex,
    count,
    ...(prevContext.length > 0 ? {prevContext} : {}),
  };
  const prefix = JSON.stringify(header).slice(0, -1);
  const rows = items.map(row => JSON.stringify(row)).join(",\n");
  return `${prefix},"items":[\n${rows}\n]}\n`;
}

async function writeAtomicUtf8(outputPath, content) {
  await mkdir(dirname(outputPath), {recursive: true});
  const temp = join(dirname(outputPath), `.chk-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
  try {
    await writeFile(temp, content, {encoding: "utf8", flag: "wx", mode: 0o600});
    await rename(temp, outputPath);
  } catch (error) {
    await rm(temp, {force: true}).catch(() => {});
    throw error;
  }
}

function normalizeOrigChunkItem(item, fallbackIdx) {
  if (Array.isArray(item)) {
    const idx = Number.isInteger(item[0]) ? item[0] : fallbackIdx;
    const message = typeof item[1] === "string" ? item[1] : "";
    const name = typeof item[2] === "string" && item[2].length > 0 ? item[2] : undefined;
    return name ? {idx, name, message} : {idx, message};
  }
  const idx = Number.isInteger(item?.idx) ? item.idx : fallbackIdx;
  const message = typeof item?.message === "string" ? item.message : "";
  const name = typeof item?.name === "string" && item.name.length > 0 ? item.name : undefined;
  return name ? {idx, name, message} : {idx, message};
}

export async function splitTranslationChunks({
  inputPath,
  outDir,
  chunkSize,
  contextLines,
  translatedDir,
}) {
  const size = parseBoundedInt(chunkSize, DEFAULT_CHUNK_SIZE, 10, 500, "--chunk-size");
  const ctxCount = parseBoundedInt(contextLines, DEFAULT_CONTEXT_LINES, 0, 10, "--context");
  const {files, speakersFile} = await resolveInputSources(inputPath);
  const absOut = resolve(outDir);
  const chunksSubdir = join(absOut, "chunks");
  await mkdir(chunksSubdir, {recursive: true});
  const absTranslated = translatedDir ? resolve(translatedDir) : null;

  const chunks = [];
  let totalEntries = 0;
  let totalChars = 0;
  let seq = 0;

  for (const [relName, absFile] of files) {
    const items = normalizeGalTranslItems(await readBoundedJson(absFile), absFile);
    for (let start = 0; start < items.length; start += size) {
      seq++;
      const chunkId = String(seq).padStart(4, "0");
      const slice = items.slice(start, start + size);
      const prevStart = Math.max(0, start - ctxCount);
      const prevContext = ctxCount > 0
        ? items.slice(prevStart, start).map(item => (item.name ? [item.message, item.name] : [item.message]))
        : [];
      const numbered = slice.map((item, idx) => (
        item.name ? [idx, item.message, item.name] : [idx, item.message]
      ));
      const charCount = slice.reduce((acc, item) => acc + item.message.length, 0);
      totalEntries += slice.length;
      totalChars += charCount;

      const relChunkFile = `chunks/${chunkId}.json`;
      await writeAtomicUtf8(join(absOut, relChunkFile), formatCompactChunkJson({
        chunkId,
        sourceFile: relName,
        startIndex: start,
        count: slice.length,
        prevContext,
        items: numbered,
      }));

      const done = absTranslated ? await fileExists(join(absTranslated, `${chunkId}.json`)) : false;
      chunks.push({
        chunkId,
        sourceFile: relName,
        startIndex: start,
        count: slice.length,
        charCount,
        file: relChunkFile,
        done,
      });
    }
  }

  const manifest = {
    manifestVersion: 1,
    chunkSize: size,
    contextLines: ctxCount,
    totalFiles: files.length,
    totalEntries,
    totalChars,
    totalChunks: chunks.length,
    ...(speakersFile ? {speakersFile} : {}),
    chunks,
  };
  const manifestPath = join(absOut, MANIFEST_FILENAME);
  await writeAtomicJson(manifestPath, manifest);
  const completedChunks = chunks.filter(item => item.done).length;
  return {
    command: "split",
    manifestPath,
    chunksDir: chunksSubdir,
    chunkSize: size,
    contextLines: ctxCount,
    totalFiles: files.length,
    totalEntries,
    totalChars,
    totalChunks: chunks.length,
    completedChunks,
    pendingChunks: chunks.length - completedChunks,
    ...(speakersFile ? {speakersFile} : {}),
  };
}

function parseTranslatedChunkPayload(raw, chunkId, expectedCount, allowPartial) {
  const list = Array.isArray(raw) ? raw : (raw && typeof raw === "object" && Array.isArray(raw.items) ? raw.items : null);
  if (!list) {
    throw new Error(`Translated chunk ${chunkId} must be a JSON array or {"items": [...]}`);
  }
  const byIndex = new Map();
  let usesExplicitIndex = false;

  for (let i = 0; i < list.length; i++) {
    const row = list[i];
    if (Array.isArray(row)) {
      if (row.length < 2 || !Number.isInteger(row[0]) || typeof row[1] !== "string") {
        throw new Error(`Invalid tuple item at chunk ${chunkId}[${i}]; expected [idx, "translation"]`);
      }
      usesExplicitIndex = true;
      const idx = row[0];
      if (idx < 0 || idx >= expectedCount || byIndex.has(idx)) {
        throw new Error(`Out-of-range or duplicate idx ${idx} in chunk ${chunkId}`);
      }
      const name = typeof row[2] === "string" && row[2].length > 0 ? row[2] : undefined;
      byIndex.set(idx, {message: row[1], name});
      continue;
    }
    if (row && typeof row === "object") {
      const text = typeof row.message === "string" ? row.message
        : (typeof row.translation === "string" ? row.translation : null);
      if (text === null) {
        throw new Error(`Missing "message" string at chunk ${chunkId}[${i}]`);
      }
      const name = typeof row.name === "string" && row.name.length > 0 ? row.name : undefined;
      if (row.idx !== undefined) {
        if (!Number.isInteger(row.idx) || row.idx < 0 || row.idx >= expectedCount || byIndex.has(row.idx)) {
          throw new Error(`Out-of-range or duplicate idx ${row.idx} in chunk ${chunkId}`);
        }
        usesExplicitIndex = true;
        byIndex.set(row.idx, {message: text, name});
      } else {
        byIndex.set(i, {message: text, name});
      }
      continue;
    }
    throw new Error(`Unsupported item type at chunk ${chunkId}[${i}]`);
  }

  if (!usesExplicitIndex && list.length !== expectedCount) {
    throw new Error(`Chunk ${chunkId} positional length mismatch: expected ${expectedCount}, got ${list.length}`);
  }
  if (usesExplicitIndex && byIndex.size < expectedCount && !allowPartial) {
    const missing = [];
    for (let i = 0; i < expectedCount; i++) {
      if (!byIndex.has(i)) {missing.push(i);}
    }
    throw new Error(`Chunk ${chunkId} missing indices: ${missing.slice(0, 10).join(", ")}`);
  }
  return byIndex;
}

async function loadSpeakerMap(speakersPath) {
  if (!speakersPath) {return null;}
  const parsed = await readBoundedJson(resolve(speakersPath));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Invalid speakers map JSON: ${speakersPath}`);
  }
  const map = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (typeof v === "string") {map[k] = v;}
  }
  return map;
}

export async function joinTranslationChunks({
  chunksDir,
  translatedDir,
  outDir,
  speakersPath,
  allowPartial = false,
}) {
  const absChunksRoot = resolve(chunksDir);
  const manifestPath = join(absChunksRoot, MANIFEST_FILENAME);
  await access(manifestPath);
  const manifest = await readBoundedJson(manifestPath);
  if (!manifest || manifest.manifestVersion !== 1 || !Array.isArray(manifest.chunks)) {
    throw new Error(`Invalid chunk manifest: ${manifestPath}`);
  }
  const absTranslated = resolve(translatedDir);
  const absOut = resolve(outDir);
  await mkdir(absOut, {recursive: true});
  const speakerMap = await loadSpeakerMap(speakersPath);

  const missingChunkIds = [];
  const assembledByFile = new Map();
  let completedChunks = 0;
  let translatedItems = 0;
  let fallbackItems = 0;

  for (const entry of manifest.chunks) {
    const origChunk = await readBoundedJson(join(absChunksRoot, entry.file));
    const origItems = origChunk.items.map((item, idx) => normalizeOrigChunkItem(item, idx));
    const transFile = join(absTranslated, `${entry.chunkId}.json`);
    const exists = await fileExists(transFile);
    let rows = assembledByFile.get(entry.sourceFile);
    if (!rows) {
      rows = [];
      assembledByFile.set(entry.sourceFile, rows);
    }

    if (!exists) {
      missingChunkIds.push(entry.chunkId);
      if (allowPartial) {
        for (const item of origItems) {
          rows.push(item.name ? {name: item.name, message: item.message} : {message: item.message});
          fallbackItems++;
        }
      }
      continue;
    }

    completedChunks++;
    const parsedMap = parseTranslatedChunkPayload(
      await readBoundedJson(transFile),
      entry.chunkId,
      origItems.length,
      allowPartial,
    );
    for (let i = 0; i < origItems.length; i++) {
      const orig = origItems[i];
      const translated = parsedMap.get(i);
      const message = translated && translated.message.length > 0 ? translated.message : orig.message;
      if (translated && translated.message.length > 0 && translated.message !== orig.message) {
        translatedItems++;
      } else if (!translated) {
        fallbackItems++;
      }
      if (orig.name) {
        const mappedSpeaker = speakerMap && speakerMap[orig.name]?.trim() ? speakerMap[orig.name].trim() : null;
        const name = mappedSpeaker || translated?.name || orig.name;
        rows.push({name, message});
      } else {
        rows.push({message});
      }
    }
  }

  if (missingChunkIds.length > 0 && !allowPartial) {
    const preview = missingChunkIds.slice(0, 10).join(", ");
    throw new Error(`Missing ${missingChunkIds.length} translated chunk(s): ${preview}`);
  }

  const outputFiles = [];
  for (const [relFile, items] of assembledByFile.entries()) {
    const dest = join(absOut, relFile);
    await writeAtomicJson(dest, items);
    outputFiles.push(dest);
  }
  if (speakerMap && Object.keys(speakerMap).length > 0) {
    const dest = join(absOut, "speakers.json");
    await writeAtomicJson(dest, speakerMap);
    outputFiles.push(dest);
  }

  return {
    command: "join",
    outputDir: absOut,
    totalChunks: manifest.chunks.length,
    completedChunks,
    missingChunks: missingChunkIds.length,
    translatedItems,
    fallbackItems,
    files: outputFiles,
  };
}
