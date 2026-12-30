import {rm} from "node:fs/promises";
import {join} from "node:path";
import {requireLocator, safePath} from "../runtime-archive-input.mjs";
import {readLocatorRange} from "./artemis-pfs.mjs";
import {
  HEADER_PROBE_BYTES,
  SHA256_RE,
  deduplicateClipTranscode,
  derivedClipOutputRelPath,
  hasLegacyVideoHeader,
  hasMatroskaVideoHeader,
  isNonNegativeInt,
  isPositiveInt,
  prepareLooseClipInput,
  readDerivedMediaManifest,
  runDerivedMediaConversion,
  transcodeAndVerifyMp4,
  utf8Compare,
} from "./media-transcode.mjs";
import {extractRpaEntryToFile, readRpaArchiveIndex, readRpaEntryHead} from "./renpy-rpa.mjs";

export const RENPY_MEDIA_DIR = ".retrom/media/renpy/";
export const RENPY_MEDIA_MANIFEST = `${RENPY_MEDIA_DIR}manifest.json`;
export const RENPY_MEDIA_KIND = "RENPY_DERIVED_MEDIA";

const VIDEO_EXT_RE = /\.(avi|wmv|asf|mpg|mpeg|m2v|ts|ogv|flv|mkv|webm|mp4|m4v|mov)$/iu;
const GAME_PREFIX_RE = /^game\//iu;
const RPA_PATH_RE = /^game\/.+\.rpa$/iu;
const MAX_VIDEO_CLIPS = 512;

function isUnsupportedVideoHeader(header) {
  return hasLegacyVideoHeader(header) || hasMatroskaVideoHeader(header);
}

function normalizeGameKey(raw) {
  const normalized = raw.replaceAll("\\", "/").replace(/^\/+/u, "").normalize("NFC").toLowerCase();
  return safePath(normalized) ? normalized : null;
}

function isOutsideRetromAndCache(logicalKey) {
  const lower = logicalKey.toLowerCase();
  return !logicalKey.split("/").includes(".retrom") && !lower.startsWith("game/cache/");
}

function validateRecordShape(record, seenKeys) {
  if (!record || typeof record !== "object" || Array.isArray(record) ||
      typeof record.key !== "string" || !record.key || !safePath(record.key) ||
      record.key !== record.key.normalize("NFC").toLowerCase() || seenKeys.has(record.key) ||
      !isPositiveInt(record.sourceSize) ||
      typeof record.sourceSha256 !== "string" || !SHA256_RE.test(record.sourceSha256) ||
      typeof record.output !== "string" || !record.output.startsWith(RENPY_MEDIA_DIR) || !safePath(record.output) ||
      record.output.slice(RENPY_MEDIA_DIR.length).includes("/") || !record.output.endsWith(".mp4") ||
      record.mime !== "video/mp4" ||
      !isPositiveInt(record.width) || !isPositiveInt(record.height) ||
      !isNonNegativeInt(record.durationMs) || typeof record.hasAudio !== "boolean" ||
      !isPositiveInt(record.sizeBytes) ||
      typeof record.sha256 !== "string" || !SHA256_RE.test(record.sha256)) {
    throw new Error("RUNTIME_NORMALIZATION_CONFLICT");
  }
}

async function verifyExistingDerivedMedia(context, mediaFiles) {
  const manifestFile = mediaFiles.find(file => file.logicalKey === RENPY_MEDIA_MANIFEST);
  const parsed = await readDerivedMediaManifest(context, manifestFile, RENPY_MEDIA_KIND, MAX_VIDEO_CLIPS);
  const byKey = new Map(mediaFiles.map(file => [file.logicalKey, file]));
  const seenOutputs = new Set([RENPY_MEDIA_MANIFEST]);
  const seenKeys = new Set();
  for (const record of parsed.records) {
    validateRecordShape(record, seenKeys);
    seenKeys.add(record.key);
    if (seenOutputs.has(record.output)) {throw new Error("RUNTIME_NORMALIZATION_CONFLICT");}
    const existing = byKey.get(record.output);
    if (!existing || existing.sizeBytes !== record.sizeBytes || existing.sha256 !== record.sha256) {
      throw new Error("RUNTIME_NORMALIZATION_CONFLICT");
    }
    seenOutputs.add(record.output);
  }
  if (seenOutputs.size !== mediaFiles.length) {
    throw new Error("RUNTIME_NORMALIZATION_CONFLICT");
  }
}

async function scanRenpyVideoClips(context) {
  const byKey = new Map();
  const gameFiles = context.files
    .filter(file => GAME_PREFIX_RE.test(file.logicalKey) && isOutsideRetromAndCache(file.logicalKey))
    .sort((a, b) => utf8Compare(a.logicalKey, b.logicalKey));

  for (const file of gameFiles) {
    context.signal?.throwIfAborted();
    if (file.sizeBytes < 12 || !VIDEO_EXT_RE.test(file.logicalKey)) {continue;}
    const key = normalizeGameKey(file.logicalKey.slice(5));
    if (!key || byKey.has(key)) {continue;}
    const locator = requireLocator(context, file);
    const head = await readLocatorRange(locator, 0, Math.min(HEADER_PROBE_BYTES, file.sizeBytes));
    if (!isUnsupportedVideoHeader(head)) {continue;}
    byKey.set(key, {kind: "loose", key, size: file.sizeBytes, file, locator, claimKeys: [file.logicalKey]});
    if (byKey.size > MAX_VIDEO_CLIPS) {throw new Error("RUNTIME_NORMALIZATION_OUTPUT_INVALID");}
  }

  const rpaFiles = gameFiles.filter(file => RPA_PATH_RE.test(file.logicalKey));
  for (const archiveFile of rpaFiles) {
    context.signal?.throwIfAborted();
    const archive = await readRpaArchiveIndex(context, archiveFile);
    if (!archive) {continue;}
    for (const entry of archive.entries) {
      context.signal?.throwIfAborted();
      if (entry.totalSize < 12 || !VIDEO_EXT_RE.test(entry.name)) {continue;}
      const key = normalizeGameKey(entry.name);
      if (!key || byKey.has(key)) {continue;}
      const head = await readRpaEntryHead(archive.locator, entry.segments, Math.min(HEADER_PROBE_BYTES, entry.totalSize), context.signal);
      if (!isUnsupportedVideoHeader(head)) {continue;}
      byKey.set(key, {
        kind: "rpa",
        key,
        size: entry.totalSize,
        locator: archive.locator,
        segments: entry.segments,
        claimKeys: [archiveFile.logicalKey],
      });
      if (byKey.size > MAX_VIDEO_CLIPS) {throw new Error("RUNTIME_NORMALIZATION_OUTPUT_INVALID");}
    }
  }
  return [...byKey.values()].sort((a, b) => utf8Compare(a.key, b.key));
}

async function probe(context) {
  const existingMedia = context.files.filter(file => file.logicalKey.startsWith(RENPY_MEDIA_DIR));
  if (existingMedia.length > 0) {
    await verifyExistingDerivedMedia(context, existingMedia);
    return [];
  }
  const clips = await scanRenpyVideoClips(context);
  if (!clips.length) {return [];}

  const claims = [...new Set(clips.flatMap(clip => clip.claimKeys))].sort(utf8Compare);
  const plannedClips = clips.map((clip, i) => ({
    ...clip,
    outputKey: derivedClipOutputRelPath(RENPY_MEDIA_DIR, i, clip.key),
  }));
  const outputs = [...plannedClips.map(clip => clip.outputKey), RENPY_MEDIA_MANIFEST];
  if (!outputs.every(safePath)) {throw new Error("RUNTIME_NORMALIZATION_CONFLICT");}

  return [{
    format: "renpy-media-mp4",
    claims,
    outputs,
    preserveClaims: true,
    manifestKey: RENPY_MEDIA_MANIFEST,
    clips: plannedClips,
  }];
}

async function prepareRenpyClipInput(clip, index, tempRoot, signal) {
  if (clip.kind === "loose") {
    return prepareLooseClipInput(clip, index, tempRoot, signal);
  }
  const tempInput = join(tempRoot, `src-${index}.bin`);
  const extracted = await extractRpaEntryToFile(clip.locator, clip.segments, tempInput, signal);
  if (extracted.sizeBytes !== clip.size) {
    await rm(tempInput, {force: true});
    throw new Error("RUNTIME_CONTENT_CHANGED");
  }
  return {inputPath: tempInput, tempInput, sourceSize: extracted.sizeBytes, sourceSha256: extracted.sha256};
}

async function convertSingleClip(context, clip, index, {ffmpeg, ffprobe, tempRoot, threads, signal, transcodedBySource}) {
  signal.throwIfAborted();
  const prepared = await prepareRenpyClipInput(clip, index, tempRoot, signal);
  const outPath = join(context.outputRoot, clip.outputKey);
  const sourceKey = `${prepared.sourceSize}:${prepared.sourceSha256}`;
  let outputInfo;
  try {
    outputInfo = await deduplicateClipTranscode(transcodedBySource, sourceKey, outPath, signal, () => transcodeAndVerifyMp4({
      ffmpeg,
      ffprobe,
      inputPath: prepared.inputPath,
      outputPath: outPath,
      signal,
      probePrefix: "RENPY_MEDIA_PROBE_FAILED",
      transcodePrefix: "RENPY_MEDIA_TRANSCODE_FAILED",
      noVideoPrefix: "RENPY_MEDIA_NO_VIDEO_STREAM",
      outputInvalidPrefix: "RENPY_MEDIA_OUTPUT_INVALID",
      label: clip.key,
      threads,
    }));
  } finally {
    if (prepared.tempInput) {await rm(prepared.tempInput, {force: true});}
  }
  return {
    file: {logicalKey: clip.outputKey, name: clip.outputKey, path: outPath, sizeBytes: outputInfo.sizeBytes, sha256: outputInfo.sha256},
    record: {
      key: clip.key,
      sourceSize: prepared.sourceSize,
      sourceSha256: prepared.sourceSha256,
      output: clip.outputKey,
      mime: "video/mp4",
      width: outputInfo.width,
      height: outputInfo.height,
      durationMs: outputInfo.durationMs,
      hasAudio: outputInfo.hasAudio,
      sizeBytes: outputInfo.sizeBytes,
      sha256: outputInfo.sha256,
    },
  };
}

function convert(context, plan) {
  const transcodedBySource = new Map();
  return runDerivedMediaConversion(context, plan, {
    tempDirName: ".renpy-media-tmp",
    kind: RENPY_MEDIA_KIND,
    convertClip: (clip, index, opts) => convertSingleClip(context, clip, index, {...opts, transcodedBySource}),
  });
}

export const renpyMedia = Object.freeze({
  id: "renpy-media",
  phase: "resource",
  version: 1,
  priority: 120,
  platforms: ["renpy"],
  formats: ["renpy-media-mp4"],
  probe,
  convert,
});
