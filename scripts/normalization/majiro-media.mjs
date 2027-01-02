import {rm} from "node:fs/promises";
import {join} from "node:path";
import {majiroProjectRoot} from "../../dist/runtime/index.js";
import {requireLocator, safePath} from "../runtime-archive-input.mjs";
import {readLocatorRange} from "./artemis-pfs.mjs";
import {
  HEADER_PROBE_BYTES,
  buildDerivedMediaPlan,
  deduplicateClipTranscode,
  hasLegacyVideoHeader,
  hasMatroskaVideoHeader,
  prepareLooseClipInput,
  runDerivedMediaConversion,
  transcodeAndVerifyMp4,
  utf8Compare,
  verifyKeyedDerivedMediaManifest,
} from "./media-transcode.mjs";

export const MAJIRO_MEDIA_DIR = ".retrom/media/majiro/";
export const MAJIRO_MEDIA_MANIFEST = `${MAJIRO_MEDIA_DIR}manifest.json`;
export const MAJIRO_MEDIA_KIND = "MAJIRO_DERIVED_MEDIA";

const VIDEO_EXT_RE = /\.(wmv|asf|mpg|mpeg|m2v|ts|avi|ogv|flv|mkv|mp4|m4v|mov|webm)$/iu;
const MAX_VIDEO_CLIPS = 512;

function isScannableMajiroRelPath(rel) {
  if (!safePath(rel)) {return false;}
  const segments = rel.toLowerCase().split("/");
  if (!segments.includes(".retrom")) {return true;}
  // Allow patch overlay videos under `.retrom/patches/<id>/...`, while excluding
  // derived media, launch manifests, and nested `.retrom/` segments.
  return segments[0] === ".retrom" &&
    segments[1] === "patches" &&
    segments.length >= 4 &&
    !segments.slice(2).includes(".retrom");
}

function isValidMajiroMediaKey(key) {
  return Boolean(key) && key === key.toLowerCase() && isScannableMajiroRelPath(key);
}

async function scanMajiroVideoClips(context, projectRoot) {
  const clips = [];
  const seenKeys = new Set();
  const candidates = context.files
    .filter(file => file.logicalKey.startsWith(projectRoot))
    .sort((a, b) => utf8Compare(a.logicalKey, b.logicalKey));

  for (const file of candidates) {
    context.signal?.throwIfAborted();
    if (file.sizeBytes < 12) {continue;}
    const rel = file.logicalKey.slice(projectRoot.length);
    if (!isScannableMajiroRelPath(rel) || !VIDEO_EXT_RE.test(rel)) {continue;}
    const locator = requireLocator(context, file);
    const head = await readLocatorRange(locator, 0, Math.min(HEADER_PROBE_BYTES, file.sizeBytes));
    if (!hasLegacyVideoHeader(head) && !hasMatroskaVideoHeader(head)) {continue;}
    const key = rel.toLowerCase();
    if (seenKeys.has(key)) {throw new Error("RUNTIME_NORMALIZATION_CONFLICT");}
    seenKeys.add(key);
    clips.push({kind: "loose", key, size: file.sizeBytes, file, locator, claimKeys: [file.logicalKey]});
    if (clips.length > MAX_VIDEO_CLIPS) {throw new Error("RUNTIME_NORMALIZATION_OUTPUT_INVALID");}
  }
  return clips.sort((a, b) => utf8Compare(a.key, b.key));
}

async function probe(context) {
  let projectRoot;
  try {
    projectRoot = majiroProjectRoot(context.files);
  } catch {
    return [];
  }
  const mediaPrefix = `${projectRoot}${MAJIRO_MEDIA_DIR}`;
  const manifestKey = `${projectRoot}${MAJIRO_MEDIA_MANIFEST}`;
  const existing = context.files.filter(file => file.logicalKey.startsWith(mediaPrefix));
  if (existing.length > 0) {
    await verifyKeyedDerivedMediaManifest(context, {
      projectRoot,
      mediaDir: MAJIRO_MEDIA_DIR,
      manifestKey,
      mediaFiles: existing,
      kind: MAJIRO_MEDIA_KIND,
      maxClips: MAX_VIDEO_CLIPS,
      isValidKey: isValidMajiroMediaKey,
    });
    return [];
  }

  const clips = await scanMajiroVideoClips(context, projectRoot);
  if (!clips.length) {return [];}
  return [buildDerivedMediaPlan({
    clips,
    mediaDir: MAJIRO_MEDIA_DIR,
    projectRoot,
    manifestKey,
    format: "majiro-media-mp4",
  })];
}

async function convertSingleClip(context, clip, index, {ffmpeg, ffprobe, tempRoot, threads, signal, transcodedBySource}) {
  signal.throwIfAborted();
  const prepared = await prepareLooseClipInput(clip, index, tempRoot, signal);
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
      probePrefix: "MAJIRO_MEDIA_PROBE_FAILED",
      transcodePrefix: "MAJIRO_MEDIA_TRANSCODE_FAILED",
      noVideoPrefix: "MAJIRO_MEDIA_NO_VIDEO_STREAM",
      outputInvalidPrefix: "MAJIRO_MEDIA_OUTPUT_INVALID",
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
      output: clip.outputRel,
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
    tempDirName: ".majiro-media-tmp",
    kind: MAJIRO_MEDIA_KIND,
    convertClip: (clip, index, opts) => convertSingleClip(context, clip, index, {...opts, transcodedBySource}),
  });
}

export const majiroMedia = Object.freeze({
  id: "majiro-media",
  phase: "launch",
  version: 1,
  priority: 120,
  platforms: ["majiro"],
  formats: ["majiro-media-mp4"],
  probe,
  convert,
});
