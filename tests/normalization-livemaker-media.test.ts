import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {deflateSync} from "node:zlib";
import {describe, expect, it} from "vitest";
import {
  LIVEMAKER_MEDIA_DIR,
  LIVEMAKER_MEDIA_KIND,
  LIVEMAKER_MEDIA_MANIFEST,
  livemakerMedia,
} from "../scripts/normalization/livemaker-media.mjs";
import {VF_COMPRESS, unscrambleVf} from "../scripts/normalization/livemaker-vf.mjs";
import {fnv1a32} from "../scripts/normalization/livemaker-cpk.mjs";
import {runNormalization} from "../scripts/normalization/pipeline.mjs";
import {normalizers} from "../scripts/normalization/registry.mjs";
import {configureRuntime, prepareRuntime, projectLaunchOptions} from "../src/runtime/index.js";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

// Shift-JIS encoder for test filenames (ASCII + known Japanese test string "タイトル2").
function encodeSjisTestName(name: string): Buffer {
  const bytes: number[] = [];
  const table: Record<string, number[]> = {
    "タ": [0x83, 0x5e],
    "イ": [0x83, 0x43],
    "ト": [0x83, 0x67],
    "ル": [0x83, 0x8b],
  };
  for (const ch of name) {
    if (table[ch]) {bytes.push(...table[ch]);}
    else {bytes.push(ch.charCodeAt(0) & 0xff);}
  }
  return Buffer.from(bytes);
}

class Obfuscator {
  private key = 0;
  next(): number {
    this.key = (this.key * 5 + 0x75d6ee39) >>> 0;
    return this.key;
  }
}

class Scramble {
  private state = new Uint32Array(5);
  constructor(seed: number) {
    let cur = (seed === 0 ? 0xffffffff : seed) >>> 0;
    for (let i = 0; i < 5; i++) {
      cur = (cur ^ ((cur << 13) >>> 0)) >>> 0;
      cur = (cur ^ (cur >>> 17)) >>> 0;
      cur = (cur ^ ((cur << 5) >>> 0)) >>> 0;
      this.state[i] = cur;
    }
    for (let i = 0; i < 19; i++) {this.rand();}
  }
  private rand(): number {
    const s = this.state;
    const x =
      BigInt(s[3]) * 0x7dd4ffc7n +
      BigInt(s[2]) * 0x5d4n +
      BigInt(s[1]) * 0x6f0n +
      BigInt(s[0]) * 0x13fbn +
      BigInt(s[4]);
    s[4] = Number((x >> 32n) & 0xffffffffn);
    s[3] = s[2];
    s[2] = s[1];
    s[1] = s[0];
    s[0] = Number(x & 0xffffffffn);
    return s[0];
  }
  randint(low: number, high: number): number {
    return low + Math.trunc((this.rand() / 4294967296.0) * (high - low + 1));
  }
}

function scrambleVf(plain: Buffer, chunkSize: number, seed: number): Buffer {
  const total = Math.ceil(plain.length / chunkSize);
  const sc = new Scramble((seed ^ 0xf8ea) >>> 0);
  const values = Array.from({length: total}, (_, i) => i);
  const seq = new Array<number>(total);
  for (let i = 0; i < total; i++) {
    const n = values.length === 1 ? 0 : sc.randint(0, values.length - 2);
    seq[values.splice(n, 1)[0]!] = i;
  }
  const chunks: Buffer[] = [];
  for (let idx = 0; idx < total; idx++) {
    const off = idx * chunkSize;
    chunks.push(plain.subarray(off, Math.min(off + chunkSize, plain.length)));
  }
  const reordered = new Array<Buffer>(total);
  for (let idx = 0; idx < total; idx++) {
    reordered[seq[idx]!] = chunks[idx]!;
  }
  const header = Buffer.alloc(8);
  header.writeInt32LE(chunkSize, 0);
  header.writeUInt32LE(seed >>> 0, 4);
  return Buffer.concat([header, ...reordered]);
}

function buildVfArchive(
  entries: Array<{name: string; data: Buffer; compress: number}>,
  options?: {version?: number; asExePrefix?: Buffer},
): Buffer {
  const version = options?.version ?? 103;
  const payloads = entries.map((entry, idx) => {
    let buf = entry.data;
    if (entry.compress === VF_COMPRESS.ZLIB || entry.compress === VF_COMPRESS.ENCRYPTED_ZLIB) {
      buf = deflateSync(buf);
    }
    if (entry.compress === VF_COMPRESS.ENCRYPTED || entry.compress === VF_COMPRESS.ENCRYPTED_ZLIB) {
      buf = scrambleVf(buf, 256, 0x123456 + idx);
    }
    return buf;
  });

  const encodedNames = entries.map(e => encodeSjisTestName(e.name));
  let dirSize = 10;
  for (const nb of encodedNames) {dirSize += 4 + nb.length;}
  dirSize += (entries.length + 1) * 8 + entries.length * 10;

  const offsets: number[] = [];
  let cur = dirSize;
  offsets.push(cur);
  for (const payload of payloads) {
    cur += payload.length;
    offsets.push(cur);
  }

  const parts: Buffer[] = [];
  const head = Buffer.alloc(10);
  head.write("vf", 0, "ascii");
  head.writeUInt32LE(version, 2);
  head.writeUInt32LE(entries.length, 6);
  parts.push(head);

  const obNames = new Obfuscator();
  for (const nb of encodedNames) {
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32LE(nb.length, 0);
    const enc = Buffer.alloc(nb.length);
    for (let i = 0; i < nb.length; i++) {enc[i] = nb[i]! ^ (obNames.next() & 0xff);}
    parts.push(lenBuf, enc);
  }

  const obLo = new Obfuscator();
  const obHi = new Obfuscator();
  for (const off of offsets) {
    const rec = Buffer.alloc(8);
    rec.writeUInt32LE(((off >>> 0) ^ obLo.next()) >>> 0, 0);
    const hi = Math.floor(off / 0x100000000) >>> 0;
    rec.writeUInt32LE((version >= 101 ? (hi ^ obHi.next()) : hi) >>> 0, 4);
    parts.push(rec);
  }

  parts.push(Buffer.from(entries.map(e => e.compress)));
  parts.push(Buffer.alloc(entries.length * 4)); // unk1
  parts.push(Buffer.alloc(entries.length * 4)); // checksum
  parts.push(Buffer.alloc(entries.length)); // encryptFlag

  const vfBody = Buffer.concat([...parts, ...payloads]);
  if (!options?.asExePrefix) {return vfBody;}
  const trailer = Buffer.alloc(6);
  trailer.writeUInt32LE(options.asExePrefix.length, 0);
  trailer.write("lv", 4, "ascii");
  return Buffer.concat([options.asExePrefix, vfBody, trailer]);
}

function buildCpk(entries: Array<{name: string; data: Buffer}>, password: string): Buffer {
  const pwHash = fnv1a32(Buffer.from(password, "latin1"));
  const headerLen = 8 + entries.length * 44;
  const header = Buffer.alloc(headerLen);
  header.write("CPK\0", 0, "latin1");
  header.writeUInt32LE(entries.length, 4);
  const payloads: Buffer[] = [];
  let offset = headerLen;
  entries.forEach(({name, data}, i) => {
    const compressed = deflateSync(data);
    const key = (fnv1a32(Buffer.from(name.toLowerCase(), "latin1")) ^ pwHash) >>> 0;
    const keyBytes = [key & 0xff, (key >>> 8) & 0xff, (key >>> 16) & 0xff, (key >>> 24) & 0xff];
    const enc = Buffer.allocUnsafe(compressed.length);
    for (let j = 0; j < compressed.length; j++) {enc[j] = compressed[j]! ^ keyBytes[j & 3]!;}
    const base = 8 + i * 44;
    header.write(name, base, Math.min(31, name.length), "latin1");
    header.writeUInt32LE(offset, base + 32);
    header.writeUInt32LE(enc.length, base + 36);
    header.writeUInt32LE(data.length, base + 40);
    payloads.push(enc);
    offset += enc.length;
  });
  return Buffer.concat([header, ...payloads]);
}

describe("livemaker-media normalization plugin", () => {
  it("is registered for livemaker platform in resource phase", () => {
    expect(normalizers.some(plugin => plugin.id === "livemaker-media" && plugin.platforms.includes("livemaker"))).toBe(true);
    expect(livemakerMedia.phase).toBe("resource");
  });

  it("round-trips TScramble multi-chunk payloads accurately", () => {
    const plain = Buffer.from(Array.from({length: 1111}, (_, i) => (i * 37) & 0xff));
    const scrambled = scrambleVf(plain, 128, 0xdeadbeef);
    expect(unscrambleVf(scrambled).equals(plain)).toBe(true);
  });

  it("skips games with zero legacy videos without emitting derived files", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-livemaker-media-empty-"));
    try {
      const vfBytes = buildVfArchive([
        {name: "live.lpb", data: Buffer.from("lpb-header"), compress: VF_COMPRESS.ZLIB},
        {name: "00000001.lsb", data: Buffer.from("lsb-script"), compress: VF_COMPRESS.NONE},
      ]);
      const datPath = join(work, "game.dat");
      await writeFile(datPath, vfBytes);
      const files = [{logicalKey: "game.dat", name: "game.dat", sizeBytes: vfBytes.length, sha256: sha256(vfBytes)}];
      const locators = {"game.dat": {path: datPath, offset: 0, sizeBytes: vfBytes.length}};
      const res = await runNormalization({platformId: "livemaker", files, locators, outputRoot: join(work, "out")}, normalizers);
      expect(res.normalization).toBeUndefined();
      expect(res.files.some(f => f.logicalKey.includes(".retrom/"))).toBe(false);
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });

  it("transcodes VF (.exe trailer, all 4 compress modes) + loose WMV/AVI with audio/video-only metadata, works alongside CPK, and stays idempotent", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-livemaker-media-"));
    try {
      const srcDir = join(work, "src");
      await mkdir(srcDir, {recursive: true});

      const wmvAudioPath = join(srcDir, "title.wmv");
      const wmvSilentPath = join(srcDir, "logo.wmv");
      const aviSilentPath = join(srcDir, "intro.avi");
      const mpgAudioPath = join(srcDir, "ending.mpg");

      execFileSync("ffmpeg", [
        "-nostdin", "-loglevel", "error", "-y",
        "-f", "lavfi", "-i", "color=c=blue:s=96x64:d=0.4:r=10",
        "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=0.4",
        "-shortest", "-c:v", "wmv2", "-c:a", "wmav2", "-f", "asf", wmvAudioPath,
      ]);
      execFileSync("ffmpeg", [
        "-nostdin", "-loglevel", "error", "-y",
        "-f", "lavfi", "-i", "color=c=red:s=64x62:d=0.3:r=10",
        "-c:v", "wmv2", "-an", "-f", "asf", wmvSilentPath,
      ]);
      execFileSync("ffmpeg", [
        "-nostdin", "-loglevel", "error", "-y",
        "-f", "lavfi", "-i", "color=c=green:s=80x60:d=0.3:r=10",
        "-c:v", "mpeg4", "-an", "-f", "avi", aviSilentPath,
      ]);
      execFileSync("ffmpeg", [
        "-nostdin", "-loglevel", "error", "-y",
        "-f", "lavfi", "-i", "color=c=yellow:s=64x48:d=0.3:r=25",
        "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo:d=0.3",
        "-shortest", "-c:v", "mpeg1video", "-c:a", "mp2", "-f", "mpeg", mpgAudioPath,
      ]);

      const [wmvAudio, wmvSilent, aviSilent, mpgAudio] = await Promise.all([
        readFile(wmvAudioPath),
        readFile(wmvSilentPath),
        readFile(aviSilentPath),
        readFile(mpgAudioPath),
      ]);

      const exeStub = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(62)]);
      const exeBytes = buildVfArchive([
        {name: "live.lpb", data: Buffer.from("lpb-ok"), compress: VF_COMPRESS.ZLIB},
        {name: "MOVIE\\タイトル2.wmv", data: wmvAudio, compress: VF_COMPRESS.NONE},
        {name: "movie\\logo_zlib.wmv", data: wmvSilent, compress: VF_COMPRESS.ZLIB},
        {name: "movie\\logo_enc.wmv", data: wmvSilent, compress: VF_COMPRESS.ENCRYPTED},
        {name: "movie\\ending_encz.mpg", data: mpgAudio, compress: VF_COMPRESS.ENCRYPTED_ZLIB},
      ], {asExePrefix: exeStub});

      // Also include a CPK patch in the same game to verify zero claim conflicts between livemaker-cpk & livemaker-media
      const cpkBytes = buildCpk([{name: "data2.bin", data: Buffer.from("諜请", "utf8")}], "patch");
      const dummyWmvStub = Buffer.from("not-a-real-video-stub-bytes");

      const exePath = join(srcDir, "game.exe");
      const cpkPath = join(srcDir, "patch_chs.CPK");
      const stubPath = join(srcDir, "stub.wmv");
      await Promise.all([
        writeFile(exePath, exeBytes),
        writeFile(cpkPath, cpkBytes),
        writeFile(stubPath, dummyWmvStub),
      ]);

      const prefix = "MyGame/";
      const files = [
        {logicalKey: `${prefix}game.exe`, name: "game.exe", sizeBytes: exeBytes.length, sha256: sha256(exeBytes)},
        {logicalKey: `${prefix}patch_chs.CPK`, name: "patch_chs.CPK", sizeBytes: cpkBytes.length, sha256: sha256(cpkBytes)},
        {logicalKey: `${prefix}movie/intro.avi`, name: "intro.avi", sizeBytes: aviSilent.length, sha256: sha256(aviSilent)},
        {logicalKey: `${prefix}movie/stub.wmv`, name: "stub.wmv", sizeBytes: dummyWmvStub.length, sha256: sha256(dummyWmvStub)},
      ];
      const locators = {
        [`${prefix}game.exe`]: {path: exePath, offset: 0, sizeBytes: exeBytes.length},
        [`${prefix}patch_chs.CPK`]: {path: cpkPath, offset: 0, sizeBytes: cpkBytes.length},
        [`${prefix}movie/intro.avi`]: {path: aviSilentPath, offset: 0, sizeBytes: aviSilent.length},
        [`${prefix}movie/stub.wmv`]: {path: stubPath, offset: 0, sizeBytes: dummyWmvStub.length},
      };

      const outDir = join(work, "out");
      const res = await runNormalization({
        platformId: "livemaker",
        files,
        locators,
        outputRoot: outDir,
      }, normalizers);

      expect(res.normalization?.plugins.map(p => p.id).sort()).toEqual(["livemaker-gamehook-cpk", "livemaker-media"]);
      // Originals must remain untouched
      expect(res.files.find(f => f.logicalKey === `${prefix}game.exe`)?.path).toBeUndefined();
      expect(res.files.find(f => f.logicalKey === `${prefix}movie/intro.avi`)?.path).toBeUndefined();

      const manifestKey = `${prefix}${LIVEMAKER_MEDIA_MANIFEST}`;
      const manifestEntry = res.files.find(f => f.logicalKey === manifestKey);
      expect(manifestEntry?.path).toBeTruthy();
      const manifest = JSON.parse(await readFile(manifestEntry!.path!, "utf8"));
      expect(manifest.kind).toBe(LIVEMAKER_MEDIA_KIND);
      expect(manifest.schemaVersion).toBe(1);
      expect(manifest.sourceIdentity).toMatch(/^[a-f0-9]{64}$/u);
      expect(manifest.records).toHaveLength(5);

      const byKey = new Map(manifest.records.map((r: {key: string}) => [r.key, r]));
      expect([...byKey.keys()].sort()).toEqual([
        "movie/ending_encz.mpg",
        "movie/intro.avi",
        "movie/logo_enc.wmv",
        "movie/logo_zlib.wmv",
        "movie/タイトル2.wmv",
      ]);

      const titleRec = byKey.get("movie/タイトル2.wmv") as Record<string, unknown>;
      expect(titleRec).toMatchObject({
        mime: "video/mp4",
        width: 96,
        height: 64,
        hasAudio: true,
        sourceSize: wmvAudio.length,
      });
      expect(Number(titleRec.durationMs)).toBeGreaterThan(0);

      const introRec = byKey.get("movie/intro.avi") as Record<string, unknown>;
      expect(introRec).toMatchObject({
        mime: "video/mp4",
        width: 80,
        height: 60,
        hasAudio: false,
        sourceSize: aviSilent.length,
      });

      const silentRec = byKey.get("movie/logo_zlib.wmv") as Record<string, unknown>;
      expect(silentRec).toMatchObject({
        width: 64,
        height: 62,
        hasAudio: false,
        sourceSize: wmvSilent.length,
      });

      for (const rec of manifest.records) {
        expect(rec.output.startsWith(LIVEMAKER_MEDIA_DIR)).toBe(true);
        const mp4Entry = res.files.find(f => f.logicalKey === `${prefix}${rec.output}`);
        expect(mp4Entry?.path).toBeTruthy();
        const mp4Bytes = await readFile(mp4Entry!.path!);
        expect(mp4Bytes.subarray(4, 8).toString("ascii")).toBe("ftyp");
        expect(mp4Bytes.length).toBe(rec.sizeBytes);
        expect(sha256(mp4Bytes)).toBe(rec.sha256);
      }

      // Verify runtime configure + prepare include derived media on BOTH original and patched schemes,
      // while keeping patches completely isolated on original.
      const plainFiles = res.files.map(({logicalKey, name, sizeBytes, sha256: h}) => ({logicalKey, name, sizeBytes, sha256: h}));
      const cpkManifestKey = `${prefix}.retrom/launches/patch_chs.json`;
      const cpkManifestText = await readFile(res.files.find(f => f.logicalKey === cpkManifestKey)!.path!, "utf8");
      const evidence = {[cpkManifestKey]: {text: cpkManifestText}};
      const config = configureRuntime({platformId: "livemaker", coreIds: ["livenyan"], files: plainFiles, evidence});
      const launches = projectLaunchOptions({files: plainFiles, evidence, configuration: config});
      expect(launches.items.map(i => i.id)).toEqual(["original", `${prefix}.retrom/patches/patch_chs`]);

      const originalPlan = prepareRuntime({
        directory: {platformId: "livemaker", defaultCoreId: "livenyan", allowedCoreIds: ["livenyan"]},
        config: launches.items[0]!.configuration,
        files: plainFiles,
        fingerprints: {"retrom-runtime/livemaker": "a".repeat(64)},
      });
      expect(originalPlan.resources[0]!.files).toContain(manifestKey);
      expect(originalPlan.resources[0]!.paths?.[manifestKey]).toBe(LIVEMAKER_MEDIA_MANIFEST);
      expect(originalPlan.resources[0]!.files.some(k => k.includes(".retrom/patches/"))).toBe(false);
      expect(originalPlan.resources[0]!.files.some(k => k.includes(".retrom/launches/"))).toBe(false);

      const patchedPlan = prepareRuntime({
        directory: {platformId: "livemaker", defaultCoreId: "livenyan", allowedCoreIds: ["livenyan"]},
        config: launches.items[1]!.configuration,
        files: plainFiles,
        fingerprints: {"retrom-runtime/livemaker": "a".repeat(64)},
      });
      expect(patchedPlan.resources[0]!.files).toContain(manifestKey);
      expect(patchedPlan.resources[0]!.files).toContain(`${prefix}.retrom/patches/patch_chs/metadata/text-codepage.bin`);
      expect(patchedPlan.resources[0]!.files.some(k => k.includes(".retrom/launches/"))).toBe(false);

      // Idempotent second run is a no-op
      const locators2 = {
        ...locators,
        ...Object.fromEntries(res.files.filter(f => f.path).map(f => [f.logicalKey, {path: f.path!, offset: 0, sizeBytes: f.sizeBytes}])),
      };
      const second = await runNormalization({
        platformId: "livemaker",
        files: plainFiles,
        locators: locators2,
        outputRoot: join(work, "out2"),
      }, normalizers);
      expect(second.normalization).toBeUndefined();

      // Fail closed if an orphan file exists under .retrom/media/livemaker/
      const orphanPath = join(work, "orphan.mp4");
      const orphanBytes = Buffer.from("orphan");
      await writeFile(orphanPath, orphanBytes);
      const orphanKey = `${prefix}${LIVEMAKER_MEDIA_DIR}orphan.mp4`;
      await expect(runNormalization({
        platformId: "livemaker",
        files: [...plainFiles, {logicalKey: orphanKey, name: orphanKey, sizeBytes: orphanBytes.length, sha256: sha256(orphanBytes)}],
        locators: {...locators2, [orphanKey]: {path: orphanPath, offset: 0, sizeBytes: orphanBytes.length}},
        outputRoot: join(work, "out3"),
      }, normalizers)).rejects.toThrow("RUNTIME_NORMALIZATION_CONFLICT");
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  }, 45000);

  it("supports split .ext + .dat archives", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-livemaker-media-ext-"));
    try {
      const wmvPath = join(work, "clip.wmv");
      execFileSync("ffmpeg", [
        "-nostdin", "-loglevel", "error", "-y",
        "-f", "lavfi", "-i", "color=c=white:s=64x64:d=0.3:r=10",
        "-c:v", "wmv2", "-an", "-f", "asf", wmvPath,
      ]);
      const wmvBytes = await readFile(wmvPath);
      const vfBytes = buildVfArchive([
        {name: "live.lpb", data: Buffer.from("lpb"), compress: VF_COMPRESS.NONE},
        {name: "movie\\op.wmv", data: wmvBytes, compress: VF_COMPRESS.NONE},
      ]);
      const extPath = join(work, "game.ext");
      const datPath = join(work, "game.dat");
      await writeFile(extPath, vfBytes);
      await writeFile(datPath, vfBytes);

      const files = [
        {logicalKey: "game.ext", name: "game.ext", sizeBytes: vfBytes.length, sha256: sha256(vfBytes)},
        {logicalKey: "game.dat", name: "game.dat", sizeBytes: vfBytes.length, sha256: sha256(vfBytes)},
      ];
      const locators = {
        "game.ext": {path: extPath, offset: 0, sizeBytes: vfBytes.length},
        "game.dat": {path: datPath, offset: 0, sizeBytes: vfBytes.length},
      };
      const res = await runNormalization({
        platformId: "livemaker",
        files,
        locators,
        outputRoot: join(work, "out"),
      }, normalizers);
      expect(res.normalization?.verifiedEntries).toBe(1);
      const manifestEntry = res.files.find(f => f.logicalKey === LIVEMAKER_MEDIA_MANIFEST);
      expect(manifestEntry?.path).toBeTruthy();
      const manifest = JSON.parse(await readFile(manifestEntry!.path!, "utf8"));
      expect(manifest.records[0]).toMatchObject({key: "movie/op.wmv", width: 64, height: 64, hasAudio: false});
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  }, 30000);
});
