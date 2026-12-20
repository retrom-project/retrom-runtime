import {spawn, spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {createReadStream} from "node:fs";
import {mkdir, open, stat} from "node:fs/promises";
import {dirname, join} from "node:path";
import {clearTimeout, setTimeout} from "node:timers";

export const HEADER_PROBE_BYTES = 256;

export function hasLegacyVideoHeader(header) {
  if (header.length < 12) {return false;}
  // ASF / WMV: 30 26 B2 75 8E 66 CF 11
  if (header[0] === 0x30 && header[1] === 0x26 && header[2] === 0xb2 && header[3] === 0x75 &&
      header[4] === 0x8e && header[5] === 0x66 && header[6] === 0xcf && header[7] === 0x11) {return true;}
  // Ogg container with Theora video header (avoids matching Ogg Vorbis/Opus audio)
  if (header[0] === 0x4f && header[1] === 0x67 && header[2] === 0x67 && header[3] === 0x53) {
    return header.includes(Buffer.from("theora"));
  }
  // MPEG-1/2 program stream or elementary stream
  if (header[0] === 0x00 && header[1] === 0x00 && header[2] === 0x01 &&
      (header[3] === 0xba || header[3] === 0xb3 || header[3] === 0x00)) {return true;}
  // MPEG-TS (188-byte packet sync)
  if (header.length >= 189 && header[0] === 0x47 && header[188] === 0x47) {return true;}
  // RIFF AVI
  if (header[0] === 0x52 && header[1] === 0x49 && header[2] === 0x46 && header[3] === 0x46 &&
      header[8] === 0x41 && header[9] === 0x56 && header[10] === 0x49 && header[11] === 0x20) {return true;}
  return false;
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
