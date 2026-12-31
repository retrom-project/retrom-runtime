import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {deflateSync} from "node:zlib";
import {describe, expect, it} from "vitest";
import {hasLegacyVideoHeader, hasMatroskaVideoHeader} from "../scripts/normalization/media-transcode.mjs";
import {runNormalization} from "../scripts/normalization/pipeline.mjs";
import {normalizers} from "../scripts/normalization/registry.mjs";
import {
  RENPY_MEDIA_DIR,
  RENPY_MEDIA_KIND,
  RENPY_MEDIA_MANIFEST,
  renpyMedia,
} from "../scripts/normalization/renpy-media.mjs";
import {encodeRpaPickle} from "../scripts/normalization/renpy-rpa.mjs";
import {configureRuntime, prepareRuntime} from "../src/runtime/index.js";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function generateTestVideo(outPath: string, args: string[]): Buffer {
  execFileSync("ffmpeg", [
    "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=96x64:rate=15:duration=0.4",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=0.4",
    ...args,
    outPath,
  ]);
  return Buffer.alloc(0);
}

function buildRpa3(
  entries: Array<{name: string; data: Buffer; prefixLen?: number}>,
  options?: {magic?: string; key?: bigint; swapped?: boolean},
): Buffer {
  const magic = options?.magic ?? "RPA-3.0 ";
  const key = options?.key ?? 0x111147ddn;
  const swapped = options?.swapped ?? false;
  const padding = Buffer.from("Made with Ren'Py.", "ascii");
  const chunks: Buffer[] = [padding];
  let offset = 34 + padding.length;
  const rows: Array<[string, Array<[bigint, bigint, Buffer]>]> = [];
  for (const entry of entries) {
    const preLen = Math.min(entry.prefixLen ?? 0, entry.data.length);
    const prefix = entry.data.subarray(0, preLen);
    const body = entry.data.subarray(preLen);
    const a = swapped ? BigInt(entry.data.length) : BigInt(offset);
    const b = swapped ? BigInt(offset) : BigInt(entry.data.length);
    rows.push([entry.name, [[a ^ key, b ^ key, prefix]]]);
    chunks.push(body);
    offset += body.length;
  }
  const index = deflateSync(encodeRpaPickle(rows));
  const header = Buffer.from(`${magic}${offset.toString(16).padStart(16, "0")} ${key.toString(16).padStart(8, "0")}\n`, "latin1");
  return Buffer.concat([header, ...chunks, index]);
}

function buildRpa2(entries: Array<{name: string; data: Buffer}>): Buffer {
  const chunks: Buffer[] = [];
  let offset = 25;
  const rows: Array<[string, Array<[bigint, bigint, Buffer]>]> = [];
  for (const entry of entries) {
    rows.push([entry.name, [[BigInt(offset), BigInt(entry.data.length), Buffer.alloc(0)]]]);
    chunks.push(entry.data);
    offset += entry.data.length;
  }
  const index = deflateSync(encodeRpaPickle(rows));
  const header = Buffer.from(`RPA-2.0 ${offset.toString(16).padStart(16, "0")}\n`, "latin1");
  return Buffer.concat([header, ...chunks, index]);
}

describe("renpy-media normalization plugin", () => {
  it("is registered for renpy in resource phase", () => {
    expect(normalizers.some(plugin => plugin.id === "renpy-media" && plugin.platforms.includes("renpy"))).toBe(true);
    expect(renpyMedia.phase).toBe("resource");
  });

  it("detects legacy FLV/AVI/WMV/MPEG headers and distinguishes Matroska from WebM", () => {
    expect(hasLegacyVideoHeader(Buffer.from("RIFF\x12\x34\x56\x78AVI LIST", "latin1"))).toBe(true);
    expect(hasLegacyVideoHeader(Buffer.from("FLV\x01\x05\x00\x00\x00\x09\x00\x00\x00", "latin1"))).toBe(true);
    expect(hasLegacyVideoHeader(Buffer.from("RIFF\x12\x34\x56\x78WAVEfmt ", "latin1"))).toBe(false);

    const mkvHdr = Buffer.from("\x1aE\xdf\xa3\xa3B\x86\x81\x01B\xf7\x81\x01B\xf2\x81\x04B\xf3\x81\x08B\x82\x88matroskaB\x87\x81\x02", "latin1");
    const webmHdr = Buffer.from("\x1aE\xdf\xa3\x9fB\x86\x81\x01B\xf7\x81\x01B\xf2\x81\x04B\xf3\x81\x08B\x82\x84webmB\x87\x81\x04", "latin1");
    expect(hasMatroskaVideoHeader(mkvHdr)).toBe(true);
    expect(hasMatroskaVideoHeader(webmHdr)).toBe(false);
  });

  it("transcodes loose AVI, RPA-3.0 prefixed MKV, RPA-2.0 AVI, and custom-RPA videos while preserving originals and native MP4", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-renpy-media-"));
    try {
      const aviPath = join(work, "sample.avi");
      const mkvPath = join(work, "sample.mkv");
      const mp4Path = join(work, "native.mp4");
      generateTestVideo(aviPath, ["-c:v", "mpeg4", "-c:a", "pcm_s16le", "-f", "avi"]);
      generateTestVideo(mkvPath, ["-c:v", "mpeg4", "-c:a", "aac", "-f", "matroska"]);
      generateTestVideo(mp4Path, ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-f", "mp4"]);

      const [aviBytes, mkvBytes, mp4Bytes] = await Promise.all([readFile(aviPath), readFile(mkvPath), readFile(mp4Path)]);
      const scriptBytes = Buffer.from("RENPY RPC2\x01\x00\x00\x00label start:", "latin1");
      // RPA-3.0 with 16-byte prefix (matching Katawa Shoujo) + shadowed duplicate key
      const rpa3Bytes = buildRpa3([
        {name: "video/intro.mkv", data: mkvBytes, prefixLen: 16},
        {name: "video/mv_011.avi", data: mkvBytes, prefixLen: 16}, // shadowed by loose game/video/mv_011.avi
      ]);
      // Custom-magic swapped RPA (normalized in container phase -> scanned in resource phase)
      const customRpaBytes = buildRpa3([
        {name: "video/dup.avi", data: aviBytes},
      ], {magic: "WJZ-4.9 ", key: 0x42424242n, swapped: true});
      // RPA-2.0 archive
      const rpa2Bytes = buildRpa2([{name: "video/rpa2.avi", data: aviBytes}]);

      const filesDir = join(work, "src");
      await mkdir(join(filesDir, "game/video"), {recursive: true});
      const inputDefs: Array<[string, Buffer]> = [
        ["game/script.rpyc", scriptBytes],
        ["game/video/mv_011.avi", aviBytes],
        ["game/video/native.mp4", mp4Bytes],
        ["game/data.rpa", rpa3Bytes],
        ["game/custom.blend", customRpaBytes],
        ["game/legacy.rpa", rpa2Bytes],
      ];
      const files = [];
      const locators: Record<string, {path: string; offset: number; sizeBytes: number}> = {};
      for (const [logicalKey, buf] of inputDefs) {
        const abs = join(filesDir, logicalKey);
        await writeFile(abs, buf);
        files.push({logicalKey, name: logicalKey, sizeBytes: buf.length, sha256: sha256(buf)});
        locators[logicalKey] = {path: abs, offset: 0, sizeBytes: buf.length};
      }

      const outDir = join(work, "out");
      const res = await runNormalization({platformId: "renpy", files, locators, outputRoot: outDir}, normalizers);
      expect(res.normalization?.formatCounts["renpy-custom-rpa"]).toBe(1);
      expect(res.normalization?.formatCounts["renpy-media-mp4"]).toBe(1);

      // Originals preserved; custom.blend normalized to custom.rpa; native.mp4 untouched; 4 derived mp4 + manifest added
      const keys = res.files.map(f => f.logicalKey);
      expect(keys).toContain("game/video/mv_011.avi");
      expect(keys).toContain("game/video/native.mp4");
      expect(keys).toContain("game/data.rpa");
      expect(keys).toContain("game/custom.rpa");
      expect(keys).toContain(RENPY_MEDIA_MANIFEST);

      const manifestFile = res.files.find(f => f.logicalKey === RENPY_MEDIA_MANIFEST)!;
      const manifest = JSON.parse(await readFile(manifestFile.path!, "utf8")) as {
        kind: string;
        schemaVersion: number;
        records: Array<{key: string; output: string; sourceSha256: string; sizeBytes: number; sha256: string; width: number; height: number}>;
      };
      expect(manifest.kind).toBe(RENPY_MEDIA_KIND);
      expect(manifest.schemaVersion).toBe(1);
      expect(manifest.records.map(r => r.key)).toEqual([
        "video/dup.avi",
        "video/intro.mkv",
        "video/mv_011.avi",
        "video/rpa2.avi",
      ]);
      // Loose game/video/mv_011.avi shadowed rpa3's video/mv_011.avi (which contained mkvBytes)
      const mv011 = manifest.records.find(r => r.key === "video/mv_011.avi")!;
      expect(mv011.sourceSha256).toBe(sha256(aviBytes));
      expect(mv011.width).toBe(96);
      expect(mv011.height).toBe(64);
      // Duplicate AVI payloads (mv_011, dup, rpa2) deduplicated to identical transcoded MP4 bytes
      const dup = manifest.records.find(r => r.key === "video/dup.avi")!;
      const rpa2 = manifest.records.find(r => r.key === "video/rpa2.avi")!;
      expect(dup.sha256).toBe(mv011.sha256);
      expect(rpa2.sha256).toBe(mv011.sha256);

      // prepareRuntime includes .retrom/media/renpy/* for RENPY_PROJECT
      const runtimeFiles = res.files.map(({logicalKey, name, sizeBytes, sha256: h}) => ({logicalKey, name, sizeBytes, sha256: h}));
      const config = configureRuntime({
        platformId: "renpy",
        coreIds: ["renpy_web"],
        files: runtimeFiles,
      });
      const prepared = prepareRuntime({
        config,
        directory: {platformId: "renpy", defaultCoreId: "renpy_web", allowedCoreIds: ["renpy_web"]},
        files: runtimeFiles,
        fingerprints: {"retrom-runtime/renpy": "a".repeat(64)},
      });
      expect(prepared.resources[0]!.files).toContain(RENPY_MEDIA_MANIFEST);
      expect(prepared.resources[0]!.files).toContain(mv011.output);

      // Re-running normalization on valid derived media is an idempotent no-op
      const locators2: Record<string, {path: string; offset: number; sizeBytes: number}> = {};
      for (const f of res.files) {
        locators2[f.logicalKey] = {path: f.path ?? locators[f.logicalKey]!.path, offset: 0, sizeBytes: f.sizeBytes};
      }
      const res2 = await runNormalization({
        platformId: "renpy",
        files: runtimeFiles,
        locators: locators2,
        outputRoot: join(work, "out2"),
      }, normalizers);
      expect(res2.normalization).toBeUndefined();

      // Tampering (orphan file under .retrom/media/renpy/) fails closed
      const orphanPath = join(work, "orphan.mp4");
      await writeFile(orphanPath, Buffer.from("orphan"));
      await expect(runNormalization({
        platformId: "renpy",
        files: [...runtimeFiles, {logicalKey: `${RENPY_MEDIA_DIR}orphan.mp4`, name: `${RENPY_MEDIA_DIR}orphan.mp4`, sizeBytes: 6, sha256: sha256(Buffer.from("orphan"))}],
        locators: {...locators2, [`${RENPY_MEDIA_DIR}orphan.mp4`]: {path: orphanPath, offset: 0, sizeBytes: 6}},
        outputRoot: join(work, "out3"),
      }, normalizers)).rejects.toThrow("RUNTIME_NORMALIZATION_CONFLICT");
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  }, 60_000);
});
