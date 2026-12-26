import {rm, stat} from "node:fs/promises";
import {join} from "node:path";
import {livemakerProjectRoot} from "../../dist/runtime/index.js";
import {safePath} from "../runtime-archive-input.mjs";
import {readLocatorRange} from "./artemis-pfs.mjs";
import {
  VF_COMPRESS,
  extractVfEntryToFile,
  readVfEntryHead,
  scanLivemakerVfs,
} from "./livemaker-vf.mjs";
import {
  HEADER_PROBE_BYTES,
  SHA256_RE,
  derivedClipOutputRelPath,
  extractLocatorRangeToFile,
  hasLegacyVideoHeader,
  isNonNegativeInt,
  isPositiveInt,
  readDerivedMediaManifest,
  runDerivedMediaConversion,
  transcodeAndVerifyMp4,
  utf8Compare,
} from "./media-transcode.mjs";

export const LIVEMAKER_MEDIA_DIR = ".retrom/media/livemaker/";
export const LIVEMAKER_MEDIA_MANIFEST = `${LIVEMAKER_MEDIA_DIR}manifest.json`;
export const LIVEMAKER_MEDIA_KIND = "LIVEMAKER_DERIVED_MEDIA";

const VIDEO_EXT_RE = /\.(wmv|avi|mpg|mpeg)$/iu;
const MAX_VIDEO_CLIPS = 512;

async function verifyExistingDerivedMedia(context, projectRoot, mediaDir, manifestKey, mediaFiles) {
  const failConflict = () => {throw new Error("RUNTIME_NORMALIZATION_CONFLICT");};
  const manifestFile = mediaFiles.find(file => file.logicalKey === manifestKey);
  const parsed = await readDerivedMediaManifest(context, manifestFile, LIVEMAKER_MEDIA_KIND, MAX_VIDEO_CLIPS);
  const byKey = new Map(mediaFiles.map(file => [file.logicalKey, file]));
  const seenOutputs = new Set([manifestKey]);
  const seenKeys = new Set();
  for (const record of parsed.records) {
    if (!record || typeof record !== "object" || Array.isArray(record) ||
        typeof record.key !== "string" || !record.key || seenKeys.has(record.key) ||
        typeof record.output !== "string" || !record.output.startsWith(LIVEMAKER_MEDIA_DIR) || !safePath(record.output) ||
        record.mime !== "video/mp4" ||
        !isPositiveInt(record.width) || !isPositiveInt(record.height) ||
        !isNonNegativeInt(record.durationMs) || typeof record.hasAudio !== "boolean" ||
        !isPositiveInt(record.sourceSize) || !isPositiveInt(record.sizeBytes) ||
        typeof record.sha256 !== "string" || !SHA256_RE.test(record.sha256)) {
      failConflict();
    }
    seenKeys.add(record.key);
    const fullOutput = `${projectRoot}${record.output}`;
    if (!fullOutput.startsWith(mediaDir) || seenOutputs.has(fullOutput)) {
      failConflict();
    }
    const existing = byKey.get(fullOutput);
    if (!existing || existing.sizeBytes !== record.sizeBytes || existing.sha256 !== record.sha256) {
      failConflict();
    }
    seenOutputs.add(fullOutput);
  }
  if (seenOutputs.size !== mediaFiles.length) {
    failConflict();
  }
}

async function probe(context) {
  const projectRoot = livemakerProjectRoot(context.files);
  const mediaDir = `${projectRoot}${LIVEMAKER_MEDIA_DIR}`;
  const manifestKey = `${projectRoot}${LIVEMAKER_MEDIA_MANIFEST}`;
  const existingMedia = context.files.filter(file => file.logicalKey.startsWith(mediaDir));
  if (existingMedia.length > 0) {
    await verifyExistingDerivedMedia(context, projectRoot, mediaDir, manifestKey, existingMedia);
    return [];
  }

  const {entries} = await scanLivemakerVfs(context, projectRoot);
  const clips = [];
  for (const entry of entries.values()) {
    context.signal?.throwIfAborted();
    if (entry.size < 12 || !VIDEO_EXT_RE.test(entry.key)) {continue;}
    if (entry.kind === "loose") {
      const head = await readLocatorRange(entry.locator, 0, Math.min(HEADER_PROBE_BYTES, entry.size));
      if (!hasLegacyVideoHeader(head)) {continue;}
    } else if (entry.entry.compress === VF_COMPRESS.NONE) {
      const head = await readVfEntryHead(entry.vf, entry.entry, HEADER_PROBE_BYTES, context.signal);
      if (!head || !hasLegacyVideoHeader(head)) {continue;}
    }
    clips.push(entry);
    if (clips.length > MAX_VIDEO_CLIPS) {throw new Error("RUNTIME_NORMALIZATION_OUTPUT_INVALID");}
  }
  if (!clips.length) {return [];}

  clips.sort((a, b) => utf8Compare(a.key, b.key));
  const claims = [...new Set(clips.flatMap(clip => clip.sourceKeys))].sort(utf8Compare);
  const plannedClips = clips.map((clip, i) => {
    const outputRel = derivedClipOutputRelPath(LIVEMAKER_MEDIA_DIR, i, clip.key);
    const outputKey = `${projectRoot}${outputRel}`;
    return {...clip, outputRel, outputKey};
  });
  const outputs = [...plannedClips.map(clip => clip.outputKey), manifestKey];
  if (!outputs.every(safePath)) {throw new Error("RUNTIME_NORMALIZATION_CONFLICT");}

  return [{
    format: "livemaker-media-mp4",
    claims,
    outputs,
    preserveClaims: true,
    projectRoot,
    manifestKey,
    clips: plannedClips,
  }];
}

async function convertSingleClip(context, clip, index, {ffmpeg, ffprobe, tempRoot, threads, signal}) {
  signal.throwIfAborted();
  let inputPath = null;
  let tempInput = null;
  let sourceSize = clip.size;

  if (clip.kind === "loose" && clip.locator.offset === 0) {
    const fsInfo = await stat(clip.locator.path);
    if (fsInfo.size === clip.locator.sizeBytes) {
      inputPath = clip.locator.path;
      sourceSize = clip.locator.sizeBytes;
    }
  }
  if (!inputPath) {
    tempInput = join(tempRoot, `src-${index}.bin`);
    if (clip.kind === "loose") {
      const extracted = await extractLocatorRangeToFile(clip.locator, 0, clip.size, tempInput, signal);
      sourceSize = extracted.sizeBytes;
    } else {
      sourceSize = await extractVfEntryToFile(clip.vf, clip.entry, tempInput, signal);
    }
    inputPath = tempInput;
  }

  const outPath = join(context.outputRoot, clip.outputKey);
  let outputInfo;
  try {
    outputInfo = await transcodeAndVerifyMp4({
      ffmpeg,
      ffprobe,
      inputPath,
      outputPath: outPath,
      signal,
      probePrefix: "LIVEMAKER_MEDIA_PROBE_FAILED",
      transcodePrefix: "LIVEMAKER_MEDIA_TRANSCODE_FAILED",
      noVideoPrefix: "LIVEMAKER_MEDIA_NO_VIDEO_STREAM",
      outputInvalidPrefix: "LIVEMAKER_MEDIA_OUTPUT_INVALID",
      label: clip.key,
      threads,
    });
  } finally {
    if (tempInput) {await rm(tempInput, {force: true});}
  }

  return {
    file: {logicalKey: clip.outputKey, name: clip.outputKey, path: outPath, sizeBytes: outputInfo.sizeBytes, sha256: outputInfo.sha256},
    record: {
      key: clip.key,
      output: clip.outputRel,
      mime: "video/mp4",
      width: outputInfo.width,
      height: outputInfo.height,
      durationMs: outputInfo.durationMs,
      hasAudio: outputInfo.hasAudio,
      sourceSize,
      sizeBytes: outputInfo.sizeBytes,
      sha256: outputInfo.sha256,
    },
  };
}

function convert(context, plan) {
  return runDerivedMediaConversion(context, plan, {
    tempDirName: ".livemaker-media-tmp",
    kind: LIVEMAKER_MEDIA_KIND,
    convertClip: (clip, index, opts) => convertSingleClip(context, clip, index, opts),
  });
}

export const livemakerMedia = Object.freeze({
  id: "livemaker-media",
  phase: "resource",
  version: 1,
  priority: 120,
  platforms: ["livemaker"],
  formats: ["livemaker-media-mp4"],
  probe,
  convert,
});
