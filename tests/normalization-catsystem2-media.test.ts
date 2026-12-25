import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {describe, expect, it} from "vitest";
import {
  CATSYSTEM2_MEDIA_DIR,
  CATSYSTEM2_MEDIA_KIND,
  CATSYSTEM2_MEDIA_MANIFEST,
  catsystem2Media,
} from "../scripts/normalization/catsystem2-media.mjs";
import {
  decryptKifFilename,
  kifFirstUint32,
  kifHash,
  makeCatSystem2Blowfish,
  readCatSystem2VCode2FromBytes,
} from "../scripts/normalization/catsystem2-kif.mjs";
import {runNormalization} from "../scripts/normalization/pipeline.mjs";
import {normalizers} from "../scripts/normalization/registry.mjs";
import {preparedMovies} from "../src/catsystem2/media.js";
import {configureRuntime, prepareRuntime, projectLaunchOptions} from "../src/runtime/index.js";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

// Minimal Blowfish ECB encryptor matching StartupBlowfish for generating authentic test fixtures.
function makeBlowfishEncryptor(keyBytes: Uint8Array): (plain: Buffer) => Buffer {
  // Derive P & S tables by decrypting known blocks? Even simpler: standard Pi constants via makeCatSystem2Blowfish test roundtrip.
  // Use the exact Blowfish key schedule from Schneier's Pi table (extracted via known zero-key decrypt not possible; build directly from Pi hex).
  // Instead, import the Pi words by constructing from the public decimal-hex digits in a compact helper.
  const decrypt = makeCatSystem2Blowfish(keyBytes)!;
  // Invert 1-block ECB? No, we need actual Blowfish encrypt! Compute Pi hex digits via BBP or store compactly?
  // Even cleaner: compute Blowfish initial P/S from the first 1042 hex-32 words of fractional pi using BigInt Chudnovsky?
  // Wait: pi fractional digits take 25 lines with BigInt spigot/Machin formula (16*atan(1/5) - 4*atan(1/239))!
  const scale = 1n << (4168n * 8n + 128n);
  const atanInv = (inv: bigint): bigint => {
    const inv2 = inv * inv;
    let term = scale / inv;
    let sum = term;
    for (let k = 1n; term !== 0n; k++) {
      term /= inv2;
      const delta = term / (2n * k + 1n);
      sum = k % 2n === 1n ? sum - delta : sum + delta;
    }
    return sum;
  };
  const piScaled = (16n * atanInv(5n) - 4n * atanInv(239n)) - (3n * scale);
  const piFrac = piScaled >> 128n;
  const piHex = piFrac.toString(16).padStart(4168 * 2, "0");
  const P = new Uint32Array(18);
  const S = Array.from({length: 4}, () => new Uint32Array(256));
  for (let i = 0; i < 18; i++) {P[i] = Number.parseInt(piHex.slice(i * 8, i * 8 + 8), 16) >>> 0;}
  for (let b = 0; b < 4; b++) {
    for (let i = 0; i < 256; i++) {
      const at = (18 + b * 256 + i) * 8;
      S[b]![i] = Number.parseInt(piHex.slice(at, at + 8), 16) >>> 0;
    }
  }
  let k = 0;
  for (let i = 0; i < 18; i++) {
    let w = 0;
    for (let j = 0; j < 4; j++) {w = ((w << 8) | keyBytes[k]!) >>> 0; k = (k + 1) % keyBytes.length;}
    P[i] = (P[i]! ^ w) >>> 0;
  }
  const f = (x: number) => ((((S[0]![x >>> 24]! + S[1]![(x >>> 16) & 255]!) >>> 0) ^ S[2]![(x >>> 8) & 255]!) + S[3]![x & 255]!) >>> 0;
  const encPair = (xl: number, xr: number): [number, number] => {
    for (let i = 0; i < 16; i++) {xl = (xl ^ P[i]!) >>> 0; xr = (xr ^ f(xl)) >>> 0; [xl, xr] = [xr, xl];}
    return [(xr ^ P[17]!) >>> 0, (xl ^ P[16]!) >>> 0];
  };
  let xl = 0, xr = 0;
  for (let i = 0; i < 18; i += 2) {[xl, xr] = encPair(xl, xr); P[i] = xl; P[i + 1] = xr;}
  for (let b = 0; b < 4; b++) {
    for (let i = 0; i < 256; i += 2) {[xl, xr] = encPair(xl, xr); S[b]![i] = xl; S[b]![i + 1] = xr;}
  }
  const encrypt = (plain: Buffer): Buffer => {
    const out = Buffer.alloc(plain.length);
    for (let at = 0; at + 8 <= plain.length; at += 8) {
      const [cl, cr] = encPair(plain.readUInt32LE(at), plain.readUInt32LE(at + 4));
      out.writeUInt32LE(cl, at);
      out.writeUInt32LE(cr, at + 4);
    }
    return out;
  };
  const probe = Buffer.from("01234567", "ascii");
  if (!decrypt(encrypt(probe)).equals(probe)) {throw new Error("Fixture Blowfish self-check failed");}
  return encrypt;
}

function buildPeWithResources(resources: Array<{type: string; name: string; data: Buffer}>): Buffer {
  const peOff = 0x80;
  const optSize = 224;
  const secOff = peOff + 24 + optSize;
  const rsrcRva = 0x1000;
  const rsrcRaw = 0x400;

  const byType = new Map<string, Array<{name: string; data: Buffer}>>();
  for (const r of resources) {
    const list = byType.get(r.type) ?? [];
    list.push({name: r.name, data: r.data});
    byType.set(r.type, list);
  }
  const typeList = [...byType.entries()];

  const buf = Buffer.alloc(0x8000);
  let cursor = 0;
  const alloc = (len: number) => {
    const at = cursor;
    cursor = (cursor + len + 3) & ~3;
    return at;
  };
  const writeStr = (text: string) => {
    const u16 = Buffer.from(text, "utf16le");
    const at = alloc(2 + u16.length);
    buf.writeUInt16LE(text.length, at);
    u16.copy(buf, at + 2);
    return at;
  };

  const rootDir = alloc(16 + typeList.length * 8);
  buf.writeUInt16LE(typeList.length, rootDir + 12);
  typeList.forEach(([type, items], ti) => {
    const nameDir = alloc(16 + items.length * 8);
    buf.writeUInt16LE(items.length, nameDir + 12);
    buf.writeUInt32LE((0x80000000 | writeStr(type)) >>> 0, rootDir + 16 + ti * 8);
    buf.writeUInt32LE((0x80000000 | nameDir) >>> 0, rootDir + 16 + ti * 8 + 4);
    items.forEach((item, ni) => {
      const langDir = alloc(16 + 8);
      buf.writeUInt16LE(1, langDir + 14);
      const dataEntry = alloc(16);
      const rawAt = alloc(item.data.length);
      item.data.copy(buf, rawAt);
      buf.writeUInt32LE(rsrcRva + rawAt, dataEntry);
      buf.writeUInt32LE(item.data.length, dataEntry + 4);
      buf.writeUInt32LE(0x411, langDir + 16);
      buf.writeUInt32LE(dataEntry, langDir + 20);
      buf.writeUInt32LE((0x80000000 | writeStr(item.name)) >>> 0, nameDir + 16 + ni * 8);
      buf.writeUInt32LE((0x80000000 | langDir) >>> 0, nameDir + 16 + ni * 8 + 4);
    });
  });

  const rsrcBytes = buf.subarray(0, cursor);
  const image = Buffer.alloc(rsrcRaw + rsrcBytes.length);
  image.write("MZ", 0, "ascii");
  image.writeUInt32LE(peOff, 0x3c);
  image.write("PE\0\0", peOff, "latin1");
  image.writeUInt16LE(1, peOff + 6);
  image.writeUInt16LE(optSize, peOff + 20);
  image.writeUInt16LE(0x10b, peOff + 24);
  image.writeUInt32LE(rsrcRva, peOff + 24 + 96 + 16);
  image.writeUInt32LE(rsrcBytes.length, peOff + 24 + 96 + 20);
  image.write(".rsrc", secOff, "ascii");
  image.writeUInt32LE(rsrcBytes.length, secOff + 8);
  image.writeUInt32LE(rsrcRva, secOff + 12);
  image.writeUInt32LE(rsrcBytes.length, secOff + 16);
  image.writeUInt32LE(rsrcRaw, secOff + 20);
  rsrcBytes.copy(image, rsrcRaw);
  return image;
}

function buildCatSystem2Exe(vcode2: string, keyCode?: string): Buffer {
  const effectiveKey = Buffer.from(keyCode ?? "open_cs2", "ascii");
  const enc = makeBlowfishEncryptor(effectiveKey);
  const raw = Buffer.from(`${vcode2}\0`, "ascii");
  const padded = Buffer.alloc((raw.length + 7) & ~7);
  raw.copy(padded);
  const resources: Array<{type: string; name: string; data: Buffer}> = [
    {type: "V_CODE2", name: "DATA", data: enc(padded)},
  ];
  if (keyCode !== undefined) {
    const kbuf = Buffer.from(`${keyCode}\0`, "ascii");
    for (let i = 0; i < kbuf.length; i++) {kbuf[i] = kbuf[i]! ^ 0xcd;}
    resources.push({type: "KEY_CODE", name: "KEY", data: kbuf});
  }
  return buildPeWithResources(resources);
}

function encryptKifNameBytes(raw: Buffer, v2Hash: number, index: number): Buffer {
  const alpha = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const k = kifFirstUint32((v2Hash + index) >>> 0);
  const baseShift = ((k >>> 24) + ((k >>> 16) & 0xff) + ((k >>> 8) & 0xff) + (k & 0xff)) & 0xff;
  const out = Buffer.alloc(raw.length);
  for (let j = 0; j < raw.length; j++) {
    const c = raw[j]!;
    const p = c >= 0x61 && c <= 0x7a ? c - 0x61 : c >= 0x41 && c <= 0x5a ? c - 0x41 + 26 : -1;
    out[j] = p >= 0 ? alpha.charCodeAt((((51 - ((baseShift + j) % 52) - p) % 52) + 52) % 52) : c;
  }
  return out;
}

function buildKifArchive(
  entries: Array<{name: string; rawName?: Buffer; data: Buffer}>,
  options?: {stride?: 72 | 40; vcode2?: string; seed?: number},
): Buffer {
  const stride = options?.stride ?? 72;
  const nameBytes = stride - 8;
  const encrypted = Boolean(options?.vcode2);
  const totalCount = entries.length + (encrypted ? 1 : 0);
  const headerLen = 8 + totalCount * stride;
  const table = Buffer.alloc(headerLen);
  table.write("KIF\0", 0, "latin1");
  table.writeUInt32LE(totalCount, 4);

  const payloads: Buffer[] = [];
  let offset = headerLen;
  if (encrypted) {
    const v2Hash = kifHash(Buffer.from(options!.vcode2!, "ascii"));
    const seed = options?.seed ?? 0x13579bdf;
    const keyBuf = Buffer.alloc(4);
    keyBuf.writeUInt32LE(kifFirstUint32(seed), 0);
    const enc = makeBlowfishEncryptor(keyBuf);
    table.write("__key__.dat", 8, "ascii");
    table.writeUInt32LE(0, 8 + nameBytes);
    table.writeUInt32LE(seed, 8 + nameBytes + 4);

    entries.forEach((entry, idx) => {
      const i = idx + 1;
      const at = 8 + i * stride;
      const rawName = entry.rawName ?? Buffer.from(entry.name, "ascii");
      const encName = encryptKifNameBytes(rawName, v2Hash, i);
      encName.copy(table, at, 0, Math.min(nameBytes - 1, encName.length));
      const pair = Buffer.alloc(8);
      pair.writeUInt32LE(offset, 0);
      pair.writeUInt32LE(entry.data.length, 4);
      const encPair = enc(pair);
      table.writeUInt32LE((encPair.readUInt32LE(0) - i) >>> 0, at + nameBytes);
      table.writeUInt32LE(encPair.readUInt32LE(4), at + nameBytes + 4);

      const encLen = entry.data.length & ~7;
      const encPayload = encLen > 0
        ? Buffer.concat([enc(entry.data.subarray(0, encLen)), entry.data.subarray(encLen)])
        : Buffer.from(entry.data);
      payloads.push(encPayload);
      offset += encPayload.length;
    });
  } else {
    entries.forEach((entry, i) => {
      const at = 8 + i * stride;
      table.write(entry.name, at, Math.min(nameBytes - 1, entry.name.length), "latin1");
      table.writeUInt32LE(offset, at + nameBytes);
      table.writeUInt32LE(entry.data.length, at + nameBytes + 4);
      payloads.push(entry.data);
      offset += entry.data.length;
    });
  }
  return Buffer.concat([table, ...payloads]);
}

function generateSampleVideos(dir: string): {mpgAudio: Buffer; wmvSilent: Buffer; aviSilent: Buffer; webmNative: Buffer} {
  const mpgPath = join(dir, "sample.mpg");
  const wmvPath = join(dir, "sample.wmv");
  const aviPath = join(dir, "sample.avi");
  const webmPath = join(dir, "sample.webm");
  execFileSync("ffmpeg", [
    "-nostdin", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "color=c=blue:s=96x64:d=0.3:r=25",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=0.3",
    "-shortest", "-c:v", "mpeg1video", "-c:a", "mp2", "-f", "mpeg", mpgPath,
  ]);
  execFileSync("ffmpeg", [
    "-nostdin", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "color=c=red:s=64x62:d=0.3:r=10",
    "-c:v", "wmv2", "-an", "-f", "asf", wmvPath,
  ]);
  execFileSync("ffmpeg", [
    "-nostdin", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "color=c=green:s=80x60:d=0.3:r=10",
    "-c:v", "mpeg4", "-an", "-f", "avi", aviPath,
  ]);
  execFileSync("ffmpeg", [
    "-nostdin", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "color=c=yellow:s=64x48:d=0.2:r=10",
    "-c:v", "libvpx", "-an", "-f", "webm", webmPath,
  ]);
  return {
    mpgAudio: execFileSync("cat", [mpgPath]),
    wmvSilent: execFileSync("cat", [wmvPath]),
    aviSilent: execFileSync("cat", [aviPath]),
    webmNative: execFileSync("cat", [webmPath]),
  };
}

describe("catsystem2-media normalization plugin", () => {
  it("is registered for catsystem2 platform in launch phase so resource-phase overlays are visible", () => {
    expect(normalizers.some(plugin => plugin.id === "catsystem2-media" && plugin.platforms.includes("catsystem2"))).toBe(true);
    expect(catsystem2Media.phase).toBe("launch");
  });

  it("extracts V_CODE2 from PE resources with default open_cs2, short KEY_CODE, and >56-byte KEY_CODE up to 511 bytes", () => {
    const exeDefault = buildCatSystem2Exe("CS2-TEST-CODE");
    expect(Buffer.from(readCatSystem2VCode2FromBytes(exeDefault)!).toString("ascii")).toBe("CS2-TEST-CODE");
    const exeCustom = buildCatSystem2Exe("CUSTOM-KEY-V2", "my_secret_key");
    expect(Buffer.from(readCatSystem2VCode2FromBytes(exeCustom)!).toString("ascii")).toBe("CUSTOM-KEY-V2");
    const longKey = "K".repeat(72);
    const exeLongKey = buildCatSystem2Exe("LONG-KEY-V2", longKey);
    expect(Buffer.from(readCatSystem2VCode2FromBytes(exeLongKey)!).toString("ascii")).toBe("LONG-KEY-V2");
  });

  it("skips games with only native webm/mp4, non-KIF .int stubs, or .fwp installers", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-cs2-media-skip-"));
    try {
      const sampleDir = join(work, "samples");
      await mkdir(sampleDir, {recursive: true});
      const {webmNative} = generateSampleVideos(sampleDir);
      const exe = buildCatSystem2Exe("CS2-SKIP");
      const plainKif = buildKifArchive([{name: "op.webm", data: webmNative}, {name: "startup.xml", data: Buffer.from("<xml/>")}]);
      const fakeInt = Buffer.from("NOT-A-KIF-HEADER");
      const filesMap: Record<string, Buffer> = {
        "game.exe": exe,
        "movie.int": plainKif,
        "stub.int": fakeInt,
        "movie/native.webm": webmNative,
      };
      const files = [];
      const locators: Record<string, {path: string; offset: number; sizeBytes: number}> = {};
      for (const [key, data] of Object.entries(filesMap)) {
        const disk = join(work, "src", key);
        await mkdir(join(disk, ".."), {recursive: true});
        await writeFile(disk, data);
        files.push({logicalKey: key, name: key, sizeBytes: data.length, sha256: sha256(data)});
        locators[key] = {path: disk, offset: 0, sizeBytes: data.length};
      }
      const res = await runNormalization({platformId: "catsystem2", files, locators, outputRoot: join(work, "out")}, normalizers);
      expect(res.normalization).toBeUndefined();
      expect(res.files.some(f => f.logicalKey.includes(".retrom/"))).toBe(false);
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  }, 30000);

  it("transcodes encrypted 72-byte KIF, plain 40-byte KIF, and loose videos alongside UIF patch, feeds preparedMovies, and fails closed on corruption", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-cs2-media-full-"));
    try {
      const sampleDir = join(work, "samples");
      await mkdir(sampleDir, {recursive: true});
      const {mpgAudio, wmvSilent, aviSilent, webmNative} = generateSampleVideos(sampleDir);
      // Append 3 trailing bytes to MPEG-PS to exercise odd (size % 8 !== 0) plaintext tail handling in encrypted KIF.
      const mpgOdd = Buffer.concat([mpgAudio, Buffer.from([0x00, 0x00, 0x00])]);
      const vcode2 = "CS2-ENC-99";
      const exe = buildCatSystem2Exe(vcode2, "custom_key_42");
      const encMovieInt = buildKifArchive([{name: "op.mpg", data: mpgOdd}], {stride: 72, vcode2, seed: 0x2468ace0});
      const plain40Int = buildKifArchive([{name: "logo.wmv", data: wmvSilent}], {stride: 40});
      const uifConfig = Buffer.from(JSON.stringify({
        character_substitution: {enable: true, source_characters: "堯這", target_characters: "啊这"},
      }), "utf8");
      const prefix = "MyCS2Game/";
      const filesMap: Record<string, Buffer> = {
        [`${prefix}game.exe`]: exe,
        [`${prefix}movie.int`]: encMovieInt,
        [`${prefix}extra.int`]: plain40Int,
        [`${prefix}movie/intro.avi`]: aviSilent,
        [`${prefix}movie/keep.webm`]: webmNative,
        [`${prefix}movie/stub.wmv`]: Buffer.from("not-a-real-wmv-header"),
        [`${prefix}uif_config.json`]: uifConfig,
      };
      const files = [];
      const locators: Record<string, {path: string; offset: number; sizeBytes: number}> = {};
      for (const [key, data] of Object.entries(filesMap)) {
        const disk = join(work, "src", key);
        await mkdir(join(disk, ".."), {recursive: true});
        await writeFile(disk, data);
        files.push({logicalKey: key, name: key, sizeBytes: data.length, sha256: sha256(data)});
        locators[key] = {path: disk, offset: 0, sizeBytes: data.length};
      }

      const res = await runNormalization({platformId: "catsystem2", files, locators, outputRoot: join(work, "out")}, normalizers);
      expect(res.normalization?.plugins.map(p => p.id).sort()).toEqual(["catsystem2-media", "uif-char-sub"]);
      expect(res.files.find(f => f.logicalKey === `${prefix}movie.int`)?.path).toBeUndefined();

      const manifestKey = `${prefix}${CATSYSTEM2_MEDIA_MANIFEST}`;
      const manifestEntry = res.files.find(f => f.logicalKey === manifestKey);
      expect(manifestEntry?.path).toBeTruthy();
      const manifest = JSON.parse(await readFile(manifestEntry!.path!, "utf8"));
      expect(manifest.kind).toBe(CATSYSTEM2_MEDIA_KIND);
      expect(manifest.schemaVersion).toBe(1);
      expect(manifest.sourceIdentity).toMatch(/^[a-f0-9]{64}$/u);
      expect(manifest.records).toHaveLength(3);

      const findBySource = (alias: string) => manifest.records.find((r: {sources: string[]}) => r.sources.includes(alias));
      const opRec = findBySource("movie.int/op.mpg");
      expect(opRec).toMatchObject({
        mime: "video/mp4",
        width: 96,
        height: 64,
        hasAudio: true,
        sourceSize: mpgOdd.length,
        sourceSha256: sha256(mpgOdd),
      });
      expect(opRec.sources).toEqual(expect.arrayContaining(["movie.int/op.mpg", "movie/op.mpg", "op.mpg"]));

      const logoRec = findBySource("extra.int/logo.wmv");
      expect(logoRec).toMatchObject({width: 64, height: 62, hasAudio: false, sourceSize: wmvSilent.length, sourceSha256: sha256(wmvSilent)});
      expect(logoRec.sources).toEqual(expect.arrayContaining(["extra.int/logo.wmv", "extra/logo.wmv", "logo.wmv"]));

      const introRec = findBySource("movie/intro.avi");
      expect(introRec).toMatchObject({width: 80, height: 60, hasAudio: false, sourceSize: aviSilent.length, sourceSha256: sha256(aviSilent)});
      expect(introRec.sources).toEqual(expect.arrayContaining(["movie/intro.avi", "movie.int/intro.avi", "intro.avi"]));

      // Verify runtime prepare includes derived media on BOTH Original and Patched schemes while isolating patches on Original.
      const plainFiles = res.files.map(({logicalKey, name, sizeBytes, sha256: h}) => ({logicalKey, name, sizeBytes, sha256: h}));
      const uifManifestKey = `${prefix}.retrom/launches/uif-char-sub.json`;
      const uifManifestText = await readFile(res.files.find(f => f.logicalKey === uifManifestKey)!.path!, "utf8");
      const evidence = {[uifManifestKey]: {text: uifManifestText}};
      const config = configureRuntime({platformId: "catsystem2", coreIds: ["catsystem2_web"], files: plainFiles, evidence});
      const launches = projectLaunchOptions({files: plainFiles, evidence, configuration: config});
      expect(launches.items.map(i => i.id)).toEqual(["original", `${prefix}.retrom/patches/uif-char-sub`]);

      const originalPlan = prepareRuntime({
        directory: {platformId: "catsystem2", defaultCoreId: "catsystem2_web", allowedCoreIds: ["catsystem2_web"]},
        config: launches.items[0]!.configuration,
        files: plainFiles,
        fingerprints: {"retrom-runtime/catsystem2": "a".repeat(64)},
      });
      expect(originalPlan.resources[0]!.files).toContain(manifestKey);
      expect(originalPlan.resources[0]!.paths?.[manifestKey]).toBe(CATSYSTEM2_MEDIA_MANIFEST);
      expect(originalPlan.resources[0]!.files.some(k => k.includes(".retrom/patches/"))).toBe(false);
      expect(originalPlan.resources[0]!.files.some(k => k.includes(".retrom/launches/"))).toBe(false);

      // Feed generated manifest + MP4 outputs directly into runtime preparedMovies() and verify playback resolution!
      const mountedMap = new Map<string, {size: number; sha256: string; read: (o: number, c: number) => Promise<Uint8Array>; movieBlob: (m: string) => Promise<{blob: Blob; release: () => void}>}>();
      for (const f of res.files) {
        if (!f.logicalKey.startsWith(`${prefix}${CATSYSTEM2_MEDIA_DIR}`) || !f.path) {continue;}
        const rel = f.logicalKey.slice(prefix.length);
        const bytes = new Uint8Array(await readFile(f.path));
        mountedMap.set(rel, {
          size: bytes.length,
          sha256: f.sha256,
          read: async (o, c) => bytes.subarray(o, o + c),
          movieBlob: async mime => ({blob: new Blob([bytes], {type: mime}), release: () => {}}),
        });
      }
      const resolver = await preparedMovies(mountedMap);
      expect(resolver).toBeTypeOf("function");
      const decryptedHit = {
        file: {size: mpgOdd.length, read: async (o: number, c: number) => new Uint8Array(mpgOdd.subarray(o, o + c))},
        offset: 0,
        size: mpgOdd.length,
      };
      const resolved = await resolver!("movie/op.mpg", decryptedHit, null, () => "probably");
      expect(resolved?.blob.type).toBe("video/mp4");
      const mp4Bytes = Buffer.from(await resolved!.blob.arrayBuffer());
      expect(mp4Bytes.subarray(4, 8).toString("ascii")).toBe("ftyp");
      expect(sha256(mp4Bytes)).toBe(opRec.sha256);

      // Idempotent second run is a no-op
      const locators2 = {
        ...locators,
        ...Object.fromEntries(res.files.filter(f => f.path).map(f => [f.logicalKey, {path: f.path!, offset: 0, sizeBytes: f.sizeBytes}])),
      };
      const second = await runNormalization({
        platformId: "catsystem2",
        files: plainFiles,
        locators: locators2,
        outputRoot: join(work, "out2"),
      }, normalizers);
      expect(second.normalization).toBeUndefined();

      // Fail closed on orphan file under .retrom/media/catsystem2/
      const orphanPath = join(work, "orphan.mp4");
      const orphanBytes = Buffer.from("orphan");
      await writeFile(orphanPath, orphanBytes);
      const orphanKey = `${prefix}${CATSYSTEM2_MEDIA_DIR}orphan.mp4`;
      await expect(runNormalization({
        platformId: "catsystem2",
        files: [...plainFiles, {logicalKey: orphanKey, name: orphanKey, sizeBytes: orphanBytes.length, sha256: sha256(orphanBytes)}],
        locators: {...locators2, [orphanKey]: {path: orphanPath, offset: 0, sizeBytes: orphanBytes.length}},
        outputRoot: join(work, "out3"),
      }, normalizers)).rejects.toThrow("RUNTIME_NORMALIZATION_CONFLICT");
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  }, 45000);

  it("handles split-root setup/movie.int, startup.xml <INT> mounts, and identical duplicate clips across archives", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-cs2-media-split-"));
    try {
      const sampleDir = join(work, "samples");
      await mkdir(sampleDir, {recursive: true});
      const {mpgAudio, aviSilent} = generateSampleVideos(sampleDir);
      const exe = buildCatSystem2Exe("CS2-SPLIT");
      const startupXml = Buffer.from(
        "<?xml version=\"1.0\"?><startup><INT><int00><name>movie</name><int>movpack.int</int><dir>vid</dir></int00></INT></startup>",
        "ascii",
      );
      const movPack = buildKifArchive([{name: "op.mpg", data: mpgAudio}]);
      const patchPack = buildKifArchive([{name: "op.mpg", data: mpgAudio}]);
      const overlayUpdate = buildKifArchive([{name: "op.mpg", data: aviSilent}]);
      const filesMap: Record<string, Buffer> = {
        "game.exe": exe,
        "setup/startup.xml": startupXml,
        "setup/config.int": buildKifArchive([{name: "startup.xml", data: startupXml}]),
        "setup/movpack.int": movPack,
        "setup/patch/movpack.int": patchPack,
        ".retrom/patches/chs/update01.int": overlayUpdate,
      };
      const files = [];
      const locators: Record<string, {path: string; offset: number; sizeBytes: number}> = {};
      for (const [key, data] of Object.entries(filesMap)) {
        const disk = join(work, "src", key);
        await mkdir(join(disk, ".."), {recursive: true});
        await writeFile(disk, data);
        files.push({logicalKey: key, name: key, sizeBytes: data.length, sha256: sha256(data)});
        locators[key] = {path: disk, offset: 0, sizeBytes: data.length};
      }
      const res = await runNormalization({platformId: "catsystem2", files, locators, outputRoot: join(work, "out")}, normalizers);
      expect(res.normalization?.verifiedEntries).toBe(3);
      const manifestEntry = res.files.find(f => f.logicalKey === CATSYSTEM2_MEDIA_MANIFEST)!;
      const manifest = JSON.parse(await readFile(manifestEntry.path!, "utf8"));
      expect(manifest.records).toHaveLength(3);
      const baseRecs = manifest.records.filter((r: {sourceSha256: string}) => r.sourceSha256 === sha256(mpgAudio));
      const overlayRec = manifest.records.find((r: {sourceSha256: string}) => r.sourceSha256 === sha256(aviSilent));
      expect(baseRecs).toHaveLength(2);
      expect(baseRecs[0].sources).toEqual(expect.arrayContaining(["movpack.int/op.mpg", "movpack/op.mpg", "vid/op.mpg", "op.mpg"]));
      expect(baseRecs[0].sha256).toBe(baseRecs[1].sha256);
      expect(overlayRec.sources).toEqual(expect.arrayContaining(["update01.int/op.mpg", "movpack.int/op.mpg", "vid/op.mpg", "op.mpg"]));

      // Verify preparedMovies resolves BOTH base and overlay clips cleanly by mounted source digest.
      const mountedMap = new Map<string, {size: number; sha256: string; read: (o: number, c: number) => Promise<Uint8Array>; movieBlob: (m: string) => Promise<{blob: Blob; release: () => void}>}>();
      for (const f of res.files) {
        if (!f.logicalKey.startsWith(CATSYSTEM2_MEDIA_DIR) || !f.path) {continue;}
        const bytes = new Uint8Array(await readFile(f.path));
        mountedMap.set(f.logicalKey, {
          size: bytes.length,
          sha256: f.sha256,
          read: async (o, c) => bytes.subarray(o, o + c),
          movieBlob: async mime => ({blob: new Blob([bytes], {type: mime}), release: () => {}}),
        });
      }
      const resolver = await preparedMovies(mountedMap);
      const hitBase = {file: {size: mpgAudio.length, read: async (o: number, c: number) => new Uint8Array(mpgAudio.subarray(o, o + c))}, offset: 0, size: mpgAudio.length};
      const hitOverlay = {file: {size: aviSilent.length, read: async (o: number, c: number) => new Uint8Array(aviSilent.subarray(o, o + c))}, offset: 0, size: aviSilent.length};
      const resolvedBase = await resolver!("vid/op.mpg", hitBase, null, () => "probably");
      const resolvedOverlay = await resolver!("vid/op.mpg", hitOverlay, null, () => "probably");
      expect(sha256(Buffer.from(await resolvedBase!.blob.arrayBuffer()))).toBe(baseRecs[0].sha256);
      expect(sha256(Buffer.from(await resolvedOverlay!.blob.arrayBuffer()))).toBe(overlayRec.sha256);
      expect(baseRecs[0].sha256).not.toBe(overlayRec.sha256);
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  }, 45000);

  it("resolves per-layer V_CODE2 independently, transcodes split-root UIF overlay videos, veff/extra archives, Shift_JIS names, audio-first Ogg Theora, and plane-movie streams", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-cs2-media-edge-"));
    try {
      const sampleDir = join(work, "samples");
      await mkdir(sampleDir, {recursive: true});
      const {mpgAudio, wmvSilent, aviSilent} = generateSampleVideos(sampleDir);
      // Audio-first Ogg Theora (.ogv) to verify the 512-byte header probe finds "theora" past the Vorbis BOS page.
      const ogvPath = join(sampleDir, "audio-first.ogv");
      execFileSync("ffmpeg", [
        "-nostdin", "-loglevel", "error", "-y",
        "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=0.3",
        "-f", "lavfi", "-i", "color=c=purple:s=64x48:d=0.3:r=10",
        "-map", "0:a", "-map", "1:v", "-shortest", "-c:v", "libtheora", "-c:a", "libvorbis", ogvPath,
      ]);
      const ogvBytes = execFileSync("cat", [ogvPath]);
      // Leading zero-padded MPEG-PS to verify zero-padding skip in hasLegacyVideoHeader.
      const mpgPadded = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x00]), mpgAudio]);

      const baseVCode = "BASE-V2-KEY";
      const patchVCode = "PATCH-V2-KEY";
      const baseExe = buildCatSystem2Exe(baseVCode);
      const patchExe = buildCatSystem2Exe(patchVCode, "L".repeat(70));
      const startupXml = Buffer.from(
        "<?xml version=\"1.0\"?><startup><INT>" +
          "<int05><name>movie</name><int>movie.int</int><ext>mpg</ext><dir>movie</dir></int05>" +
          "<int18><name>veff</name><int>veff.int</int><ext>avi</ext><dir>veff</dir></int18>" +
          "</INT></startup>",
        "ascii",
      );
      // Shift_JIS bytes for "動画.mpg" = 0x93 0xAE 0x89 0xE6 + ".mpg" (contains high bytes + ASCII trail).
      const sjisMovieRaw = Buffer.from([0x93, 0xae, 0x89, 0xe6, 0x2e, 0x6d, 0x70, 0x67]);
      expect(decryptKifFilename(encryptKifNameBytes(sjisMovieRaw, kifHash(Buffer.from(baseVCode, "ascii")), 1), kifHash(Buffer.from(baseVCode, "ascii")), 1)).toBe("動画.mpg");
      const baseMovieInt = buildKifArchive([{name: "動画.mpg", rawName: sjisMovieRaw, data: mpgPadded}], {vcode2: baseVCode, seed: 0x11112222});
      const extraArchiveInt = buildKifArchive([{name: "ef_slash.ogv", data: ogvBytes}], {vcode2: baseVCode, seed: 0x33334444});
      const patchMovieInt = buildKifArchive([{name: "op_cn.wmv", data: wmvSilent}], {vcode2: patchVCode, seed: 0x55556666});
      const splitUifUpdateInt = buildKifArchive([{name: "uif_op.avi", data: aviSilent}]);
      const uifConfig = Buffer.from(JSON.stringify({
        character_substitution: {enable: true, source_characters: "堯這", target_characters: "啊这"},
      }), "utf8");

      // Split-root layout: setup/cs2.exe defines projectRoot="setup/", while parent holds uif_config.json + update03.int.
      // uif-char-sub (resource phase) copies update03.int into setup/.retrom/patches/uif-char-sub/update03.int,
      // and catsystem2-media (launch phase) then discovers and transcodes BOTH base and UIF/manual overlay archives!
      const filesMap: Record<string, Buffer> = {
        "uif_config.json": uifConfig,
        "update03.int": splitUifUpdateInt,
        "setup/cs2.exe": baseExe,
        "setup/config/startup.xml": startupXml,
        "setup/movie.int": baseMovieInt,
        "setup/cndate05.int": extraArchiveInt,
        "setup/.retrom/patches/zh/cs2_cn.exe": patchExe,
        "setup/.retrom/patches/zh/patch_mov.int": patchMovieInt,
      };
      const files = [];
      const locators: Record<string, {path: string; offset: number; sizeBytes: number}> = {};
      for (const [key, data] of Object.entries(filesMap)) {
        const disk = join(work, "src", key);
        await mkdir(join(disk, ".."), {recursive: true});
        await writeFile(disk, data);
        files.push({logicalKey: key, name: key, sizeBytes: data.length, sha256: sha256(data)});
        locators[key] = {path: disk, offset: 0, sizeBytes: data.length};
      }

      const res = await runNormalization({platformId: "catsystem2", files, locators, outputRoot: join(work, "out")}, normalizers);
      expect(res.normalization?.plugins.map(p => p.id)).toEqual(["uif-char-sub", "catsystem2-media"]);

      const manifestKey = `setup/${CATSYSTEM2_MEDIA_MANIFEST}`;
      const manifestEntry = res.files.find(f => f.logicalKey === manifestKey)!;
      const manifest = JSON.parse(await readFile(manifestEntry.path!, "utf8"));
      expect(manifest.records).toHaveLength(4);

      const bySourceSha = new Map<string, {sources: string[]; sha256: string; hasAudio: boolean}>(
        manifest.records.map((r: {sourceSha256: string; sources: string[]; sha256: string; hasAudio: boolean}) => [r.sourceSha256, r]),
      );
      const baseRec = bySourceSha.get(sha256(mpgPadded))!;
      const extraRec = bySourceSha.get(sha256(ogvBytes))!;
      const patchRec = bySourceSha.get(sha256(wmvSilent))!;
      const uifRec = bySourceSha.get(sha256(aviSilent))!;
      expect(baseRec.sources).toEqual(expect.arrayContaining(["movie.int/動画.mpg", "movie/動画.mpg", "動画.mpg"]));
      expect(extraRec.sources).toEqual(expect.arrayContaining(["cndate05.int/ef_slash.ogv", "movie.int/ef_slash.ogv", "veff.int/ef_slash.ogv", "veff/ef_slash.ogv"]));
      expect(extraRec.hasAudio).toBe(true);
      expect(patchRec.sources).toEqual(expect.arrayContaining(["patch_mov.int/op_cn.wmv", "movie.int/op_cn.wmv", "veff.int/op_cn.wmv"]));
      expect(uifRec.sources).toEqual(expect.arrayContaining(["update03.int/uif_op.avi", "movie.int/uif_op.avi", "veff.int/uif_op.avi"]));

      // Verify NativePlaneMovies (stream callback) AND Shift_JIS hit resolution through preparedMovies!
      const mountedMap = new Map<string, {size: number; sha256: string; read: (o: number, c: number) => Promise<Uint8Array>; movieBlob: (m: string) => Promise<{blob: Blob; release: () => void}>}>();
      for (const f of res.files) {
        if (!f.logicalKey.startsWith(`setup/${CATSYSTEM2_MEDIA_DIR}`) || !f.path) {continue;}
        const rel = f.logicalKey.slice("setup/".length);
        const bytes = new Uint8Array(await readFile(f.path));
        mountedMap.set(rel, {
          size: bytes.length,
          sha256: f.sha256,
          read: async (o, c) => bytes.subarray(o, o + c),
          movieBlob: async mime => ({blob: new Blob([bytes], {type: mime}), release: () => {}}),
        });
      }
      const resolver = (await preparedMovies(mountedMap))!;
      const sjisHit = {
        file: {size: mpgPadded.length, read: async (o: number, c: number) => new Uint8Array(mpgPadded.subarray(o, o + c))},
        offset: 0,
        size: mpgPadded.length,
      };
      const resolvedSjis = await resolver("movie.int/動画.mpg", sjisHit, null, () => "probably");
      expect(sha256(Buffer.from(await resolvedSjis!.blob.arrayBuffer()))).toBe(baseRec.sha256);

      // NativePlaneMovies passes stream={bytes, sha256} with hit=null (even for an arbitrary native alias).
      const resolvedStream = await resolver("veff.int/ef_slash.ogv", null, {bytes: new Uint8Array(ogvBytes), sha256: sha256(ogvBytes)}, () => "probably");
      expect(sha256(Buffer.from(await resolvedStream!.blob.arrayBuffer()))).toBe(extraRec.sha256);
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  }, 45000);
});
