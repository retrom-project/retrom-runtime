import {createHash} from "node:crypto";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {deflateSync} from "node:zlib";
import {describe, expect, it} from "vitest";
import {kirikiriPatchLaunches} from "../src/runtime/kirikiri-patches.js";
import {runNormalization} from "../scripts/normalization/pipeline.mjs";
import {normalizers} from "../scripts/normalization/registry.mjs";

const molebox2 = normalizers.find(plugin => plugin.id === "molebox2")!;
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function testMoleboxKey(seed: Buffer): Uint8Array {
  const out: number[] = [];
  let i = 11;
  for (let count = 0; count < 9; count++) {
    for (let j = 0; j < 4; j++) {out.push(seed[(i + j) % 15]);}
    i = (i + 12) % 15;
    if (i === 12) {return Uint8Array.from(out);}
    out.push(seed[i], seed[i + 1], seed[i + 2]);
    i = (i + 11) % 15;
  }
  throw new Error("unreachable");
}

function lcgXor(buf: Buffer, seed: number, addConst: number) {
  let state = seed >>> 0;
  for (let i = 0; i + 4 <= buf.length; i += 4) {
    state = (Math.imul(state, 0x19660d) + addConst) >>> 0;
    buf.writeUInt32LE((buf.readUInt32LE(i) ^ state) >>> 0, i);
  }
}

function lzssPackLiterals(plain: Buffer): Buffer {
  const out: number[] = [];
  for (let i = 0; i < plain.length; i += 8) {
    const count = Math.min(8, plain.length - i);
    out.push((1 << count) - 1);
    for (let j = 0; j < count; j++) {out.push(plain[i + j]);}
  }
  return Buffer.from(out);
}

function feistelEncrypt(plain: Buffer, pwd16: Buffer, sbox: Buffer): Buffer {
  const key = testMoleboxKey(pwd16);
  const out = Buffer.from(plain);
  for (let at = 0; at + 8 <= out.length; at += 8) {
    const a = Uint8Array.from(out.subarray(at, at + 8));
    for (let j = 0; j < 4; j++) {a[j + 4] ^= sbox[a[j] ^ key[56 + j]];}
    for (let r = 7; r >= 0; r--) {
      const p = r * 7;
      a[0] ^= sbox[a[7] ^ key[p + 6]]; a[3] ^= sbox[a[6] ^ key[p + 5]];
      a[2] ^= sbox[a[5] ^ a[4]]; a[1] ^= sbox[a[4] ^ key[p + 4]];
      a[7] ^= sbox[a[3] ^ key[p + 3]]; a[6] ^= sbox[a[2] ^ key[p + 2]];
      a[5] ^= sbox[a[1] ^ key[p + 1]]; a[4] ^= sbox[a[0] ^ key[p]];
    }
    out.set(a, at);
  }
  return out;
}

function ideaMul(a: number, b: number): number {
  const x = (a & 0xffff) || 0x10000, y = (b & 0xffff) || 0x10000;
  const prod = Number((BigInt(x) * BigInt(y)) % 65537n);
  return prod === 0x10000 ? 0 : prod;
}

function ideaEncrypt(plain: Buffer, key16: Buffer): Buffer {
  const ek = new Uint16Array(52);
  for (let i = 0; i < 8; i++) {ek[i] = key16.readUInt16BE(i * 2);}
  for (let i = 8; i < 52; i++) {
    const base = (i - 8) & ~7, j = i & 7;
    ek[i] = ((ek[base + ((j + 1) & 7)] << 9) | (ek[base + ((j + 2) & 7)] >>> 7)) & 0xffff;
  }
  const out = Buffer.from(plain);
  for (let off = 0; off + 8 <= out.length; off += 8) {
    let x1 = out.readUInt16BE(off), x2 = out.readUInt16BE(off + 2);
    let x3 = out.readUInt16BE(off + 4), x4 = out.readUInt16BE(off + 6), k = 0;
    for (let r = 0; r < 8; r++) {
      x1 = ideaMul(x1, ek[k++]); x2 = (x2 + ek[k++]) & 0xffff;
      x3 = (x3 + ek[k++]) & 0xffff; x4 = ideaMul(x4, ek[k++]);
      let t0 = ideaMul(x1 ^ x3, ek[k++]);
      const t1 = ideaMul(((x2 ^ x4) + t0) & 0xffff, ek[k++]);
      t0 = (t0 + t1) & 0xffff;
      x1 ^= t1; x4 ^= t0; t0 ^= x2; x2 = x3 ^ t1; x3 = t0;
    }
    out.writeUInt16BE(ideaMul(x1, ek[48]), off);
    out.writeUInt16BE((x3 + ek[49]) & 0xffff, off + 2);
    out.writeUInt16BE((x2 + ek[50]) & 0xffff, off + 4);
    out.writeUInt16BE(ideaMul(x4, ek[51]), off + 6);
  }
  return out;
}

function buildMolebox2Package(
  entries: Array<{name: string; bytes: Buffer; flags: number; compress?: boolean}>,
  encrypt: (b: Buffer) => Buffer,
  xorByte: number,
  prefixBytes: Buffer = Buffer.alloc(0),
): Buffer {
  const parts: Buffer[] = [prefixBytes];
  let cursor = prefixBytes.length;
  const meta: Array<{name: string; dataOffset: number; size: number; flags: number}> = [];
  for (const entry of entries) {
    const raw: Buffer = entry.compress ? deflateSync(entry.bytes) : Buffer.from(entry.bytes);
    let stored: Buffer = raw;
    if ((entry.flags & 1) && (entry.flags & 0x30) === 0x10) {
      stored = Buffer.from(raw.map(b => b ^ xorByte));
    } else if ((entry.flags & 1) && (entry.flags & 0x30) === 0x30) {
      stored = encrypt(raw);
    }
    const table = Buffer.alloc(4);
    table.writeUInt32LE(((entry.compress ? 0 : 0x80000000) | stored.length) >>> 0, 0);
    parts.push(table, stored);
    const dataOffset = cursor + 4;
    cursor += 4 + stored.length;
    meta.push({name: entry.name, dataOffset, size: entry.bytes.length, flags: entry.flags});
  }
  const namesBuf = Buffer.concat(meta.map(m => Buffer.from(m.name + "\0", "utf8")));
  const records = Buffer.alloc(meta.length * 16);
  let namePos = 0;
  for (let i = 0; i < meta.length; i++) {
    records.writeUInt32LE(namePos, i * 16);
    records.writeUInt32LE(meta[i].dataOffset, i * 16 + 4);
    records.writeUInt32LE(meta[i].size, i * 16 + 8);
    records.writeUInt32LE(meta[i].flags, i * 16 + 12);
    namePos += Buffer.byteLength(meta[i].name, "utf8") + 1;
  }
  const dirUnaligned = Buffer.concat([namesBuf, records]);
  const dirLen = (dirUnaligned.length + 7) & ~7;
  const dirPlain = Buffer.alloc(dirLen);
  dirUnaligned.copy(dirPlain);
  const dirOffset = cursor;
  const dirEnc = encrypt(dirPlain);
  const totalSize = dirOffset + dirEnc.length + 44;
  const footer = Buffer.alloc(44);
  footer.writeUInt32LE(dirLen, 0);
  footer.writeUInt32LE(dirLen, 4);
  footer.writeUInt32LE(dirOffset, 8);
  footer.writeUInt32LE(namesBuf.length, 12);
  footer.writeUInt32LE(meta.length, 16);
  footer.writeUInt32LE(totalSize, 20);
  createHash("md5").update(dirPlain).digest().copy(footer, 24);
  footer.writeUInt32LE(0xcafebabe, 40);
  parts.push(dirEnc, footer);
  return Buffer.concat(parts);
}

function buildMolebox2Exe(opts: {
  mode: "feistel" | "idea";
  pwd16: Buffer;
  xorByte: number;
  packageName: string;
  externalMask?: string;
  sbox?: Buffer;
}): Buffer {
  const imageBase = 0x400000, secVa = 0x1000, secRaw = 0x200;
  const sboxOffset = 0x40;
  const sboxVa = imageBase + secVa + sboxOffset;
  const stubOffset = 0x200;
  const hdrOffset = stubOffset + 0x5f;
  const hdrVa = imageBase + secVa + hdrOffset;

  const stage = Buffer.alloc(0x300, 0x90);
  stage[0x1c] = opts.xorByte;
  const cfg = Buffer.alloc(512);
  cfg.writeUInt32LE(0xf3, 0);
  opts.pwd16.copy(cfg, 0x20);
  Buffer.from(opts.packageName, "utf8").copy(cfg, 0x30);
  if (opts.externalMask) {Buffer.from(opts.externalMask, "utf8").copy(cfg, 0x71);}
  lcgXor(cfg, (hdrVa + 0x32) >>> 0, 0x3c6ef35f);
  cfg.copy(stage, 0x32);

  if (opts.mode === "feistel") {
    for (let i = 0; i < 10; i++) {
      const at = 0x250 + i * 6;
      stage[at] = 0x8a; stage[at + 1] = 0x92;
      stage.writeUInt32LE(sboxVa, at + 2);
    }
  }

  const packed = lzssPackLiterals(stage);
  const startVa = (hdrVa + 12) & ~3, skip = (hdrVa + 12) - startVa;
  const encArea = Buffer.alloc(((skip + packed.length + 3) & ~3));
  packed.copy(encArea, skip);
  lcgXor(encArea, hdrVa, 0x3c6ef375);

  const secSize = ((hdrOffset + 12 + encArea.length + 0x1ff) & ~0x1ff);
  const exe = Buffer.alloc(secRaw + secSize);
  exe.write("MZ", 0, "ascii");
  exe.writeUInt32LE(0x80, 0x3c);
  exe.write("PE\0\0", 0x80, "ascii");
  exe.writeUInt16LE(1, 0x86);
  exe.writeUInt16LE(0xe0, 0x94);
  exe.writeUInt16LE(0x10b, 0x98);
  exe.writeUInt32LE(imageBase, 0xb4);
  const tbl = 0x80 + 24 + 0xe0;
  exe.write(".adata", tbl, "ascii");
  exe.writeUInt32LE(secSize, tbl + 8);
  exe.writeUInt32LE(secVa, tbl + 12);
  exe.writeUInt32LE(secSize, tbl + 16);
  exe.writeUInt32LE(secRaw, tbl + 20);
  if (opts.sbox) {opts.sbox.copy(exe, secRaw + sboxOffset);}
  Buffer.from("e80000000060e84f000000", "hex").copy(exe, secRaw + stubOffset);
  exe.writeUInt32LE(stage.length, secRaw + hdrOffset);
  exe.writeUInt32LE(packed.length, secRaw + hdrOffset + 4);
  encArea.copy(exe, secRaw + hdrOffset + 12 - skip);
  return exe;
}

describe("MoleBox 2.x normalization", () => {
  it("extracts inline Feistel XOR/block-cipher patch into isolated .retrom launch manifest", async () => {
    const root = await mkdtemp(join(tmpdir(), "retrom-mb2-feistel-"));
    try {
      const sbox = Buffer.from(Array.from({length: 256}, (_, i) => (i * 13 + 7) & 0xff));
      const pwd16 = Buffer.from("0123456789abcdef", "ascii");
      const exeBase = buildMolebox2Exe({mode: "feistel", pwd16, xorByte: 0x06, packageName: "patch.BOX", sbox});
      const scnBytes = Buffer.from("mdf\0chinese-script-payload", "utf8");
      const pngBytes = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
      const exeFull = buildMolebox2Package(
        [
          {name: "chs\\01.ks.scn", bytes: scnBytes, flags: 0x13, compress: false},
          {name: "chs\\logo.png", bytes: pngBytes, flags: 0x33, compress: true},
        ],
        b => feistelEncrypt(b, pwd16, sbox),
        0x06,
        exeBase,
      );
      const dataXp3 = Buffer.from("XP3\r\n \n\x1a\x8bg\x01dummy", "binary");
      const exePath = join(root, "patch_chs.exe"), dataPath = join(root, "data.xp3"), outRoot = join(root, "out");
      await writeFile(exePath, exeFull); await writeFile(dataPath, dataXp3);
      const files = [
        {logicalKey: "data.xp3", name: "data.xp3", sizeBytes: dataXp3.length, sha256: sha256(dataXp3)},
        {logicalKey: "patch_chs.exe", name: "patch_chs.exe", sizeBytes: exeFull.length, sha256: sha256(exeFull)},
      ];
      const result = await runNormalization({
        platformId: "kirikiri",
        files,
        locators: {
          "data.xp3": {path: dataPath, offset: 0, sizeBytes: dataXp3.length},
          "patch_chs.exe": {path: exePath, offset: 0, sizeBytes: exeFull.length},
        },
        outputRoot: outRoot,
      }, [molebox2]);

      const scnFile = result.files.find(f => f.logicalKey === ".retrom/patches/patch_chs.exe/chs/01.ks.scn");
      const pngFile = result.files.find(f => f.logicalKey === ".retrom/patches/patch_chs.exe/chs/logo.png");
      const manifestFile = result.files.find(f => f.logicalKey === ".retrom/launches/patch_chs.exe.json");
      expect(scnFile?.sha256).toBe(sha256(scnBytes));
      expect(pngFile?.sha256).toBe(sha256(pngBytes));
      expect(manifestFile).toBeTruthy();

      const manifestText = await readFile(join(outRoot, manifestFile!.logicalKey), "utf8");
      const launches = kirikiriPatchLaunches({
        files: result.files.map(f => ({logicalKey: f.logicalKey, name: f.name, sizeBytes: f.sizeBytes, sha256: f.sha256})),
        evidence: {[manifestFile!.logicalKey]: {text: manifestText}},
        configuration: {content: {kind: "KIRIKIRI_PROJECT", entryFile: "data.xp3"}},
      });
      expect(launches.items.map(item => item.id)).toEqual(["original", ".retrom/patches/patch_chs.exe"]);
    } finally {await rm(root, {recursive: true, force: true});}
  });

  it("extracts IDEA wildcard external package and rejects tampered MD5", async () => {
    const root = await mkdtemp(join(tmpdir(), "retrom-mb2-idea-"));
    try {
      const pwd16 = Buffer.from("fedcba9876543210", "ascii");
      const exe = buildMolebox2Exe({mode: "idea", pwd16, xorByte: 0, packageName: "cn.BOX", externalMask: "*.*"});
      const payload = Buffer.from("XP3-patched-overlay-content-1234567890", "utf8");
      const pkg = buildMolebox2Package(
        [{name: "grp2.xp3", bytes: payload, flags: 0x33, compress: true}],
        b => ideaEncrypt(b, pwd16),
        0,
      );
      const dataXp3 = Buffer.from("XP3\r\n \n\x1a\x8bg\x01base", "binary");
      const exePath = join(root, "cn.exe"), pkgPath = join(root, "cn.dat"), dataPath = join(root, "data.xp3");
      await writeFile(exePath, exe); await writeFile(pkgPath, pkg); await writeFile(dataPath, dataXp3);

      const result = await runNormalization({
        platformId: "kirikiri",
        files: [
          {logicalKey: "cn.dat", name: "cn.dat", sizeBytes: pkg.length, sha256: sha256(pkg)},
          {logicalKey: "cn.exe", name: "cn.exe", sizeBytes: exe.length, sha256: sha256(exe)},
          {logicalKey: "data.xp3", name: "data.xp3", sizeBytes: dataXp3.length, sha256: sha256(dataXp3)},
        ],
        locators: {
          "cn.dat": {path: pkgPath, offset: 0, sizeBytes: pkg.length},
          "cn.exe": {path: exePath, offset: 0, sizeBytes: exe.length},
          "data.xp3": {path: dataPath, offset: 0, sizeBytes: dataXp3.length},
        },
        outputRoot: join(root, "out"),
      }, normalizers);

      const grp = result.files.find(f => f.logicalKey === ".retrom/patches/cn.exe/grp2.xp3");
      expect(grp?.sha256).toBe(sha256(payload));

      // Tampering with package MD5 fails closed (does not mount tampered package)
      const badPkg = Buffer.from(pkg);
      badPkg[badPkg.length - 10] ^= 0xff;
      const badPath = join(root, "bad.dat");
      await writeFile(badPath, badPkg);
      const badResult = await runNormalization({
        platformId: "kirikiri",
        files: [
          {logicalKey: "cn.dat", name: "cn.dat", sizeBytes: badPkg.length, sha256: sha256(badPkg)},
          {logicalKey: "cn.exe", name: "cn.exe", sizeBytes: exe.length, sha256: sha256(exe)},
          {logicalKey: "data.xp3", name: "data.xp3", sizeBytes: dataXp3.length, sha256: sha256(dataXp3)},
        ],
        locators: {
          "cn.dat": {path: badPath, offset: 0, sizeBytes: badPkg.length},
          "cn.exe": {path: exePath, offset: 0, sizeBytes: exe.length},
          "data.xp3": {path: dataPath, offset: 0, sizeBytes: dataXp3.length},
        },
        outputRoot: join(root, "out-bad"),
      }, [molebox2]);
      expect(badResult.files.some(f => f.logicalKey.includes(".retrom/patches/"))).toBe(false);
    } finally {await rm(root, {recursive: true, force: true});}
  });

  it("refreshes .retrom/launches/*.json resource digests when Phase 2 resource plugin transforms an overlay file", async () => {
    const root = await mkdtemp(join(tmpdir(), "retrom-mb2-refresh-"));
    try {
      const sbox = Buffer.from(Array.from({length: 256}, (_, i) => (i * 17 + 3) & 0xff));
      const pwd16 = Buffer.from("0123456789abcdef", "ascii");
      const exeBase = buildMolebox2Exe({mode: "feistel", pwd16, xorByte: 0x05, packageName: "p.BOX", sbox});
      const rawOverlay = Buffer.from("before-phase2-bytes", "utf8");
      const afterOverlay = Buffer.from("after-phase2-transformed-bytes", "utf8");
      const exeFull = buildMolebox2Package(
        [{name: "patch.xp3", bytes: rawOverlay, flags: 0x33, compress: false}],
        b => feistelEncrypt(b, pwd16, sbox),
        0x05,
        exeBase,
      );
      const dataXp3 = Buffer.from("XP3\r\n \n\x1a\x8bg\x01base", "binary");
      const exePath = join(root, "cn.exe"), dataPath = join(root, "data.xp3"), outRoot = join(root, "out");
      await writeFile(exePath, exeFull); await writeFile(dataPath, dataXp3);

      const mockTransform = {
        id: "mock-phase2-rewrite",
        version: 1,
        phase: "resource" as const,
        priority: 100,
        platforms: ["kirikiri"],
        formats: ["mock-rewrite"],
        probe: async (ctx: {files: Array<{logicalKey: string}>}) => {
          const target = ctx.files.find(f => f.logicalKey === ".retrom/patches/cn.exe/patch.xp3");
          return target ? [{format: "mock-rewrite", claims: [target.logicalKey], outputs: [target.logicalKey]}] : [];
        },
        convert: async (ctx: {outputRoot: string}) => {
          const outPath = join(ctx.outputRoot, ".retrom/patches/cn.exe/patch.xp3");
          await import("node:fs/promises").then(fs => fs.mkdir(join(ctx.outputRoot, ".retrom/patches/cn.exe"), {recursive: true}));
          await writeFile(outPath, afterOverlay);
          return {
            files: [{logicalKey: ".retrom/patches/cn.exe/patch.xp3", name: "patch.xp3", sizeBytes: afterOverlay.length, sha256: sha256(afterOverlay), path: outPath}],
            summary: {archiveCount: 1, verifiedEntries: 1, details: []},
          };
        },
      };
      const descriptorPlugin = normalizers.find(p => p.id === "kirikiri-patch-descriptors")!;
      const result = await runNormalization({
        platformId: "kirikiri",
        files: [
          {logicalKey: "data.xp3", name: "data.xp3", sizeBytes: dataXp3.length, sha256: sha256(dataXp3)},
          {logicalKey: "cn.exe", name: "cn.exe", sizeBytes: exeFull.length, sha256: sha256(exeFull)},
        ],
        locators: {
          "data.xp3": {path: dataPath, offset: 0, sizeBytes: dataXp3.length},
          "cn.exe": {path: exePath, offset: 0, sizeBytes: exeFull.length},
        },
        outputRoot: outRoot,
      }, [molebox2, mockTransform, descriptorPlugin]);

      const manifestKey = ".retrom/launches/cn.exe.json";
      const manifestText = await readFile(join(outRoot, manifestKey), "utf8");
      const launches = kirikiriPatchLaunches({
        files: result.files.map(f => ({logicalKey: f.logicalKey, name: f.name, sizeBytes: f.sizeBytes, sha256: f.sha256})),
        evidence: {[manifestKey]: {text: manifestText}},
        configuration: {content: {kind: "KIRIKIRI_PROJECT", entryFile: "data.xp3"}},
      });
      expect(launches.items.map(item => item.id)).toEqual(["original", ".retrom/patches/cn.exe"]);
    } finally {await rm(root, {recursive: true, force: true});}
  });

  it("extracts Authenticode-signed inline MoleBox 2.x EXE with alignment padding before the PE security table", async () => {
    const root = await mkdtemp(join(tmpdir(), "retrom-mb2-signed-"));
    try {
      const pwd16 = Buffer.from("0123456789abcdef", "ascii");
      const exeBase = buildMolebox2Exe({mode: "idea", pwd16, xorByte: 0x11, packageName: "signed.BOX"});
      const ksBytes = Buffer.from("*start\nChinese signed script\n", "utf8");
      const exeWithPkg = buildMolebox2Package(
        [{name: "patch\\01.ks", bytes: ksBytes, flags: 0x13, compress: false}],
        b => ideaEncrypt(b, pwd16),
        0x11,
        exeBase,
      );
      // Append 2-byte zero alignment padding + Authenticode certificate blob and record PE32 Security Directory
      const pad = Buffer.alloc(2);
      const certBlob = Buffer.alloc(64, 0x30);
      const certOffset = exeWithPkg.length + pad.length;
      const signedExe = Buffer.concat([exeWithPkg, pad, certBlob]);
      // PE32 optional header at 0x98; DataDirectory[4] (Security) is at pe(0x80) + 0x98 = 0x118
      signedExe.writeUInt32LE(certOffset, 0x80 + 0x98);
      signedExe.writeUInt32LE(certBlob.length, 0x80 + 0x9c);
      // Ensure NumberOfRvaAndSizes >= 5 at pe(0x80) + 0x74 = 0xf4
      signedExe.writeUInt32LE(16, 0x80 + 0x74);

      const dataXp3 = Buffer.from("XP3\r\n \n\x1a\x8bg\x01base", "binary");
      const exePath = join(root, "signed_cn.exe"), dataPath = join(root, "data.xp3"), outRoot = join(root, "out");
      await writeFile(exePath, signedExe); await writeFile(dataPath, dataXp3);

      const result = await runNormalization({
        platformId: "kirikiri",
        files: [
          {logicalKey: "data.xp3", name: "data.xp3", sizeBytes: dataXp3.length, sha256: sha256(dataXp3)},
          {logicalKey: "signed_cn.exe", name: "signed_cn.exe", sizeBytes: signedExe.length, sha256: sha256(signedExe)},
        ],
        locators: {
          "data.xp3": {path: dataPath, offset: 0, sizeBytes: dataXp3.length},
          "signed_cn.exe": {path: exePath, offset: 0, sizeBytes: signedExe.length},
        },
        outputRoot: outRoot,
      }, [molebox2]);

      const extracted = result.files.find(f => f.logicalKey === ".retrom/patches/signed_cn.exe/patch/01.ks");
      expect(extracted?.sha256).toBe(sha256(ksBytes));
      expect(result.files.some(f => f.logicalKey === ".retrom/launches/signed_cn.exe.json")).toBe(true);
    } finally {await rm(root, {recursive: true, force: true});}
  });
});
