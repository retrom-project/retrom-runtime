import {copyFile, mkdir, rm, stat} from "node:fs/promises";
import {dirname, join} from "node:path";
import {catSystem2ProjectRoot} from "../../dist/runtime/index.js";
import {safePath} from "../runtime-archive-input.mjs";
import {extractKifEntryToFile, scanCatSystem2Media} from "./catsystem2-kif.mjs";
import {
  SHA256_RE,
  derivedClipOutputRelPath,
  extractLocatorRangeToFile,
  fsyncFile,
  hashAndSizeFile,
  isNonNegativeInt,
  isPositiveInt,
  readDerivedMediaManifest,
  runDerivedMediaConversion,
  transcodeAndVerifyMp4,
  utf8Compare,
} from "./media-transcode.mjs";

export const CATSYSTEM2_MEDIA_DIR = ".retrom/media/catsystem2/";
export const CATSYSTEM2_MEDIA_MANIFEST = `${CATSYSTEM2_MEDIA_DIR}manifest.json`;
export const CATSYSTEM2_MEDIA_KIND = "CATSYSTEM2_DERIVED_MEDIA";

const MAX_VIDEO_CLIPS = 512;

async function verifyExistingDerivedMedia(context, projectRoot, mediaDir, manifestKey, mediaFiles) {
  const failConflict = () => {throw new Error("RUNTIME_NORMALIZATION_CONFLICT");};
  const manifestFile = mediaFiles.find(file => file.logicalKey === manifestKey);
  const parsed = await readDerivedMediaManifest(context, manifestFile, CATSYSTEM2_MEDIA_KIND, MAX_VIDEO_CLIPS);
  const byKey = new Map(mediaFiles.map(file => [file.logicalKey, file]));
  const seenOutputs = new Set([manifestKey]);
  const sourceByOutput = new Map();
  const aliasBindings = new Map();

  for (const record of parsed.records) {
    if (!record || typeof record !== "object" || Array.isArray(record) ||
        !Array.isArray(record.sources) || record.sources.length === 0 ||
        !record.sources.every(s => typeof s === "string" && safePath(s) && s === s.toLowerCase()) ||
        !isPositiveInt(record.sourceSize) ||
        typeof record.sourceSha256 !== "string" || !SHA256_RE.test(record.sourceSha256) ||
        typeof record.output !== "string" || !record.output.startsWith(CATSYSTEM2_MEDIA_DIR) || !safePath(record.output) ||
        record.output.slice(CATSYSTEM2_MEDIA_DIR.length).includes("/") ||
        (record.mime !== "video/mp4" && record.mime !== "video/webm") ||
        !record.output.endsWith(record.mime === "video/mp4" ? ".mp4" : ".webm") ||
        !isPositiveInt(record.width) || !isPositiveInt(record.height) ||
        !isNonNegativeInt(record.durationMs) || typeof record.hasAudio !== "boolean" ||
        !isPositiveInt(record.sizeBytes) ||
        typeof record.sha256 !== "string" || !SHA256_RE.test(record.sha256)) {
      failConflict();
    }
    const fullOutput = `${projectRoot}${record.output}`;
    if (!fullOutput.startsWith(mediaDir)) {failConflict();}
    const existing = byKey.get(fullOutput);
    if (!existing || existing.sizeBytes !== record.sizeBytes || existing.sha256 !== record.sha256) {
      failConflict();
    }
    const sourceKey = `${record.sourceSize}:${record.sourceSha256}`;
    const prevSource = sourceByOutput.get(fullOutput);
    if (prevSource !== undefined && prevSource !== sourceKey) {failConflict();}
    sourceByOutput.set(fullOutput, sourceKey);
    seenOutputs.add(fullOutput);
    for (const alias of record.sources) {
      const bindKey = `${alias}\0${sourceKey}`;
      const prev = aliasBindings.get(bindKey);
      if (prev && (prev.mime !== record.mime || prev.sha256 !== record.sha256)) {failConflict();}
      aliasBindings.set(bindKey, {mime: record.mime, sha256: record.sha256});
    }
  }
  if (seenOutputs.size !== mediaFiles.length) {
    failConflict();
  }
}

async function probe(context) {
  let projectRoot;
  try {
    projectRoot = catSystem2ProjectRoot(context.files);
  } catch {
    return [];
  }
  const mediaDir = `${projectRoot}${CATSYSTEM2_MEDIA_DIR}`;
  const manifestKey = `${projectRoot}${CATSYSTEM2_MEDIA_MANIFEST}`;
  const existingMedia = context.files.filter(file => file.logicalKey.startsWith(mediaDir));
  if (existingMedia.length > 0) {
    await verifyExistingDerivedMedia(context, projectRoot, mediaDir, manifestKey, existingMedia);
    return [];
  }

  const clips = await scanCatSystem2Media(context, projectRoot);
  if (!clips.length) {return [];}
  if (clips.length > MAX_VIDEO_CLIPS) {throw new Error("RUNTIME_NORMALIZATION_OUTPUT_INVALID");}

  const claims = [...new Set(clips.flatMap(clip => clip.claimKeys))].sort(utf8Compare);
  const plannedClips = clips.map((clip, index) => {
    const outputRel = derivedClipOutputRelPath(CATSYSTEM2_MEDIA_DIR, index, clip.identitySeed);
    const outputKey = `${projectRoot}${outputRel}`;
    return {...clip, outputRel, outputKey};
  });
  const outputs = [...plannedClips.map(clip => clip.outputKey), manifestKey];
  if (!outputs.every(safePath)) {throw new Error("RUNTIME_NORMALIZATION_CONFLICT");}

  return [{
    format: "catsystem2-media-mp4",
    claims,
    outputs,
    preserveClaims: true,
    projectRoot,
    manifestKey,
    clips: plannedClips,
  }];
}

async function prepareClipInput(clip, index, tempRoot, signal) {
  if (clip.kind === "loose" && clip.locator.offset === 0) {
    const fsInfo = await stat(clip.locator.path);
    if (fsInfo.size === clip.locator.sizeBytes) {
      const {sizeBytes, sha256} = await hashAndSizeFile(clip.locator.path, signal);
      if (sizeBytes !== clip.file.sizeBytes || sha256 !== clip.file.sha256) {
        throw new Error("RUNTIME_CONTENT_CHANGED");
      }
      return {inputPath: clip.locator.path, tempInput: null, sourceSize: sizeBytes, sourceSha256: sha256};
    }
  }
  const tempInput = join(tempRoot, `src-${index}.bin`);
  if (clip.kind === "loose") {
    const {sizeBytes, sha256} = await extractLocatorRangeToFile(clip.locator, 0, clip.size, tempInput, signal, {hash: true});
    if (sizeBytes !== clip.file.sizeBytes || sha256 !== clip.file.sha256) {
      await rm(tempInput, {force: true});
      throw new Error("RUNTIME_CONTENT_CHANGED");
    }
    return {inputPath: tempInput, tempInput, sourceSize: sizeBytes, sourceSha256: sha256};
  }
  const {sizeBytes, sha256} = await extractKifEntryToFile(clip.locator, clip.entry, clip.decryptBlock, tempInput, signal);
  if (sizeBytes !== clip.size) {
    await rm(tempInput, {force: true});
    throw new Error("RUNTIME_CONTENT_CHANGED");
  }
  return {inputPath: tempInput, tempInput, sourceSize: sizeBytes, sourceSha256: sha256};
}

async function convertSingleClip(context, clip, index, {ffmpeg, ffprobe, tempRoot, threads, signal, transcodedBySource}) {
  signal.throwIfAborted();
  const prepared = await prepareClipInput(clip, index, tempRoot, signal);
  const outPath = join(context.outputRoot, clip.outputKey);
  const sourceKey = `${prepared.sourceSize}:${prepared.sourceSha256}`;

  let outputInfo;
  try {
    const existingTask = transcodedBySource.get(sourceKey);
    if (existingTask) {
      if (prepared.tempInput) {await rm(prepared.tempInput, {force: true});}
      const primary = await existingTask;
      signal.throwIfAborted();
      await mkdir(dirname(outPath), {recursive: true});
      await copyFile(primary.outPath, outPath);
      await fsyncFile(outPath);
      outputInfo = primary;
    } else {
      let resolveTask;
      let rejectTask;
      const taskPromise = new Promise((resolve, reject) => {
        resolveTask = resolve;
        rejectTask = reject;
      });
      // Prevent unhandled rejection if no duplicate awaits this promise before worker abort.
      taskPromise.catch(() => {});
      transcodedBySource.set(sourceKey, taskPromise);
      try {
        const result = await transcodeAndVerifyMp4({
          ffmpeg,
          ffprobe,
          inputPath: prepared.inputPath,
          outputPath: outPath,
          signal,
          probePrefix: "CATSYSTEM2_MEDIA_PROBE_FAILED",
          transcodePrefix: "CATSYSTEM2_MEDIA_TRANSCODE_FAILED",
          noVideoPrefix: "CATSYSTEM2_MEDIA_NO_VIDEO_STREAM",
          outputInvalidPrefix: "CATSYSTEM2_MEDIA_OUTPUT_INVALID",
          label: clip.sources[0],
          threads,
        });
        outputInfo = {...result, outPath};
        resolveTask(outputInfo);
      } catch (err) {
        rejectTask(err);
        throw err;
      } finally {
        if (prepared.tempInput) {await rm(prepared.tempInput, {force: true});}
      }
    }
  } catch (err) {
    if (prepared.tempInput) {await rm(prepared.tempInput, {force: true});}
    throw err;
  }

  return {
    file: {
      logicalKey: clip.outputKey,
      name: clip.outputKey,
      path: outPath,
      sizeBytes: outputInfo.sizeBytes,
      sha256: outputInfo.sha256,
    },
    record: {
      sources: clip.sources,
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
    tempDirName: ".catsystem2-media-tmp",
    kind: CATSYSTEM2_MEDIA_KIND,
    convertClip: (clip, index, opts) => convertSingleClip(context, clip, index, {...opts, transcodedBySource}),
  });
}

export const catsystem2Media = Object.freeze({
  id: "catsystem2-media",
  phase: "resource",
  version: 1,
  priority: 120,
  platforms: ["catsystem2"],
  formats: ["catsystem2-media-mp4"],
  probe,
  convert,
});
