import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {describe, expect, it} from "vitest";
import {ARTEMIS_MEDIA_PROVENANCE, artemisMedia} from "../scripts/normalization/artemis-media.mjs";
import {runNormalization} from "../scripts/normalization/pipeline.mjs";
import {normalizers} from "../scripts/normalization/registry.mjs";

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function buildPf8Archive(entries: Array<{name: string; data: Buffer}>): Buffer {
  const nameBufs = entries.map(entry => Buffer.from(entry.name, "utf8"));
  let indexSize = 4;
  for (const nb of nameBufs) {indexSize += 4 + nb.length + 12;}
  const dataStart = 7 + indexSize;
  const index = Buffer.alloc(indexSize);
  index.writeUInt32LE(entries.length, 0);
  let pos = 4, dataOffset = dataStart;
  for (let i = 0; i < entries.length; i++) {
    const nb = nameBufs[i];
    index.writeUInt32LE(nb.length, pos); pos += 4;
    nb.copy(index, pos); pos += nb.length;
    index.writeUInt32LE(0, pos); pos += 4;
    index.writeUInt32LE(dataOffset, pos); pos += 4;
    index.writeUInt32LE(entries[i].data.length, pos); pos += 4;
    dataOffset += entries[i].data.length;
  }
  const key = createHash("sha1").update(index).digest();
  const header = Buffer.alloc(7);
  header.write("pf8", 0, "ascii");
  header.writeUInt32LE(indexSize, 3);
  const payloads = entries.map(entry => {
    const enc = Buffer.from(entry.data);
    for (let i = 0; i < enc.length; i++) {enc[i] ^= key[i % key.length];}
    return enc;
  });
  return Buffer.concat([header, index, ...payloads]);
}

describe("artemis-media normalization plugin", () => {
  it("is registered for artemis platform in resource phase", () => {
    expect(normalizers.some(plugin => plugin.id === "artemis-media" && plugin.platforms.includes("artemis"))).toBe(true);
    expect(artemisMedia.phase).toBe("resource");
  });

  it("transcodes loose WMV .dat and PF8-embedded .ogv into _retrom/artemis-media/ while retaining originals", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-artemis-media-"));
    try {
      const srcDir = join(work, "src");
      const outDir = join(work, "out");
      await import("node:fs/promises").then(fs => fs.mkdir(srcDir, {recursive: true}));
      const wmvPath = join(srcDir, "logo.dat");
      const ogvPath = join(srcDir, "fx.ogv");
      execFileSync("ffmpeg", [
        "-nostdin", "-loglevel", "error", "-y",
        "-f", "lavfi", "-i", "color=c=blue:s=64x64:d=0.4:r=10",
        "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo:d=0.4",
        "-shortest", "-c:v", "wmv2", "-c:a", "wmav2", "-f", "asf", wmvPath,
      ]);
      execFileSync("ffmpeg", [
        "-nostdin", "-loglevel", "error", "-y",
        "-f", "lavfi", "-i", "color=c=red:s=65x63:d=0.4:r=10",
        "-c:v", "libtheora", "-an", "-f", "ogg", ogvPath,
      ]);
      const wmvBytes = await readFile(wmvPath);
      const ogvBytes = await readFile(ogvPath);
      const pfsBytes = buildPf8Archive([
        {name: "image/cg/fx.ogv", data: ogvBytes},
        {name: "system.ini", data: Buffer.from("[WINDOWS]\nBOOT=boot.iet\n")},
      ]);
      const pfsPath = join(srcDir, "root.pfs");
      const dummyDatPath = join(srcDir, "system.dat");
      const dummyDatBytes = Buffer.from("not-a-video-file-at-all");
      await writeFile(pfsPath, pfsBytes);
      await writeFile(dummyDatPath, dummyDatBytes);

      const files = [
        {logicalKey: "movie/logo.dat", name: "movie/logo.dat", sizeBytes: wmvBytes.length, sha256: sha256(wmvBytes)},
        {logicalKey: "root.pfs", name: "root.pfs", sizeBytes: pfsBytes.length, sha256: sha256(pfsBytes)},
        {logicalKey: "system.dat", name: "system.dat", sizeBytes: dummyDatBytes.length, sha256: sha256(dummyDatBytes)},
      ];
      const locators = {
        "movie/logo.dat": {path: wmvPath, offset: 0, sizeBytes: wmvBytes.length},
        "root.pfs": {path: pfsPath, offset: 0, sizeBytes: pfsBytes.length},
        "system.dat": {path: dummyDatPath, offset: 0, sizeBytes: dummyDatBytes.length},
      };

      const res = await runNormalization({platformId: "artemis", files, locators, outputRoot: outDir}, normalizers);
      expect(res.normalization?.verifiedEntries).toBe(2);
      // Original files must be retained unchanged (no path rewrite)
      expect(res.files.find(f => f.logicalKey === "movie/logo.dat")?.path).toBeUndefined();
      expect(res.files.find(f => f.logicalKey === "root.pfs")?.path).toBeUndefined();
      expect(res.files.find(f => f.logicalKey === "system.dat")?.path).toBeUndefined();

      const provEntry = res.files.find(f => f.logicalKey === ARTEMIS_MEDIA_PROVENANCE);
      expect(provEntry?.path).toBeTruthy();
      const prov = JSON.parse(await readFile(provEntry!.path!, "utf8"));
      expect(prov.schemaVersion).toBe(1);
      expect(prov.records).toHaveLength(2);
      const keys = prov.records.map((r: {key: string}) => r.key).sort();
      expect(keys).toEqual(["image/cg/fx.ogv", "movie/logo.dat"]);
      for (const rec of prov.records) {
        const mp4Entry = res.files.find(f => f.logicalKey === rec.output);
        expect(mp4Entry?.path).toBeTruthy();
        const mp4Bytes = await readFile(mp4Entry!.path!);
        expect(mp4Bytes.subarray(4, 8).toString("ascii")).toBe("ftyp");
        expect(sha256(mp4Bytes)).toBe(rec.outputSha256);
      }

      // Second run on already-normalized tree is a no-op
      const outDir2 = join(work, "out2");
      const locators2 = {
        ...locators,
        ...Object.fromEntries(res.files.filter(f => f.path).map(f => [f.logicalKey, {path: f.path!, offset: 0, sizeBytes: f.sizeBytes}])),
      };
      const res2 = await runNormalization({
        platformId: "artemis",
        files: res.files.map(({logicalKey, name, sizeBytes, sha256: h}) => ({logicalKey, name, sizeBytes, sha256: h})),
        locators: locators2,
        outputRoot: outDir2,
      }, normalizers);
      expect(res2.normalization).toBeUndefined();
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  }, 30000);

  it("reads PF8 archives from non-zero locator offsets and accepts archives with >512 video clips", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-artemis-media-many-"));
    try {
      const ogvHeader = Buffer.concat([Buffer.from("OggS\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x01\x07\x80theora"), Buffer.alloc(32)]);
      const entries = Array.from({length: 530}, (_, idx) => ({
        name: `image/ev/clip_${String(idx).padStart(4, "0")}.ogv`,
        data: ogvHeader,
      }));
      const pfsBytes = buildPf8Archive(entries);
      const containerPath = join(work, "store.zip");
      const prefixPad = Buffer.alloc(128, 0x55);
      await writeFile(containerPath, Buffer.concat([prefixPad, pfsBytes]));
      const files = [{logicalKey: "game.pfs", name: "game.pfs", sizeBytes: pfsBytes.length, sha256: sha256(pfsBytes)}];
      const locators = {"game.pfs": {path: containerPath, offset: prefixPad.length, sizeBytes: pfsBytes.length}};
      const plans = await artemisMedia.probe({
        platformId: "artemis",
        files,
        locators,
        original: {files, locators},
        sourceContentHash: "0".repeat(64),
        cache: new Map(),
      });
      expect(plans).toHaveLength(1);
      expect(plans[0].outputs).toHaveLength(531);
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });
});
