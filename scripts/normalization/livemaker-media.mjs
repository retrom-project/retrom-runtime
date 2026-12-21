import {createHash} from "node:crypto";
import {createWriteStream} from "node:fs";
import {mkdir, rm, stat} from "node:fs/promises";
import {availableParallelism} from "node:os";
import {dirname, join} from "node:path";
import {livemakerProjectRoot} from "../../dist/runtime/index.js";
import {readContent} from "../runtime-host-content.mjs";
import {requireLocator, safePath} from "../runtime-archive-input.mjs";
import {readLocatorRange} from "./artemis-pfs.mjs";
import {
  VF_COMPRESS,
  extractVfEntryToFile,
  readVfEntryHead,
  scanLivemakerVfs,
} from "./livemaker-vf.mjs";
import {
  HEADER_PROBE_BYTES,
  fsyncFile,
  hasLegacyVideoHeader,
  hashAndSizeFile,
  probeMediaFile,
  resolveFfmpegBinary,
  resolveFfprobeBinary,
  runFfmpegTranscode,
} from "./media-transcode.mjs";
import {normalizationDestination} from "./output.mjs";

const {AbortController} = globalThis;

export const LIVEMAKER_MEDIA_DIR = ".retrom/media/livemaker/";
export const LIVEMAKER_MEDIA_MANIFEST = `${LIVEMAKER_MEDIA_DIR}manifest.json`;
export const LIVEMAKER_MEDIA_KIND = "LIVEMAKER_DERIVED_MEDIA";

const VIDEO_EXT_RE = /\.(wmv|avi|mpg|mpeg)$/iu;
const EXTRACT_CHUNK_BYTES = 4 * 1024 * 1024;
const MAX_VIDEO_CLIPS = 512;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const SHA256_RE = /^[a-f0-9]{64}$/u;
const utf8Strict = new TextDecoder("utf-8", {fatal: true});

const utf8Compare = (a, b) => Buffer.from(a).compare(Buffer.from(b));
const sha256Hex = bytes => createHash("sha256").update(bytes).digest("hex");

function clipOutputRelPath(index, normalizedKey) {
  const digest = createHash("sha256").update(normalizedKey).digest("hex").slice(0, 12);
  const seq = String(index + 1).padStart(4, "0");
  return `${LIVEMAKER_MEDIA_DIR}clip-${seq}-${digest}.mp4`;
}

function resolveConcurrency(clipCount) {
  const env = Number.parseInt(process.env.RETROM_MEDIA_CONCURRENCY ?? "", 10);
  const defaultWorkers = Math.max(2, Math.min(4, availableParallelism()));
  const limit = Number.isSafeInteger(env) && env >= 1 ? Math.min(6, env) : defaultWorkers;
  return Math.max(1, Math.min(limit, clipCount));
}

function isPositiveInt(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isNonNegativeInt(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

async function verifyExistingDerivedMedia(context, projectRoot, mediaDir, manifestKey, mediaFiles) {
  const failConflict = () => {throw new Error("RUNTIME_NORMALIZATION_CONFLICT");};
  const manifestFile = mediaFiles.find(file => file.logicalKey === manifestKey);
  if (!manifestFile || manifestFile.sizeBytes <= 0 || manifestFile.sizeBytes > MAX_MANIFEST_BYTES) {
    failConflict();
  }
  const raw = await readContent(requireLocator(context, manifestFile));
  if (sha256Hex(raw) !== manifestFile.sha256) {
    throw new Error("RUNTIME_CONTENT_CHANGED");
  }
  let parsed;
  try {
    parsed = JSON.parse(utf8Strict.decode(raw));
  } catch {
    failConflict();
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
      parsed.kind !== LIVEMAKER_MEDIA_KIND ||
      parsed.schemaVersion !== 1 ||
      typeof parsed.sourceIdentity !== "string" || !SHA256_RE.test(parsed.sourceIdentity) ||
      !Array.isArray(parsed.records) || parsed.records.length === 0 || parsed.records.length > MAX_VIDEO_CLIPS) {
    failConflict();
  }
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

async function extractLooseToFile(locator, size, destPath, signal) {
  await mkdir(dirname(destPath), {recursive: true});
  const writer = createWriteStream(destPath, {flags: "wx", mode: 0o600});
  try {
    let pos = 0;
    while (pos < size) {
      signal?.throwIfAborted();
      const take = Math.min(EXTRACT_CHUNK_BYTES, size - pos);
      const chunk = await readLocatorRange(locator, pos, take);
      if (!chunk.length) {break;}
      if (!writer.write(chunk)) {
        await new Promise((resolve, reject) => {
          writer.once("drain", resolve);
          writer.once("error", reject);
        });
      }
      pos += chunk.length;
    }
    await new Promise((resolve, reject) => writer.end(err => err ? reject(err) : resolve()));
    return pos;
  } catch (err) {
    writer.destroy();
    await rm(destPath, {force: true});
    throw err;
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
    const outputRel = clipOutputRelPath(i, clip.key);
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
      sourceSize = await extractLooseToFile(clip.locator, clip.size, tempInput, signal);
    } else {
      sourceSize = await extractVfEntryToFile(clip.vf, clip.entry, tempInput, signal);
    }
    inputPath = tempInput;
  }

  const outPath = join(context.outputRoot, clip.outputKey);
  try {
    const inputProbe = await probeMediaFile(ffprobe, inputPath, signal, "LIVEMAKER_MEDIA_PROBE_FAILED");
    if (!inputProbe.hasVideo) {
      throw new Error(`LIVEMAKER_MEDIA_NO_VIDEO_STREAM:${clip.key}`);
    }
    await runFfmpegTranscode(ffmpeg, inputPath, outPath, signal, {
      errorPrefix: "LIVEMAKER_MEDIA_TRANSCODE_FAILED",
      hasAudio: inputProbe.hasAudio,
      threads,
    });
  } finally {
    if (tempInput) {await rm(tempInput, {force: true});}
  }

  await fsyncFile(outPath);
  const outProbe = await probeMediaFile(ffprobe, outPath, signal, "LIVEMAKER_MEDIA_PROBE_FAILED");
  if (!outProbe.hasVideo || outProbe.width <= 0 || outProbe.height <= 0) {
    throw new Error(`LIVEMAKER_MEDIA_OUTPUT_INVALID:${clip.key}`);
  }
  const {sizeBytes, sha256} = await hashAndSizeFile(outPath, signal);
  return {
    file: {logicalKey: clip.outputKey, name: clip.outputKey, path: outPath, sizeBytes, sha256},
    record: {
      key: clip.key,
      output: clip.outputRel,
      mime: "video/mp4",
      width: outProbe.width,
      height: outProbe.height,
      durationMs: outProbe.durationMs,
      hasAudio: outProbe.hasAudio,
      sourceSize,
      sizeBytes,
      sha256,
    },
  };
}

async function convert(context, plan) {
  const ffmpeg = resolveFfmpegBinary();
  const ffprobe = resolveFfprobeBinary(ffmpeg);
  const tempRoot = join(dirname(context.outputRoot), ".livemaker-media-tmp");
  await mkdir(tempRoot, {recursive: true, mode: 0o700});

  const concurrency = resolveConcurrency(plan.clips.length);
  const threads = concurrency > 1 ? 2 : undefined;
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(context.signal.reason);
  if (context.signal?.aborted) {controller.abort(context.signal.reason);}
  else {context.signal?.addEventListener("abort", onParentAbort, {once: true});}

  const results = new Array(plan.clips.length);
  let nextIndex = 0;
  let firstError = null;

  const runWorker = async () => {
    while (true) {
      if (firstError || controller.signal.aborted) {return;}
      const index = nextIndex++;
      if (index >= plan.clips.length) {return;}
      try {
        results[index] = await convertSingleClip(context, plan.clips[index], index, {
          ffmpeg,
          ffprobe,
          tempRoot,
          threads,
          signal: controller.signal,
        });
      } catch (err) {
        if (!firstError) {
          firstError = err;
          controller.abort(err);
        }
        return;
      }
    }
  };

  try {
    await Promise.all(Array.from({length: concurrency}, () => runWorker()));
    if (firstError) {throw firstError;}
    context.signal?.throwIfAborted();

    const files = results.map(item => item.file);
    const records = results.map(item => item.record);
    const manifestJson = `${JSON.stringify({
      kind: LIVEMAKER_MEDIA_KIND,
      schemaVersion: 1,
      sourceIdentity: context.sourceContentHash,
      records,
    }, null, 2)}\n`;
    const manifestBytes = Buffer.from(manifestJson, "utf8");
    if (manifestBytes.length > MAX_MANIFEST_BYTES) {
      throw new Error("RUNTIME_NORMALIZATION_OUTPUT_INVALID");
    }
    const manifestFile = await normalizationDestination(context, plan.manifestKey, [manifestBytes]);
    files.push(manifestFile);
    return {files, summary: {archiveCount: 1, verifiedEntries: records.length}};
  } finally {
    context.signal?.removeEventListener("abort", onParentAbort);
    await rm(tempRoot, {recursive: true, force: true});
  }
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
