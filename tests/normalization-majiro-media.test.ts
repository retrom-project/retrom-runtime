import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {describe, expect, it} from "vitest";
import {
  MAJIRO_MEDIA_DIR,
  MAJIRO_MEDIA_KIND,
  MAJIRO_MEDIA_MANIFEST,
  majiroMedia,
} from "../scripts/normalization/majiro-media.mjs";
import {runNormalization} from "../scripts/normalization/pipeline.mjs";
import {normalizers} from "../scripts/normalization/registry.mjs";
import {configureRuntime, prepareRuntime, projectLaunchOptions} from "../src/runtime/index.js";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function makeMajiroArcHeader(): Buffer {
  const buf = Buffer.alloc(64);
  buf.write("MajiroArcV3.000\0", 0, "ascii");
  return buf;
}

function generateSampleVideo(outPath: string, args: readonly string[]): void {
  execFileSync("ffmpeg", [
    "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "testsrc=duration=0.4:size=64x48:rate=25",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=0.4:sample_rate=44100",
    "-shortest",
    ...args,
    outPath,
  ], {stdio: "pipe"});
}

function probeVideoCodec(filePath: string): {video: string; audio: string; width: number; height: number} {
  const raw = execFileSync("ffprobe", [
    "-v", "error",
    "-show_entries", "stream=codec_type,codec_name,width,height",
    "-of", "json",
    filePath,
  ], {encoding: "utf8"});
  const parsed = JSON.parse(raw) as {streams?: Array<{codec_type?: string; codec_name?: string; width?: number; height?: number}>};
  const v = parsed.streams?.find(s => s.codec_type === "video");
  const a = parsed.streams?.find(s => s.codec_type === "audio");
  return {
    video: v?.codec_name ?? "",
    audio: a?.codec_name ?? "",
    width: v?.width ?? 0,
    height: v?.height ?? 0,
  };
}

describe("majiro-media normalization plugin", () => {
  it("is registered for majiro platform in launch phase", () => {
    expect(normalizers.some(plugin => plugin.id === "majiro-media" && plugin.platforms.includes("majiro"))).toBe(true);
    expect(majiroMedia.phase).toBe("launch");
  });

  it("skips Majiro games with zero legacy videos without emitting derived files", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-majiro-media-empty-"));
    try {
      const arcBytes = makeMajiroArcHeader();
      const arcPath = join(work, "scenario.arc");
      await writeFile(arcPath, arcBytes);
      const mp4Path = join(work, "op.mp4");
      generateSampleVideo(mp4Path, ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart"]);
      const mp4Bytes = await readFile(mp4Path);

      const files = [
        {logicalKey: "scenario.arc", name: "scenario.arc", sizeBytes: arcBytes.length, sha256: sha256(arcBytes)},
        {logicalKey: "movie/op.mp4", name: "movie/op.mp4", sizeBytes: mp4Bytes.length, sha256: sha256(mp4Bytes)},
      ];
      const locators = {
        "scenario.arc": {path: arcPath, offset: 0, sizeBytes: arcBytes.length},
        "movie/op.mp4": {path: mp4Path, offset: 0, sizeBytes: mp4Bytes.length},
      };
      const res = await runNormalization({platformId: "majiro", files, locators, outputRoot: join(work, "out")}, normalizers);
      expect(res.normalization).toBeUndefined();
      expect(res.files.some(f => f.logicalKey.includes(".retrom/"))).toBe(false);
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });

  it("transcodes legacy mpg/wmv/avi (including nested root and patch overlay), deduplicates identical clips, stays idempotent, and fails closed on tampering", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-majiro-media-"));
    try {
      const arcBytes = makeMajiroArcHeader();
      const arcPath = join(work, "scenario.arc");
      await writeFile(arcPath, arcBytes);

      const mpgPath = join(work, "op.mpg");
      const wmvPath = join(work, "ed.wmv");
      const aviPath = join(work, "mad.avi");
      const nativeMp4Path = join(work, "already.mp4");
      generateSampleVideo(mpgPath, ["-c:v", "mpeg1video", "-c:a", "mp2", "-f", "mpeg"]);
      generateSampleVideo(wmvPath, ["-c:v", "wmv2", "-c:a", "wmav2", "-f", "asf"]);
      generateSampleVideo(aviPath, ["-c:v", "mpeg4", "-c:a", "mp2", "-f", "avi"]);
      generateSampleVideo(nativeMp4Path, ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart"]);

      const [mpgBytes, wmvBytes, aviBytes, mp4Bytes] = await Promise.all([
        readFile(mpgPath),
        readFile(wmvPath),
        readFile(aviPath),
        readFile(nativeMp4Path),
      ]);

      const patchMovieKey = "MyGame/.retrom/patches/chs/movie/ED.wmv";
      const launchManifestText = JSON.stringify({
        kind: "MAJIRO_RESOURCE_PATCH",
        version: 1,
        label: "中文补丁",
        overlayRoot: "MyGame/.retrom/patches/chs",
        textEncoding: "gbk",
        resources: [{logicalKey: patchMovieKey, sizeBytes: wmvBytes.length, sha256: sha256(wmvBytes)}],
      });
      const launchManifestBytes = Buffer.from(launchManifestText, "utf8");
      const launchManifestPath = join(work, "chs.json");
      await writeFile(launchManifestPath, launchManifestBytes);
      const launchManifestKey = "MyGame/.retrom/launches/chs.json";

      const files = [
        {logicalKey: "MyGame/scenario.arc", name: "MyGame/scenario.arc", sizeBytes: arcBytes.length, sha256: sha256(arcBytes)},
        {logicalKey: "MyGame/movie/OP.mpg", name: "MyGame/movie/OP.mpg", sizeBytes: mpgBytes.length, sha256: sha256(mpgBytes)},
        {logicalKey: "MyGame/movie/ED.wmv", name: "MyGame/movie/ED.wmv", sizeBytes: wmvBytes.length, sha256: sha256(wmvBytes)},
        // Duplicate payload under a patch overlay exercises source deduplication + patch path support.
        {logicalKey: patchMovieKey, name: patchMovieKey, sizeBytes: wmvBytes.length, sha256: sha256(wmvBytes)},
        {logicalKey: launchManifestKey, name: launchManifestKey, sizeBytes: launchManifestBytes.length, sha256: sha256(launchManifestBytes)},
        {logicalKey: "MyGame/promo.avi", name: "MyGame/promo.avi", sizeBytes: aviBytes.length, sha256: sha256(aviBytes)},
        {logicalKey: "MyGame/movie/already.mp4", name: "MyGame/movie/already.mp4", sizeBytes: mp4Bytes.length, sha256: sha256(mp4Bytes)},
      ];
      const locators = {
        "MyGame/scenario.arc": {path: arcPath, offset: 0, sizeBytes: arcBytes.length},
        "MyGame/movie/OP.mpg": {path: mpgPath, offset: 0, sizeBytes: mpgBytes.length},
        "MyGame/movie/ED.wmv": {path: wmvPath, offset: 0, sizeBytes: wmvBytes.length},
        [patchMovieKey]: {path: wmvPath, offset: 0, sizeBytes: wmvBytes.length},
        [launchManifestKey]: {path: launchManifestPath, offset: 0, sizeBytes: launchManifestBytes.length},
        "MyGame/promo.avi": {path: aviPath, offset: 0, sizeBytes: aviBytes.length},
        "MyGame/movie/already.mp4": {path: nativeMp4Path, offset: 0, sizeBytes: mp4Bytes.length},
      };

      const outRoot = join(work, "out");
      await mkdir(outRoot, {recursive: true});
      const res = await runNormalization({platformId: "majiro", files, locators, outputRoot: outRoot}, normalizers);
      expect(res.normalization?.plugins.map(p => p.id)).toEqual(["majiro-media"]);

      // All original files remain intact (`preserveClaims: true`).
      for (const orig of files) {
        expect(res.files.some(f => f.logicalKey === orig.logicalKey && f.sha256 === orig.sha256)).toBe(true);
      }

      const manifestKey = `MyGame/${MAJIRO_MEDIA_MANIFEST}`;
      const manifestEntry = res.files.find(f => f.logicalKey === manifestKey);
      expect(manifestEntry?.path).toBeDefined();
      const manifest = JSON.parse(await readFile(manifestEntry!.path!, "utf8")) as {
        kind: string;
        schemaVersion: number;
        records: Array<{
          key: string;
          sourceSize: number;
          sourceSha256: string;
          output: string;
          mime: string;
          width: number;
          height: number;
          durationMs: number;
          hasAudio: boolean;
          sizeBytes: number;
          sha256: string;
        }>;
      };
      expect(manifest.kind).toBe(MAJIRO_MEDIA_KIND);
      expect(manifest.schemaVersion).toBe(1);
      expect(manifest.records.map(r => r.key)).toEqual([
        ".retrom/patches/chs/movie/ed.wmv",
        "movie/ed.wmv",
        "movie/op.mpg",
        "promo.avi",
      ]);

      // Deduplicated clips share identical transcoded SHA-256.
      const baseEd = manifest.records.find(r => r.key === "movie/ed.wmv")!;
      const patchEd = manifest.records.find(r => r.key === ".retrom/patches/chs/movie/ed.wmv")!;
      expect(patchEd.sha256).toBe(baseEd.sha256);

      for (const rec of manifest.records) {
        expect(rec.output.startsWith(MAJIRO_MEDIA_DIR)).toBe(true);
        const clipEntry = res.files.find(f => f.logicalKey === `MyGame/${rec.output}`);
        expect(clipEntry?.path).toBeDefined();
        const probed = probeVideoCodec(clipEntry!.path!);
        expect(probed).toEqual({video: "h264", audio: "aac", width: 64, height: 48});
        expect(rec.width).toBe(64);
        expect(rec.height).toBe(48);
        expect(rec.hasAudio).toBe(true);
      }

      // Runtime configure + prepare seamlessly includes .retrom/media/majiro/* for both original and patched schemes.
      const runtimeFiles = res.files.map(({logicalKey, name, sizeBytes, sha256: digest}) => ({
        logicalKey,
        name,
        sizeBytes,
        sha256: digest,
      }));
      const evidence = {[launchManifestKey]: {text: launchManifestText}};
      const directory = {platformId: "majiro", defaultCoreId: "majiro", allowedCoreIds: ["majiro"]};
      const origConfig = configureRuntime({...directory, coreIds: ["majiro"], files: runtimeFiles, evidence, selection: {launch: "original"}});
      expect(projectLaunchOptions({files: runtimeFiles, evidence, configuration: origConfig}).selectedId).toBe("original");
      const origPrepared = prepareRuntime({
        directory,
        config: origConfig,
        files: runtimeFiles,
        fingerprints: {"retrom-runtime/majiro": "b".repeat(64)},
      });
      expect(origPrepared.resources[0]?.files).toContain(manifestKey);
      expect(origPrepared.resources[0]?.files).not.toContain(patchMovieKey);

      const patchedConfig = configureRuntime({...directory, coreIds: ["majiro"], files: runtimeFiles, evidence});
      const patchedPrepared = prepareRuntime({
        directory,
        config: patchedConfig,
        files: runtimeFiles,
        fingerprints: {"retrom-runtime/majiro": "b".repeat(64)},
      });
      expect(patchedPrepared.resources[0]?.files).toContain(manifestKey);
      expect(patchedPrepared.resources[0]?.files).toContain(patchMovieKey);

      // Idempotency: re-running normalization on already-normalized tree is a verified no-op.
      const nextLocators: Record<string, {path: string; offset: number; sizeBytes: number}> = {...locators};
      for (const f of res.files) {
        if (f.path) {nextLocators[f.logicalKey] = {path: f.path, offset: 0, sizeBytes: f.sizeBytes};}
      }
      const rerun = await runNormalization(
        {platformId: "majiro", files: runtimeFiles, locators: nextLocators, outputRoot: join(work, "out2")},
        normalizers,
      );
      expect(rerun.normalization).toBeUndefined();

      // Fail closed on orphan file under .retrom/media/majiro/.
      const orphanPath = join(work, "orphan.mp4");
      await writeFile(orphanPath, Buffer.from("orphan"));
      const orphanKey = `MyGame/${MAJIRO_MEDIA_DIR}orphan.mp4`;
      await expect(
        runNormalization(
          {
            platformId: "majiro",
            files: [...runtimeFiles, {logicalKey: orphanKey, name: orphanKey, sizeBytes: 6, sha256: sha256(Buffer.from("orphan"))}],
            locators: {...nextLocators, [orphanKey]: {path: orphanPath, offset: 0, sizeBytes: 6}},
            outputRoot: join(work, "out3"),
          },
          normalizers,
        ),
      ).rejects.toThrow("RUNTIME_NORMALIZATION_CONFLICT");
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });
});
