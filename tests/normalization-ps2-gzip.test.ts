// @vitest-environment node
import {afterEach, expect, it} from "vitest";
import {createHash, randomBytes} from "node:crypto";
import {mkdir, mkdtemp, rm, stat, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {gzipSync} from "node:zlib";
import {configureRuntime} from "../src/runtime/configure.js";
import {prepareRuntime} from "../src/runtime/prepare.js";
import {parseCHDHeader} from "../src/runtime/arcade-media.js";
import {runNormalization} from "../scripts/normalization/pipeline.mjs";
import {normalizers} from "../scripts/normalization/registry.mjs";
import {normalizeContent} from "../scripts/runtime-normalize-content.mjs";
import {
  CDROM_TRACK_METADATA2_TAG,
  CHD_CODEC_ZSTD,
  COMPRESSION_NONE,
  COMPRESSION_SELF,
  COMPRESSION_TYPE_0,
  DVD_METADATA_TAG,
  decodeChdV5Map,
  encodeChdV5Map,
  inspectChdV5File,
  readUInt48BE,
  writeUInt48BE,
} from "../scripts/normalization/chd-v5.mjs";
import {rewritePs2GzipLogicalKey} from "../scripts/normalization/ps2-gzip.mjs";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})));
});

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function makeSyntheticDvdIso(sectors: number): Buffer {
  const iso = Buffer.alloc(sectors * 2048);
  iso[16 * 2048] = 0x01;
  iso.write("CD001", 16 * 2048 + 1, "ascii");
  iso.writeUInt32LE(sectors, 16 * 2048 + 80);
  // Fill hunk 2 (sectors 16..23) already has PVD; keep hunk 0..1 all-zero for SELF dedup.
  // Fill hunk 3 (sectors 24..31) with incompressible pseudo-random data to exercise COMPRESSION_NONE.
  if (sectors >= 32) {
    randomBytes(16384).copy(iso, 24 * 2048);
  }
  // Fill hunk 4..5 with identical repeating pattern to exercise consecutive hunk SELF dedup.
  if (sectors >= 48) {
    const pattern = Buffer.alloc(16384);
    for (let i = 0; i < pattern.length; i++) {pattern[i] = (i * 37) & 0xff;}
    pattern.copy(iso, 32 * 2048);
    pattern.copy(iso, 40 * 2048);
  }
  // Put deterministic marker in the final partial hunk sector.
  iso.write("PS2_END_SECTOR", (sectors - 1) * 2048, "ascii");
  return iso;
}

function makeSyntheticRawCd(frames: number, mode: "MODE1_RAW" | "MODE2_RAW"): Buffer {
  const userOffset = mode === "MODE2_RAW" ? 24 : 16;
  const cd = Buffer.alloc(frames * 2352);
  for (let f = 0; f < frames; f++) {
    const base = f * 2352;
    cd[base] = 0x00;
    cd.fill(0xff, base + 1, base + 11);
    cd[base + 11] = 0x00;
    cd[base + 15] = mode === "MODE2_RAW" ? 0x02 : 0x01;
    if (f >= 17) {cd.write(`FRAME_${f}`, base + userOffset, "ascii");}
  }
  cd[16 * 2352 + userOffset] = 0x01;
  cd.write("CD001", 16 * 2352 + userOffset + 1, "ascii");
  return cd;
}

async function createInput(members: Record<string, Buffer>, platformId = "ps2", createOutDir = true) {
  const root = await mkdtemp(join(tmpdir(), "ps2-gzip-norm-"));
  roots.push(root);
  const outputRoot = join(root, "output");
  if (createOutDir) {await mkdir(outputRoot);}
  const files: Array<{logicalKey: string; name: string; sha256: string; sizeBytes: number}> = [];
  const locators: Record<string, {path: string; offset: number; sizeBytes: number}> = {};
  let index = 0;
  for (const [logicalKey, bytes] of Object.entries(members)) {
    const path = join(root, `src-${index++}.bin`);
    await writeFile(path, bytes);
    files.push({
      logicalKey,
      name: logicalKey.split("/").at(-1)!,
      sha256: sha256(bytes),
      sizeBytes: bytes.length,
    });
    locators[logicalKey] = {path, offset: 0, sizeBytes: bytes.length};
  }
  return {root, outputRoot, request: {platformId, files, locators, outputRoot}};
}

it("rewrites PS2 gzip logical keys cleanly across extension variants", () => {
  expect(rewritePs2GzipLogicalKey("Marvel vs. Capcom 2 (USA).gz")).toBe("Marvel vs. Capcom 2 (USA).chd");
  expect(rewritePs2GzipLogicalKey("Game.iso.gz")).toBe("Game.chd");
  expect(rewritePs2GzipLogicalKey("Game.ISO.GZ")).toBe("Game.chd");
  expect(rewritePs2GzipLogicalKey("disc/Title.bin.gz")).toBe("disc/Title.chd");
  expect(rewritePs2GzipLogicalKey("disc/Title.img.gz")).toBe("disc/Title.chd");
  expect(rewritePs2GzipLogicalKey("misnamed.iso")).toBe("misnamed.chd");
  expect(() => rewritePs2GzipLogicalKey(".gz")).toThrow("RUNTIME_PS2_GZIP_INVALID");
  expect(() => rewritePs2GzipLogicalKey(".iso.gz")).toThrow("RUNTIME_PS2_GZIP_INVALID");
});

it("normalizes a 2048-byte DVD PS2 .gz into a valid CHD v5 (zstd) with exact byte round-trip", async () => {
  // 51 sectors is not a multiple of 8, exercising final hunk zero-padding, SELF dedup, and COMPRESSION_NONE.
  const iso = makeSyntheticDvdIso(51);
  const gz = gzipSync(iso);
  const {outputRoot, request} = await createInput({"Game Title (USA).iso.gz": gz});

  const result = await runNormalization(request, normalizers);
  expect(result.normalization?.plugins[0]).toMatchObject({
    id: "ps2-gzip-chd",
    version: 1,
    formats: ["ps2-gzip-chd"],
  });
  expect(result.files).toHaveLength(1);
  const [outFile] = result.files;
  expect(outFile.logicalKey).toBe("Game Title (USA).chd");
  expect(outFile.path).toBe(join(outputRoot, "Game Title (USA).chd"));
  expect((await stat(outFile.path!)).size).toBe(outFile.sizeBytes);

  const inspected = await inspectChdV5File(outFile.path!);
  expect(inspected.version).toBe(5);
  expect(inspected.compressors[0]).toBe(CHD_CODEC_ZSTD);
  expect(inspected.hunkBytes).toBe(16384);
  expect(inspected.unitBytes).toBe(2048);
  expect(inspected.logicalBytes).toBe(BigInt(iso.length));
  expect(inspected.metadata).toHaveLength(1);
  expect(inspected.metadata[0].tag).toBe(DVD_METADATA_TAG);
  expect(inspected.metadata[0].payload).toEqual(Buffer.from([0x00]));
  expect(inspected.logicalData.equals(iso)).toBe(true);

  // Confirm all three hunk encodings (zstd, uncompressed fallback, and self-dedup) were exercised.
  const kinds = new Set(inspected.map.entries.map(entry => entry.compression));
  expect(kinds.has(COMPRESSION_TYPE_0)).toBe(true);
  expect(kinds.has(COMPRESSION_NONE)).toBe(true);
  expect(kinds.has(COMPRESSION_SELF)).toBe(true);

  // Confirm runtime's own CHD header parser accepts the generated header.
  const {readFile} = await import("node:fs/promises");
  const headBytes = (await readFile(outFile.path!)).subarray(0, 124);
  expect(parseCHDHeader(headBytes, outFile.sizeBytes)).toEqual({
    sha1: inspected.overallSha1,
    parentSHA1: null,
  });
});

it.each(["MODE2_RAW", "MODE1_RAW"] as const)(
  "normalizes a 2352-byte %s CD PS2 .gz into a valid CHD v5 with CHT2 metadata",
  async (mode) => {
    const frames = 25;
    const rawCd = makeSyntheticRawCd(frames, mode);
    const gz = gzipSync(rawCd);
    const {request} = await createInput({"BlueDisc.bin.gz": gz});

    const result = await runNormalization(request, normalizers);
    expect(result.files).toHaveLength(1);
    const [outFile] = result.files;
    expect(outFile.logicalKey).toBe("BlueDisc.chd");

    const inspected = await inspectChdV5File(outFile.path!);
    expect(inspected.hunkBytes).toBe(19584);
    expect(inspected.unitBytes).toBe(2448);
    expect(inspected.logicalBytes).toBe(BigInt(Math.ceil(frames / 4) * 4 * 2448));
    expect(inspected.metadata).toHaveLength(1);
    expect(inspected.metadata[0].tag).toBe(CDROM_TRACK_METADATA2_TAG);
    expect(inspected.metadata[0].payload.toString("ascii")).toBe(
      `TRACK:1 TYPE:${mode} SUBTYPE:NONE FRAMES:${frames} PREGAP:0 PGTYPE:MODE1 PGSUB:NONE POSTGAP:0\0`,
    );

    // Every 2352-byte sector matches identically and its 96-byte subcode is zeroed.
    const zeroSub = Buffer.alloc(96);
    for (let f = 0; f < frames; f++) {
      const unit = inspected.logicalData.subarray(f * 2448, (f + 1) * 2448);
      expect(unit.subarray(0, 2352).equals(rawCd.subarray(f * 2352, (f + 1) * 2352))).toBe(true);
      expect(unit.subarray(2352, 2448).equals(zeroSub)).toBe(true);
    }
  },
);

it("encodes and decodes CHD v5 maps cleanly with >4 GiB 48-bit BigInt offsets and RLE runs", () => {
  const probe = Buffer.alloc(6);
  const largeOffset = 0x1_8000_1234n; // > 6 GiB (exceeds 32-bit unsigned max)
  writeUInt48BE(probe, 0, largeOffset);
  expect(readUInt48BE(probe, 0)).toBe(largeOffset);

  const hunkCount = 40;
  const hunkBytes = 16384;
  const compTypes = new Uint8Array(hunkCount);
  const lengthsOrRefs = new Uint32Array(hunkCount);
  const crcs = new Uint16Array(hunkCount);

  // Hunk 0..24: 25 consecutive COMPRESSION_TYPE_0 hunks (exercises RLE_LARGE >= 19).
  for (let i = 0; i < 25; i++) {
    compTypes[i] = COMPRESSION_TYPE_0;
    lengthsOrRefs[i] = 4096 + i * 17;
    crcs[i] = (0x1000 + i * 257) & 0xffff;
  }
  // Hunk 25..29: 5 consecutive COMPRESSION_NONE hunks (exercises RLE_SMALL 3..18).
  for (let i = 25; i < 30; i++) {
    compTypes[i] = COMPRESSION_NONE;
    lengthsOrRefs[i] = 0;
    crcs[i] = (0x5000 + i) & 0xffff;
  }
  // Hunk 30..39: SELF refs exercising SELF, SELF_0, SELF_1, and non-contiguous SELF.
  const selfRefs = [0, 0, 1, 2, 10, 10, 11, 24, 24, 3];
  for (let i = 0; i < selfRefs.length; i++) {
    compTypes[30 + i] = COMPRESSION_SELF;
    lengthsOrRefs[30 + i] = selfRefs[i];
    crcs[30 + i] = 0;
  }

  const encoded = encodeChdV5Map({
    hunkCount,
    hunkBytes,
    firstOffset: largeOffset,
    compTypes,
    lengthsOrRefs,
    crcs,
  });
  const decoded = decodeChdV5Map(encoded.bytes, hunkCount, hunkBytes);
  expect(decoded.firstOffset).toBe(largeOffset);
  expect(decoded.mapCrc).toBe(encoded.mapCrc);
  expect(decoded.entries).toHaveLength(hunkCount);

  let expectedOffset = largeOffset;
  for (let i = 0; i < hunkCount; i++) {
    const entry = decoded.entries[i];
    expect(entry.compression).toBe(compTypes[i]);
    if (compTypes[i] === COMPRESSION_TYPE_0) {
      expect(entry.offset).toBe(expectedOffset);
      expect(entry.length).toBe(lengthsOrRefs[i]);
      expect(entry.crc).toBe(crcs[i]);
      expectedOffset += BigInt(lengthsOrRefs[i]);
    } else if (compTypes[i] === COMPRESSION_NONE) {
      expect(entry.offset).toBe(expectedOffset);
      expect(entry.length).toBe(hunkBytes);
      expect(entry.crc).toBe(crcs[i]);
      expectedOffset += BigInt(hunkBytes);
    } else {
      expect(entry.offset).toBe(BigInt(lengthsOrRefs[i]));
      expect(entry.length).toBe(0);
      expect(entry.crc).toBe(0);
    }
  }
  expect(expectedOffset).toBe(encoded.endOffset);
  expect(expectedOffset > 0xffff_ffffn).toBe(true);
});

it("rejects truncated, corrupt, trailing-garbage, non-gzip, and non-ISO PS2 .gz inputs cleanly", async () => {
  const validIso = makeSyntheticDvdIso(24);
  const validGz = gzipSync(validIso);

  // Truncated mid-stream.
  const midTrunc = await createInput({"broken.gz": validGz.subarray(0, Math.floor(validGz.length / 2))});
  await expect(runNormalization(midTrunc.request, normalizers)).rejects.toThrow("RUNTIME_PS2_GZIP_INVALID");

  // Truncated in gzip 8-byte trailer.
  const tailTrunc = await createInput({"tail.gz": validGz.subarray(0, validGz.length - 4)});
  await expect(runNormalization(tailTrunc.request, normalizers)).rejects.toThrow("RUNTIME_PS2_GZIP_INVALID");

  // Corrupted CRC byte in trailer.
  const badCrcBytes = Buffer.from(validGz);
  badCrcBytes[badCrcBytes.length - 6] ^= 0xff;
  const badCrc = await createInput({"badcrc.gz": badCrcBytes});
  await expect(runNormalization(badCrc.request, normalizers)).rejects.toThrow("RUNTIME_PS2_GZIP_INVALID");

  // Trailing non-gzip garbage.
  const trailing = await createInput({"extra.gz": Buffer.concat([validGz, Buffer.from("GARBAGE")])});
  await expect(runNormalization(trailing.request, normalizers)).rejects.toThrow("RUNTIME_PS2_GZIP_INVALID");

  // Trailing 0x00 bytes (where Node createGunzip terminates cleanly without consuming the tail).
  const zeroByteTail = await createInput({"zero-one.gz": Buffer.concat([validGz, Buffer.from([0x00])])});
  await expect(runNormalization(zeroByteTail.request, normalizers)).rejects.toThrow("RUNTIME_PS2_GZIP_INVALID");

  const zeroGarbage = await createInput({"zero-garbage.gz": Buffer.concat([validGz, Buffer.alloc(1024), Buffer.from("GARBAGE")])});
  await expect(runNormalization(zeroGarbage.request, normalizers)).rejects.toThrow("RUNTIME_PS2_GZIP_INVALID");

  const zeroMember2 = await createInput({"zero-member2.gz": Buffer.concat([validGz, Buffer.alloc(1024), validGz])});
  await expect(runNormalization(zeroMember2.request, normalizers)).rejects.toThrow("RUNTIME_PS2_GZIP_INVALID");

  const largeZeroTail = await createInput({"zero-256k.gz": Buffer.concat([validGz, Buffer.alloc(256 * 1024)])});
  await expect(runNormalization(largeZeroTail.request, normalizers)).rejects.toThrow("RUNTIME_PS2_GZIP_INVALID");

  // Non-gzip bytes with .gz extension.
  const wrongMagic = await createInput({"fake.gz": Buffer.alloc(64, 0x42)});
  await expect(runNormalization(wrongMagic.request, normalizers)).rejects.toThrow("RUNTIME_PS2_GZIP_INVALID");

  // Valid gzip whose payload is not an ISO9660 disc image (missing PVD or bad PVD type / CD sync).
  const nonIso = await createInput({"readme.gz": gzipSync(Buffer.alloc(20 * 2048, 0x20))});
  await expect(runNormalization(nonIso.request, normalizers)).rejects.toThrow("RUNTIME_PS2_GZIP_INVALID");

  const badPvdType = Buffer.from(validIso);
  badPvdType[16 * 2048] = 0x02;
  const badPvd = await createInput({"badpvd.gz": gzipSync(badPvdType)});
  await expect(runNormalization(badPvd.request, normalizers)).rejects.toThrow("RUNTIME_PS2_GZIP_INVALID");

  const badCdSync = makeSyntheticRawCd(20, "MODE2_RAW");
  badCdSync.fill(0x00, 16 * 2352, 16 * 2352 + 12);
  const badSync = await createInput({"badsync.gz": gzipSync(badCdSync)});
  await expect(runNormalization(badSync.request, normalizers)).rejects.toThrow("RUNTIME_PS2_GZIP_INVALID");

  // Valid ISO9660 header but truncated to non-sector-aligned byte length.
  const misaligned = await createInput({"misaligned.gz": gzipSync(validIso.subarray(0, validIso.length - 13))});
  await expect(runNormalization(misaligned.request, normalizers)).rejects.toThrow("RUNTIME_PS2_GZIP_INVALID");

  // Source hash drift detection.
  const drifted = await createInput({"drift.gz": validGz});
  drifted.request.files[0].sha256 = "0".repeat(64);
  await expect(runNormalization(drifted.request, normalizers)).rejects.toThrow("RUNTIME_CONTENT_CHANGED");
});

it("passes through non-.gz PS2 discs, multi-file inputs, and other platforms untouched", async () => {
  const iso = makeSyntheticDvdIso(20);
  const gz = gzipSync(iso);

  for (const name of ["disc.chd", "disc.iso", "disc.cso", "disc.zso", "disc.bin"]) {
    const fixture = await createInput({[name]: iso});
    const res = await runNormalization(fixture.request, normalizers);
    expect(res.normalization).toBeUndefined();
    expect(res.files).toEqual(fixture.request.files);
  }

  // Other platforms (e.g. Atari ST with .gz) are completely untouched.
  const otherPlatform = await createInput({"floppy.st.gz": gz}, "atarist");
  const otherRes = await runNormalization(otherPlatform.request, normalizers);
  expect(otherRes.normalization).toBeUndefined();
  expect(otherRes.files).toEqual(otherPlatform.request.files);

  // Multi-file PS2 input is left untouched.
  const multi = await createInput({"disc.gz": gz, "notes.txt": Buffer.from("readme")});
  const multiRes = await runNormalization(multi.request, normalizers);
  expect(multiRes.normalization).toBeUndefined();
  expect(multiRes.files).toEqual(multi.request.files);
});

it("handles gzip-magic PS2 files without .gz extension, multi-member gzip streams, and non-zero locator offsets", async () => {
  const iso = makeSyntheticDvdIso(20);
  const multiMemberGz = Buffer.concat([
    gzipSync(iso.subarray(0, 10 * 2048)),
    gzipSync(iso.subarray(10 * 2048)),
  ]);
  const root = await mkdtemp(join(tmpdir(), "ps2-gzip-offset-"));
  roots.push(root);
  const outputRoot = join(root, "output");
  await mkdir(outputRoot);
  const containerPath = join(root, "container.bin");
  const prefixPad = Buffer.alloc(128, 0xaa);
  const suffixPad = Buffer.alloc(64, 0xbb);
  await writeFile(containerPath, Buffer.concat([prefixPad, multiMemberGz, suffixPad]));

  const result = await runNormalization({
    platformId: "ps2",
    files: [{
      logicalKey: "misnamed.iso",
      name: "misnamed.iso",
      sizeBytes: multiMemberGz.length,
      sha256: sha256(multiMemberGz),
    }],
    locators: {"misnamed.iso": {path: containerPath, offset: prefixPad.length, sizeBytes: multiMemberGz.length}},
    outputRoot,
  }, normalizers);

  expect(result.files).toHaveLength(1);
  expect(result.files[0].logicalKey).toBe("misnamed.chd");
  const inspected = await inspectChdV5File(result.files[0].path!);
  expect(inspected.logicalData.equals(iso)).toBe(true);
});

it("normalizes via Worker thread and integrates cleanly with configureRuntime + prepareRuntime for both pcsx2 and play", async () => {
  const iso = makeSyntheticDvdIso(34);
  const gz = gzipSync(iso);
  const {request} = await createInput({"Shadow (USA).gz": gz}, "ps2", false);

  const normalized = await normalizeContent(request);
  expect(normalized.normalization?.plugins[0].id).toBe("ps2-gzip-chd");
  expect(normalized.files).toHaveLength(1);
  const chd = normalized.files[0];
  expect(chd.logicalKey).toBe("Shadow (USA).chd");

  const runtimeFiles = normalized.files.map(({logicalKey, name, sizeBytes, sha256: digest}) => ({
    logicalKey, name, sizeBytes, sha256: digest,
  }));
  const fingerprint = "c".repeat(64);
  const fingerprints = {"retrom-runtime/pcsx2-ps2": fingerprint, "retrom-runtime/play-ps2": fingerprint};

  // Both PCSX2 and Play! accept the normalized .chd file seamlessly.
  const dualDir = {platformId: "ps2", defaultCoreId: "pcsx2", allowedCoreIds: ["pcsx2", "play"]};
  const dualConfig = configureRuntime({platformId: "ps2", coreIds: dualDir.allowedCoreIds, files: runtimeFiles});
  expect(dualConfig.content).toEqual({kind: "SINGLE_FILE", entryFile: "Shadow (USA).chd"});

  const pcsx2Prepared = prepareRuntime({
    directory: dualDir,
    config: dualConfig,
    files: runtimeFiles,
    coreId: "pcsx2",
    fingerprints,
  });
  expect(pcsx2Prepared.targetId).toBe("pcsx2-ps2");
  expect(pcsx2Prepared.romHash).toBe(chd.sha256);
  expect(pcsx2Prepared.resources[0]).toMatchObject({role: "game", kind: "SEEKABLE_BLOB", files: ["Shadow (USA).chd"]});

  const playDir = {platformId: "ps2", defaultCoreId: "play", allowedCoreIds: ["play"]};
  const playConfig = configureRuntime({platformId: "ps2", coreIds: ["play"], files: runtimeFiles});
  const playPrepared = prepareRuntime({
    directory: playDir,
    config: playConfig,
    files: runtimeFiles,
    coreId: "play",
    fingerprints,
  });
  expect(playPrepared.targetId).toBe("play-ps2");
  expect(playPrepared.romHash).toBe(chd.sha256);
  expect(playPrepared.resources[0]).toMatchObject({role: "game", kind: "SEEKABLE_BLOB", files: ["Shadow (USA).chd"]});
});
