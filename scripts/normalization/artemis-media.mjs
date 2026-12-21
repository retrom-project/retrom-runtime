import {createHash} from "node:crypto";
import {createWriteStream} from "node:fs";
import {mkdir, rm, stat} from "node:fs/promises";
import {dirname, join} from "node:path";
import {normalizationDestination} from "./output.mjs";
import {readLocatorRange, readPfsSegments, scanArtemisVfs} from "./artemis-pfs.mjs";
import {
  HEADER_PROBE_BYTES,
  fsyncFile,
  hasLegacyVideoHeader,
  hashAndSizeFile,
  resolveFfmpegBinary,
  runFfmpegTranscode,
} from "./media-transcode.mjs";

export const ARTEMIS_MEDIA_DIR = "_retrom/artemis-media/";
export const ARTEMIS_MEDIA_PROVENANCE = `${ARTEMIS_MEDIA_DIR}provenance.json`;

const VIDEO_EXT_RE = /\.(wmv|mpg|mpeg|ogv|avi)$/iu;
const DAT_EXT_RE = /\.dat$/iu;
const EXTRACT_CHUNK_BYTES = 4 * 1024 * 1024;
const MAX_VIDEO_CLIPS = 4096;

async function readEntryHead(entry) {
  if (entry.size < 12) {return Buffer.alloc(0);}
  const take = Math.min(HEADER_PROBE_BYTES, entry.size);
  if (entry.kind === "loose") {return readLocatorRange(entry.locator, 0, take);}
  return readPfsSegments(entry.segments, entry.offset, take, entry.xorKey, 0);
}

async function extractEntryToFile(entry, destPath, signal) {
  await mkdir(dirname(destPath), {recursive: true});
  const writer = createWriteStream(destPath, {flags: "wx", mode: 0o600});
  try {
    let pos = 0;
    while (pos < entry.size) {
      signal?.throwIfAborted();
      const take = Math.min(EXTRACT_CHUNK_BYTES, entry.size - pos);
      const chunk = entry.kind === "loose"
        ? await readLocatorRange(entry.locator, pos, take)
        : await readPfsSegments(entry.segments, entry.offset + pos, take, entry.xorKey, pos);
      if (!chunk.length) {break;}
      if (!writer.write(chunk)) {
        await new Promise((resolve, reject) => {
          writer.once("drain", resolve);
          writer.once("error", reject);
        });
      }
      pos += chunk.length;
    }
    await new Promise((resolve, reject) => {
      writer.end(err => err ? reject(err) : resolve());
    });
  } catch (error) {
    writer.destroy();
    await rm(destPath, {force: true});
    throw error;
  }
}

function clipOutputPath(index, normalizedKey) {
  const digest = createHash("sha256").update(normalizedKey).digest("hex").slice(0, 12);
  const seq = String(index + 1).padStart(4, "0");
  return `${ARTEMIS_MEDIA_DIR}clip-${seq}-${digest}.mp4`;
}

async function probe(context) {
  if (context.files.some(file => file.logicalKey.startsWith(ARTEMIS_MEDIA_DIR))) {return [];}
  const entries = await scanArtemisVfs(context);
  const clips = [];
  for (const entry of entries.values()) {
    context.signal?.throwIfAborted();
    if (entry.size < 12) {continue;}
    const isExt = VIDEO_EXT_RE.test(entry.key);
    const isDat = DAT_EXT_RE.test(entry.key);
    if (!isExt && !isDat) {continue;}
    const head = await readEntryHead(entry);
    if (!hasLegacyVideoHeader(head)) {continue;}
    clips.push(entry);
    if (clips.length > MAX_VIDEO_CLIPS) {throw new Error("RUNTIME_NORMALIZATION_OUTPUT_INVALID");}
  }
  if (!clips.length) {return [];}
  clips.sort((a, b) => Buffer.from(a.key).compare(Buffer.from(b.key)));
  const claims = [...new Set(clips.flatMap(clip => clip.sourceKeys))].sort((a, b) => Buffer.from(a).compare(Buffer.from(b)));
  const outputs = clips.map((clip, i) => clipOutputPath(i, clip.key));
  outputs.push(ARTEMIS_MEDIA_PROVENANCE);
  return [{
    format: "artemis-media-mp4",
    claims,
    outputs,
    preserveClaims: true,
    clips: clips.map((clip, i) => ({...clip, outputKey: outputs[i]})),
  }];
}

async function convert(context, plan) {
  const ffmpeg = resolveFfmpegBinary();
  const tempRoot = join(dirname(context.outputRoot), ".artemis-media-tmp");
  await mkdir(tempRoot, {recursive: true, mode: 0o700});
  const files = [], records = [];
  try {
    for (let i = 0; i < plan.clips.length; i++) {
      context.signal?.throwIfAborted();
      const clip = plan.clips[i];
      let inputPath = null, tempInput = null;
      if (clip.kind === "loose" && clip.locator.offset === 0) {
        const fsInfo = await stat(clip.locator.path);
        if (fsInfo.size === clip.locator.sizeBytes) {inputPath = clip.locator.path;}
      }
      if (!inputPath) {
        tempInput = join(tempRoot, `src-${i}.bin`);
        await extractEntryToFile(clip, tempInput, context.signal);
        inputPath = tempInput;
      }
      const outPath = join(context.outputRoot, clip.outputKey);
      try {
        await runFfmpegTranscode(ffmpeg, inputPath, outPath, context.signal, {
          errorPrefix: "ARTEMIS_MEDIA_TRANSCODE_FAILED",
        });
      } finally {
        if (tempInput) {await rm(tempInput, {force: true});}
      }
      await fsyncFile(outPath);
      const {sizeBytes, sha256} = await hashAndSizeFile(outPath, context.signal);
      files.push({logicalKey: clip.outputKey, name: clip.outputKey, path: outPath, sizeBytes, sha256});
      records.push({
        key: clip.key,
        sourceSize: clip.size,
        output: clip.outputKey,
        mime: "video/mp4",
        outputSize: sizeBytes,
        outputSha256: sha256,
      });
    }
    const provenanceJson = `${JSON.stringify({
      schemaVersion: 1,
      sourceIdentity: context.sourceContentHash,
      records,
    }, null, 2)}\n`;
    const provFile = await normalizationDestination(context, ARTEMIS_MEDIA_PROVENANCE, [Buffer.from(provenanceJson, "utf8")]);
    files.push(provFile);
    return {files, summary: {archiveCount: 1, verifiedEntries: records.length}};
  } finally {
    await rm(tempRoot, {recursive: true, force: true});
  }
}

export const artemisMedia = Object.freeze({
  id: "artemis-media",
  phase: "resource",
  version: 1,
  priority: 100,
  platforms: ["artemis"],
  formats: ["artemis-media-mp4"],
  probe,
  convert,
});
