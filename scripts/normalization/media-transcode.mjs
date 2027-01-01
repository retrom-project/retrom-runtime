import {spawn, spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {createReadStream, createWriteStream} from "node:fs";
import {copyFile, mkdir, open, rm, stat} from "node:fs/promises";
import {availableParallelism} from "node:os";
import {dirname, join} from "node:path";
import {clearTimeout, setTimeout} from "node:timers";
import {readContent} from "../runtime-host-content.mjs";
import {requireLocator, safePath} from "../runtime-archive-input.mjs";
import {readLocatorRange} from "./artemis-pfs.mjs";
import {normalizationDestination} from "./output.mjs";

const {AbortController} = globalThis;

export const HEADER_PROBE_BYTES = 512;
export const EXTRACT_CHUNK_BYTES = 4 * 1024 * 1024;
export const MAX_MEDIA_MANIFEST_BYTES = 1024 * 1024;
export const SHA256_RE = /^[a-f0-9]{64}$/u;

const utf8Strict = new TextDecoder("utf-8", {fatal: true});

export const utf8Compare = (a, b) => Buffer.from(a).compare(Buffer.from(b));
export const sha256Hex = bytes => createHash("sha256").update(bytes).digest("hex");
export const isPositiveInt = value => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
export const isNonNegativeInt = value => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export function derivedClipOutputRelPath(mediaDir, index, seed) {
  const digest = createHash("sha256").update(seed).digest("hex").slice(0, 12);
  const seq = String(index + 1).padStart(4, "0");
  return `${mediaDir}clip-${seq}-${digest}.mp4`;
}

export function resolveMediaConcurrency(clipCount) {
  const env = Number.parseInt(process.env.RETROM_MEDIA_CONCURRENCY ?? "", 10);
  const defaultWorkers = Math.max(2, Math.min(4, availableParallelism()));
  const limit = Number.isSafeInteger(env) && env >= 1 ? Math.min(6, env) : defaultWorkers;
  return Math.max(1, Math.min(limit, clipCount));
}

export async function runConcurrentMediaTasks(count, workerFn, signal) {
  const concurrency = resolveMediaConcurrency(count);
  const threads = concurrency > 1 ? 2 : undefined;
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(signal.reason);
  if (signal?.aborted) {controller.abort(signal.reason);}
  else {signal?.addEventListener("abort", onParentAbort, {once: true});}

  const results = new Array(count);
  let nextIndex = 0;
  let firstError = null;

  const runWorker = async () => {
    while (true) {
      if (firstError || controller.signal.aborted) {return;}
      const index = nextIndex++;
      if (index >= count) {return;}
      try {
        results[index] = await workerFn(index, {threads, signal: controller.signal});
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
    signal?.throwIfAborted();
    return results;
  } finally {
    signal?.removeEventListener("abort", onParentAbort);
  }
}

export async function extractLocatorRangeToFile(locator, offset, size, destPath, signal, options = {}) {
  const {hash = false} = options;
  await mkdir(dirname(destPath), {recursive: true});
  const writer = createWriteStream(destPath, {flags: "wx", mode: 0o600});
  const hasher = hash ? createHash("sha256") : null;
  try {
    let pos = 0;
    while (pos < size) {
      signal?.throwIfAborted();
      const take = Math.min(EXTRACT_CHUNK_BYTES, size - pos);
      const chunk = await readLocatorRange(locator, offset + pos, take);
      if (!chunk.length) {break;}
      hasher?.update(chunk);
      if (!writer.write(chunk)) {
        await new Promise((resolve, reject) => {
          writer.once("drain", resolve);
          writer.once("error", reject);
        });
      }
      pos += chunk.length;
    }
    await new Promise((resolve, reject) => writer.end(err => err ? reject(err) : resolve()));
    return {sizeBytes: pos, sha256: hasher ? hasher.digest("hex") : null};
  } catch (err) {
    writer.destroy();
    await rm(destPath, {force: true});
    throw err;
  }
}

export async function readDerivedMediaManifest(context, manifestFile, expectedKind, maxRecords) {
  const failConflict = () => {throw new Error("RUNTIME_NORMALIZATION_CONFLICT");};
  if (!manifestFile || manifestFile.sizeBytes <= 0 || manifestFile.sizeBytes > MAX_MEDIA_MANIFEST_BYTES) {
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
      parsed.kind !== expectedKind ||
      parsed.schemaVersion !== 1 ||
      typeof parsed.sourceIdentity !== "string" || !SHA256_RE.test(parsed.sourceIdentity) ||
      !Array.isArray(parsed.records) || parsed.records.length === 0 || parsed.records.length > maxRecords) {
    failConflict();
  }
  return parsed;
}

export function hasLegacyVideoHeader(header) {
  if (header.length < 12) {return false;}
  // ASF / WMV: 30 26 B2 75 8E 66 CF 11
  if (header[0] === 0x30 && header[1] === 0x26 && header[2] === 0xb2 && header[3] === 0x75 &&
      header[4] === 0x8e && header[5] === 0x66 && header[6] === 0xcf && header[7] === 0x11) {return true;}
  // Ogg container with Theora video header (avoids matching Ogg Vorbis/Opus audio; 512-byte probe covers Ogg Skeleton & audio-first BOS pages)
  if (header[0] === 0x4f && header[1] === 0x67 && header[2] === 0x67 && header[3] === 0x53) {
    return header.includes(Buffer.from("theora"));
  }
  // MPEG-1/2 program stream or elementary stream (allowing leading zero padding)
  let mpegAt = 0;
  while (mpegAt + 4 <= header.length && header[mpegAt] === 0x00 && header[mpegAt + 1] === 0x00 && header[mpegAt + 2] === 0x00) {
    mpegAt++;
  }
  if (mpegAt + 4 <= header.length && header[mpegAt] === 0x00 && header[mpegAt + 1] === 0x00 && header[mpegAt + 2] === 0x01 &&
      (header[mpegAt + 3] === 0xba || header[mpegAt + 3] === 0xb3 || header[mpegAt + 3] === 0xbb || header[mpegAt + 3] === 0x00)) {return true;}
  // MPEG-TS (188-byte packet sync)
  if (header.length >= 189 && header[0] === 0x47 && header[188] === 0x47) {return true;}
  // RIFF AVI
  if (header[0] === 0x52 && header[1] === 0x49 && header[2] === 0x46 && header[3] === 0x46 &&
      header[8] === 0x41 && header[9] === 0x56 && header[10] === 0x49 && header[11] === 0x20) {return true;}
  // Flash Video (FLV)
  if (header[0] === 0x46 && header[1] === 0x4c && header[2] === 0x56 && header[3] === 0x01) {return true;}
  return false;
}

function readEbmlVint(buf, pos, keepMarker) {
  if (pos >= buf.length) {return null;}
  const first = buf[pos];
  if (first === 0) {return null;}
  let len = 1;
  let mask = 0x80;
  while ((first & mask) === 0 && len < 8) {mask >>= 1; len++;}
  if ((first & mask) === 0 || pos + len > buf.length) {return null;}
  let value = keepMarker ? first : (first & (mask - 1));
  for (let i = 1; i < len; i++) {value = value * 256 + buf[pos + i];}
  return {value, next: pos + len};
}

/** Detect EBML Matroska (.mkv) container whose DocType is "matroska" (excluding browser-native "webm"). */
export function hasMatroskaVideoHeader(header) {
  if (header.length < 20 ||
      header[0] !== 0x1a || header[1] !== 0x45 || header[2] !== 0xdf || header[3] !== 0xa3) {
    return false;
  }
  const ebmlSize = readEbmlVint(header, 4, false);
  if (!ebmlSize || ebmlSize.value <= 0) {return false;}
  const limit = Math.min(header.length, ebmlSize.next + ebmlSize.value);
  let pos = ebmlSize.next;
  while (pos < limit) {
    const id = readEbmlVint(header, pos, true);
    if (!id) {return false;}
    const size = readEbmlVint(header, id.next, false);
    if (!size || size.next + size.value > limit) {return false;}
    if (id.value === 0x4282) {
      const docType = Buffer.from(header.subarray(size.next, size.next + size.value))
        .toString("ascii")
        .replace(/\0+$/u, "")
        .toLowerCase();
      return docType === "matroska";
    }
    pos = size.next + size.value;
  }
  return false;
}

export async function prepareLooseClipInput(clip, index, tempRoot, signal) {
  if (clip.locator.offset === 0) {
    const info = await stat(clip.locator.path);
    if (info.size === clip.locator.sizeBytes) {
      const {sizeBytes, sha256} = await hashAndSizeFile(clip.locator.path, signal);
      if (sizeBytes !== clip.file.sizeBytes || sha256 !== clip.file.sha256) {
        throw new Error("RUNTIME_CONTENT_CHANGED");
      }
      return {inputPath: clip.locator.path, tempInput: null, sourceSize: sizeBytes, sourceSha256: sha256};
    }
  }
  const tempInput = join(tempRoot, `src-${index}.bin`);
  const {sizeBytes, sha256} = await extractLocatorRangeToFile(clip.locator, 0, clip.size, tempInput, signal, {hash: true});
  if (sizeBytes !== clip.file.sizeBytes || sha256 !== clip.file.sha256) {
    await rm(tempInput, {force: true});
    throw new Error("RUNTIME_CONTENT_CHANGED");
  }
  return {inputPath: tempInput, tempInput, sourceSize: sizeBytes, sourceSha256: sha256};
}

export async function deduplicateClipTranscode(cache, sourceKey, outPath, signal, execute) {
  const existing = cache.get(sourceKey);
  if (existing) {
    const primary = await existing;
    signal?.throwIfAborted();
    await mkdir(dirname(outPath), {recursive: true});
    await copyFile(primary.outPath, outPath);
    await fsyncFile(outPath);
    return primary;
  }
  const pending = (async () => ({...(await execute()), outPath}))();
  pending.catch(() => {});
  cache.set(sourceKey, pending);
  return pending;
}

export function resolveFfmpegBinary() {
  const configured = process.env.RETROM_FFMPEG?.trim();
  const binary = configured || "ffmpeg";
  const check = spawnSync(binary, ["-version"], {stdio: "ignore", timeout: 5000});
  if (check.error || check.status !== 0) {
    throw new Error("RUNTIME_NORMALIZATION_FFMPEG_MISSING");
  }
  return binary;
}

export function resolveFfprobeBinary(ffmpegBinary) {
  const configured = process.env.RETROM_FFPROBE?.trim();
  const candidates = configured
    ? [configured]
    : (ffmpegBinary && (ffmpegBinary.includes("/") || ffmpegBinary.includes("\\"))
      ? [join(dirname(ffmpegBinary), "ffprobe"), "ffprobe"]
      : ["ffprobe"]);
  for (const binary of candidates) {
    const check = spawnSync(binary, ["-version"], {stdio: "ignore", timeout: 5000});
    if (!check.error && check.status === 0) {return binary;}
  }
  throw new Error("RUNTIME_NORMALIZATION_FFMPEG_MISSING");
}

function runSubprocess(binary, args, signal, errorPrefix, captureStdout = false) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {stdio: ["ignore", captureStdout ? "pipe" : "ignore", "pipe"]});
    let stdout = "";
    let stderr = "";
    if (captureStdout && child.stdout) {
      child.stdout.on("data", chunk => {if (stdout.length < 256 * 1024) {stdout += chunk.toString("utf8");}});
    }
    child.stderr.on("data", chunk => {if (stderr.length < 4096) {stderr += chunk.toString("utf8");}});
    let killTimer = null;
    const onAbort = () => {
      try {child.kill("SIGTERM");} catch { /* child already exited */ }
      killTimer = setTimeout(() => {
        try {child.kill("SIGKILL");} catch { /* child already exited */ }
      }, 2000);
      killTimer.unref();
    };
    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
      if (killTimer) {clearTimeout(killTimer); killTimer = null;}
    };
    signal?.addEventListener("abort", onAbort, {once: true});
    child.once("error", err => {
      cleanup();
      reject(err);
    });
    child.once("close", (code, sig) => {
      cleanup();
      if (signal?.aborted) {reject(signal.reason); return;}
      if (code === 0) {resolve(stdout); return;}
      reject(new Error(`${errorPrefix}:${code ?? sig}:${stderr.trim().slice(0, 240)}`));
    });
  });
}

export async function probeMediaFile(ffprobe, filePath, signal, errorPrefix = "MEDIA_PROBE_FAILED") {
  const stdout = await runSubprocess(
    ffprobe,
    [
      "-v", "error",
      "-show_entries", "format=duration:stream=codec_type,width,height,duration",
      "-of", "json",
      filePath,
    ],
    signal,
    errorPrefix,
    true,
  );
  let parsed;
  try {parsed = JSON.parse(stdout);} catch {
    throw new Error(`${errorPrefix}:INVALID_JSON`);
  }
  const streams = Array.isArray(parsed?.streams) ? parsed.streams : [];
  const video = streams.find(s => s && s.codec_type === "video");
  const hasAudio = streams.some(s => s && s.codec_type === "audio");
  const width = Number(video?.width ?? 0);
  const height = Number(video?.height ?? 0);
  const formatDuration = Number.parseFloat(String(parsed?.format?.duration ?? ""));
  const videoDuration = Number.parseFloat(String(video?.duration ?? ""));
  const durationSec = Number.isFinite(formatDuration) && formatDuration >= 0
    ? formatDuration
    : (Number.isFinite(videoDuration) && videoDuration >= 0 ? videoDuration : 0);
  return {
    hasVideo: Boolean(video && Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0),
    width: Number.isSafeInteger(width) ? width : 0,
    height: Number.isSafeInteger(height) ? height : 0,
    durationMs: Math.max(0, Math.round(durationSec * 1000)),
    hasAudio,
  };
}

export async function runFfmpegTranscode(ffmpeg, inputPath, outputPath, signal, options = {}) {
  signal?.throwIfAborted();
  await mkdir(dirname(outputPath), {recursive: true});
  const {errorPrefix = "MEDIA_TRANSCODE_FAILED", hasAudio, threads} = options;
  const audioArgs = hasAudio === false
    ? ["-an"]
    : hasAudio === true
      ? ["-map", "0:a:0", "-c:a", "aac", "-b:a", "192k", "-ac", "2"]
      : ["-map", "0:a:0?", "-c:a", "aac", "-b:a", "192k", "-ac", "2"];
  const args = [
    "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
    "-i", inputPath,
    "-map", "0:v:0",
    ...(Number.isSafeInteger(threads) && threads > 0 ? ["-threads", String(threads)] : []),
    "-c:v", "libx264",
    "-pix_fmt", "yuv420p",
    "-profile:v", "main",
    "-level", "4.1",
    "-crf", "21",
    "-preset", "veryfast",
    "-vf", "scale=max(2\\,trunc(iw/2)*2):max(2\\,trunc(ih/2)*2)",
    ...audioArgs,
    "-movflags", "+faststart",
    outputPath,
  ];
  await runSubprocess(ffmpeg, args, signal, errorPrefix, false);
}

export async function fsyncFile(filePath) {
  const handle = await open(filePath, "r+");
  try {await handle.sync();} finally {await handle.close();}
}

export async function hashAndSizeFile(filePath, signal) {
  const info = await stat(filePath);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) {
    signal?.throwIfAborted();
    hash.update(chunk);
  }
  return {sizeBytes: info.size, sha256: hash.digest("hex")};
}

export async function transcodeAndVerifyMp4({
  ffmpeg,
  ffprobe,
  inputPath,
  outputPath,
  signal,
  probePrefix,
  transcodePrefix,
  noVideoPrefix,
  outputInvalidPrefix,
  label,
  threads,
}) {
  const inputProbe = await probeMediaFile(ffprobe, inputPath, signal, probePrefix);
  if (!inputProbe.hasVideo) {
    throw new Error(`${noVideoPrefix}:${label}`);
  }
  await runFfmpegTranscode(ffmpeg, inputPath, outputPath, signal, {
    errorPrefix: transcodePrefix,
    hasAudio: inputProbe.hasAudio,
    threads,
  });
  await fsyncFile(outputPath);
  const outProbe = await probeMediaFile(ffprobe, outputPath, signal, probePrefix);
  if (!outProbe.hasVideo || outProbe.width <= 0 || outProbe.height <= 0) {
    throw new Error(`${outputInvalidPrefix}:${label}`);
  }
  const {sizeBytes, sha256} = await hashAndSizeFile(outputPath, signal);
  return {
    width: outProbe.width,
    height: outProbe.height,
    durationMs: outProbe.durationMs,
    hasAudio: outProbe.hasAudio,
    sizeBytes,
    sha256,
  };
}

export async function runDerivedMediaConversion(context, plan, {tempDirName, kind, convertClip}) {
  const ffmpeg = resolveFfmpegBinary();
  const ffprobe = resolveFfprobeBinary(ffmpeg);
  const tempRoot = join(dirname(context.outputRoot), tempDirName);
  await mkdir(tempRoot, {recursive: true, mode: 0o700});
  try {
    const results = await runConcurrentMediaTasks(
      plan.clips.length,
      (index, {threads, signal}) => convertClip(plan.clips[index], index, {
        ffmpeg, ffprobe, tempRoot, threads, signal,
      }),
      context.signal,
    );
    const files = results.map(item => item.file);
    const records = results.map(item => item.record);
    const manifestJson = `${JSON.stringify({
      kind,
      schemaVersion: 1,
      sourceIdentity: context.sourceContentHash,
      records,
    }, null, 2)}\n`;
    const manifestBytes = Buffer.from(manifestJson, "utf8");
    if (manifestBytes.length > MAX_MEDIA_MANIFEST_BYTES) {
      throw new Error("RUNTIME_NORMALIZATION_OUTPUT_INVALID");
    }
    const manifestFile = await normalizationDestination(context, plan.manifestKey, [manifestBytes]);
    files.push(manifestFile);
    return {files, summary: {archiveCount: 1, verifiedEntries: records.length}};
  } finally {
    await rm(tempRoot, {recursive: true, force: true});
  }
}

function isDerivedMp4Output(output, mediaDir) {
  if (typeof output !== "string" || !output.startsWith(mediaDir) || !safePath(output)) {return false;}
  const leaf = output.slice(mediaDir.length);
  return Boolean(leaf) && !leaf.includes("/") && leaf.endsWith(".mp4");
}

function hasValidClipMetrics(entry) {
  return isPositiveInt(entry.sourceSize) &&
    typeof entry.sourceSha256 === "string" && SHA256_RE.test(entry.sourceSha256) &&
    entry.mime === "video/mp4" &&
    isPositiveInt(entry.width) && isPositiveInt(entry.height) &&
    isNonNegativeInt(entry.durationMs) && typeof entry.hasAudio === "boolean" &&
    isPositiveInt(entry.sizeBytes) &&
    typeof entry.sha256 === "string" && SHA256_RE.test(entry.sha256);
}

export async function verifyKeyedDerivedMediaManifest(context, {
  projectRoot = "",
  mediaDir,
  manifestKey,
  mediaFiles,
  kind,
  maxClips,
  isValidKey,
}) {
  const manifestFile = mediaFiles.find(file => file.logicalKey === manifestKey);
  const manifest = await readDerivedMediaManifest(context, manifestFile, kind, maxClips);
  const fileIndex = new Map(mediaFiles.map(file => [file.logicalKey, file]));
  const accounted = new Set([manifestKey]);
  const keys = new Set();
  for (const entry of manifest.records) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
        typeof entry.key !== "string" || !isValidKey(entry.key) || keys.has(entry.key) ||
        !isDerivedMp4Output(entry.output, mediaDir) || !hasValidClipMetrics(entry)) {
      throw new Error("RUNTIME_NORMALIZATION_CONFLICT");
    }
    keys.add(entry.key);
    const fullPath = `${projectRoot}${entry.output}`;
    const actual = fileIndex.get(fullPath);
    if (accounted.has(fullPath) || !actual || actual.sizeBytes !== entry.sizeBytes || actual.sha256 !== entry.sha256) {
      throw new Error("RUNTIME_NORMALIZATION_CONFLICT");
    }
    accounted.add(fullPath);
  }
  if (accounted.size !== mediaFiles.length) {
    throw new Error("RUNTIME_NORMALIZATION_CONFLICT");
  }
}

export function buildDerivedMediaPlan({clips, mediaDir, projectRoot = "", manifestKey, format}) {
  const claimSet = new Set();
  const planned = [];
  const outputs = [];
  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i];
    for (const claim of clip.claimKeys) {claimSet.add(claim);}
    const outputRel = derivedClipOutputRelPath(mediaDir, i, clip.key);
    const outputKey = `${projectRoot}${outputRel}`;
    planned.push({...clip, outputRel, outputKey});
    outputs.push(outputKey);
  }
  outputs.push(manifestKey);
  if (!outputs.every(safePath)) {throw new Error("RUNTIME_NORMALIZATION_CONFLICT");}
  return {
    format,
    claims: [...claimSet].sort(utf8Compare),
    outputs,
    preserveClaims: true,
    projectRoot,
    manifestKey,
    clips: planned,
  };
}
