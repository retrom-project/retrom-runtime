import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {zstdCompressSync} from "node:zlib";
import {configureRuntime, isKirikiriPatchManifest, projectLaunchOptions} from "../dist/runtime/index.js";
import {runNormalization} from "./normalization/pipeline.mjs";
import {normalizers} from "./normalization/registry.mjs";
import {makeMoleboxBlowfish} from "./normalization/molebox-codec.mjs";
import {decodeChsTableBytes, decryptPalDollar, encodeTextOverrideBin, normalizeLooseTextDat,
  parseJsonTextMap, parseLineIndexedTextMap, parseLonginusIni, rewriteOverlayArchiveDat,
  transcodeCsvToUtf8} from "./normalization/softpal-codec.mjs";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");

function encryptPalDollar(plain) {
  const out = Buffer.from(plain), aligned = (out.length - 16) & ~3;
  let rot = 4;
  for (let off = 16; off < 16 + aligned; off += 4) {
    const value = (out.readUInt32LE(off) ^ 0x084df873 ^ 0xff987dee) >>> 0;
    out.writeUInt32LE(value, off);
    const shift = rot & 7;
    out[off] = ((out[off] >>> shift) | (out[off] << (8 - shift))) & 0xff;
    rot = (rot + 1) >>> 0;
  }
  return out;
}

function makeTextDat(records, prefix = "$TEXT_LIST__") {
  const parts = [Buffer.from(prefix, "ascii"), Buffer.alloc(4)];
  parts[1].writeUInt32LE(records.length, 0);
  for (const [id, bytes] of records) {
    const head = Buffer.alloc(4);
    head.writeUInt32LE(id, 0);
    parts.push(head, Buffer.from(bytes), Buffer.from([0]));
  }
  return Buffer.concat(parts);
}

function makePacV2(members) {
  const head = Buffer.alloc(0x804);
  head.write("PAC ", 0, "ascii");
  head.writeUInt32LE(members.length, 8);
  const byBucket = Array.from({length: 255}, () => []);
  for (const m of members) {
    const bucket = m.name.toUpperCase().charCodeAt(0);
    byBucket[bucket].push(m);
  }
  const ordered = [];
  let cursor = 0;
  for (let b = 0; b < 255; b++) {
    head.writeUInt32LE(cursor, 0x0c + b * 8);
    head.writeUInt32LE(byBucket[b].length, 0x0c + b * 8 + 4);
    cursor += byBucket[b].length;
    ordered.push(...byBucket[b]);
  }
  const table = Buffer.alloc(ordered.length * 40);
  let dataOff = 0x804 + table.length;
  const payloads = [];
  for (let i = 0; i < ordered.length; i++) {
    const m = ordered[i];
    table.write(m.name.toUpperCase(), i * 40, 32, "ascii");
    table.writeUInt32LE(m.bytes.length, i * 40 + 32);
    table.writeUInt32LE(dataOff, i * 40 + 36);
    dataOff += m.bytes.length;
    payloads.push(m.bytes);
  }
  return Buffer.concat([head, table, ...payloads]);
}

function makeRpckV1(entries) {
  const headerSize = 12 + entries.length * 12;
  const nameBufs = entries.map(e => Buffer.from(e.name + "\0", "utf8"));
  const namesLen = nameBufs.reduce((s, b) => s + b.length, 0);
  const payloads = entries.map(e => {
    if (!e.zstd) {return {flags: 0, bytes: e.bytes};}
    const len = Buffer.alloc(4);
    len.writeUInt32LE(e.bytes.length, 0);
    return {flags: 3, bytes: Buffer.concat([len, zstdCompressSync(e.bytes)])};
  });
  const head = Buffer.alloc(headerSize);
  head.write("RPCK", 0, "ascii");
  head.writeUInt32LE(1, 4);
  head.writeUInt32LE(entries.length, 8);
  let nameOff = headerSize, dataOff = headerSize + namesLen;
  for (let i = 0; i < entries.length; i++) {
    head.writeUInt32LE(nameOff, 12 + i * 12);
    head.writeUInt32LE(payloads[i].flags, 12 + i * 12 + 4);
    head.writeUInt32LE(dataOff, 12 + i * 12 + 8);
    nameOff += nameBufs[i].length;
    dataOff += payloads[i].bytes.length;
  }
  return Buffer.concat([head, ...nameBufs, ...payloads.map(p => p.bytes)]);
}

function makePeWithRcdata(rcdataBytes, {rdataStrings = [], importName = null} = {}) {
  const rdataParts = [];
  let importDirRva = 0, importDirSize = 0;
  if (importName) {
    // Minimal PE32 import descriptor at RVA 0x1000: descriptor(20) + null(20) + ILT(8) + dllName + hint/name
    const dllBuf = Buffer.from("USER32.dll\0", "ascii");
    const fnBuf = Buffer.concat([Buffer.from([0, 0]), Buffer.from(importName + "\0", "ascii")]);
    const iltOff = 40, dllOff = 48, fnOff = 48 + dllBuf.length;
    const imp = Buffer.alloc(fnOff + fnBuf.length);
    imp.writeUInt32LE(0x1000 + iltOff, 0);
    imp.writeUInt32LE(0x1000 + dllOff, 12);
    imp.writeUInt32LE(0x1000 + fnOff, iltOff);
    dllBuf.copy(imp, dllOff);
    fnBuf.copy(imp, fnOff);
    rdataParts.push(imp);
    importDirRva = 0x1000;
    importDirSize = 40;
  }
  for (const s of rdataStrings) {
    if (s.utf16) {rdataParts.push(Buffer.from(s.text + "\0", "utf16le"));}
    else {rdataParts.push(Buffer.from(s.text + "\0", "ascii"));}
  }
  const rdataRaw = Buffer.concat(rdataParts.length ? rdataParts : [Buffer.alloc(16)]);
  const align = (n, a) => Math.ceil(Math.max(n, 1) / a) * a;
  const rdataAligned = Buffer.alloc(align(rdataRaw.length, 0x200));
  rdataRaw.copy(rdataAligned);
  const rsrcRva = 0x1000 + align(rdataAligned.length, 0x1000);
  // Minimal 3-level RT_RCDATA (#10 -> #1001 -> #0 -> DataEntry -> payload)
  const rsrcHead = Buffer.alloc(16 + 8 + 16 + 8 + 16 + 8 + 16);
  rsrcHead.writeUInt16LE(1, 14);
  rsrcHead.writeUInt32LE(10, 16);
  rsrcHead.writeUInt32LE((0x80000000 | 24) >>> 0, 20);
  rsrcHead.writeUInt16LE(1, 24 + 14);
  rsrcHead.writeUInt32LE(1001, 24 + 16);
  rsrcHead.writeUInt32LE((0x80000000 | 48) >>> 0, 24 + 20);
  rsrcHead.writeUInt16LE(1, 48 + 14);
  rsrcHead.writeUInt32LE(0, 48 + 16);
  rsrcHead.writeUInt32LE(72, 48 + 20);
  rsrcHead.writeUInt32LE(rsrcRva + 88, 72);
  rsrcHead.writeUInt32LE(rcdataBytes.length, 76);
  const rsrcRaw = Buffer.concat([rsrcHead, rcdataBytes]);
  const rsrcAligned = Buffer.alloc(align(rsrcRaw.length, 0x200));
  rsrcRaw.copy(rsrcAligned);

  const headerSize = 0x200, pe = Buffer.alloc(headerSize);
  pe.write("MZ", 0, "ascii");
  pe.writeUInt32LE(0x80, 60);
  pe.writeUInt32LE(0x4550, 0x80);
  pe.writeUInt16LE(0x14c, 0x84);
  pe.writeUInt16LE(2, 0x86);
  pe.writeUInt16LE(0xe0, 0x94);
  const opt = 0x98;
  pe.writeUInt16LE(0x10b, opt);
  pe.writeUInt32LE(0x10000000, opt + 28);
  pe.writeUInt32LE(16, opt + 92);
  pe.writeUInt32LE(importDirRva, opt + 96 + 8);
  pe.writeUInt32LE(importDirSize, opt + 96 + 12);
  pe.writeUInt32LE(rsrcRva, opt + 96 + 16);
  pe.writeUInt32LE(rsrcRaw.length, opt + 96 + 20);
  const sec0 = opt + 0xe0;
  pe.write(".rdata", sec0, "ascii");
  pe.writeUInt32LE(rdataAligned.length, sec0 + 8);
  pe.writeUInt32LE(0x1000, sec0 + 12);
  pe.writeUInt32LE(rdataAligned.length, sec0 + 16);
  pe.writeUInt32LE(0x200, sec0 + 20);
  pe.writeUInt32LE(0x40000040, sec0 + 36);
  const sec1 = sec0 + 40;
  pe.write(".rsrc", sec1, "ascii");
  pe.writeUInt32LE(rsrcAligned.length, sec1 + 8);
  pe.writeUInt32LE(rsrcRva, sec1 + 12);
  pe.writeUInt32LE(rsrcAligned.length, sec1 + 16);
  pe.writeUInt32LE(0x200 + rdataAligned.length, sec1 + 20);
  pe.writeUInt32LE(0x40000040, sec1 + 36);
  return Buffer.concat([pe, rdataAligned, rsrcAligned]);
}

function createFixture(entries) {
  const dir = mkdtempSync(join(tmpdir(), "softpal-patch-test-"));
  const srcRoot = join(dir, "src"), outRoot = join(dir, "out");
  mkdirSync(srcRoot, {recursive: true});
  mkdirSync(outRoot, {recursive: true});
  const files = [], locators = {};
  for (const [logicalKey, bytes] of entries) {
    const full = join(srcRoot, logicalKey);
    mkdirSync(full.slice(0, full.lastIndexOf("/")), {recursive: true});
    writeFileSync(full, bytes);
    files.push({logicalKey, name: logicalKey, sizeBytes: bytes.length, sha256: sha(bytes)});
    locators[logicalKey] = {path: full, offset: 0, sizeBytes: bytes.length};
  }
  return {dir, files, locators, outRoot};
}

test("softpal codec handles dollar decrypt, CHS.TBL placeholders, mixed CSV, ARCHIVE.DAT and PALTXOV1", () => {
  const plain = makeTextDat([[0, Buffer.from([0x82, 0xa0])], [1, Buffer.from("hello")]]);
  const enc = encryptPalDollar(plain);
  assert.notEqual(enc.readUInt32LE(16), 0);
  assert.deepEqual(decryptPalDollar(enc), plain);
  assert.deepEqual(normalizeLooseTextDat(enc), plain);
  assert.deepEqual(normalizeLooseTextDat(plain), plain);
  assert.throws(() => normalizeLooseTextDat(Buffer.from("INVALID_HEADER_12345")), /RUNTIME_SOFTPAL_PATCH_INVALID/);

  // CHS.TBL: direct 16-bit Shift-JIS index -> GBK BE u16; extended trail 0x8C7F -> 0xD1A7 ("学"),
  // 0x88F3 -> 0xB4D4 ("丛"), placeholder 0x81F4 -> 0x003F keeps SJIS "♪", unmapped 0x82A0 -> 0 keeps SJIS "あ".
  const tbl = Buffer.alloc(0xf000 * 2);
  tbl.writeUInt16LE(0xc4e3, 0x8140 * 2);
  tbl.writeUInt16LE(0xd1a7, 0x8c7f * 2);
  tbl.writeUInt16LE(0x003f, 0x81f4 * 2);
  assert.equal(decodeChsTableBytes(Buffer.from([0x81, 0x40, 0x8c, 0x7f, 0x81, 0xf4, 0x82, 0xa0, 0x21]), tbl), "你学♪あ!");

  // Mixed CSV: SJIS comment + GBK col 1 ("圣殿") + SJIS hiragana with ideographic comma "、" (0x81 0x41)
  // plus unquoted mixed GBK/SJIS row (紅月-style TIPS.CSV) and escaped quotes inside quoted fields.
  const mixedCsv = Buffer.concat([
    Buffer.from("//", "ascii"),
    Buffer.from([0x83, 0x65, 0x83, 0x58, 0x83, 0x67, 0x0d, 0x0a]), // テスト
    Buffer.from('"'), Buffer.from([0xca, 0xa5, 0xb5, 0xee]), Buffer.from('","'),
    Buffer.from([0x82, 0xdd, 0x82, 0xb8, 0x81, 0x41, 0x82, 0xb1, 0x82, 0xed, 0x82, 0xe8]), Buffer.from('"\r\n'),
    Buffer.from([0xca, 0xa5, 0xb5, 0xee]), Buffer.from(","), Buffer.from([0x82, 0xa0, 0x82, 0xa2]), Buffer.from(",tips0001S\r\n"),
    Buffer.from('"'), Buffer.from([0xca, 0xa5, 0xb5, 0xee]), Buffer.from('""'), Buffer.from([0xca, 0xa5, 0xb5, 0xee]), Buffer.from('"\r\n'),
  ]);
  const utf8Csv = transcodeCsvToUtf8(mixedCsv).toString("utf8");
  assert.equal(utf8Csv, '//テスト\r\n"圣殿","みず、こわり"\r\n圣殿,あい,tips0001S\r\n"圣殿""圣殿"\r\n');

  const rewritten = rewriteOverlayArchiveDat(
    Buffer.from("csv|system|patch_cn\\tip|patch_cn\\system|patch_cn,\r\ncsv|patch_cn\\tip|patch_cn", "ascii"),
    "patch_cn",
  ).toString("ascii");
  assert.equal(rewritten, "csv|system|tip,\r\ncsv|tip\r\n");

  // Direct mapping + TBL_MAPPED=1 (UTF-16LE BOM)
  const longinusDirect = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from("[CreateFileA]\r\ndata\\ARCHIVE.DAT=MOD_CHS\\ARCHIVE.DAT\r\n[GetGlyphOutline]\r\nTBL_MAPPED=1\r\nTBL=CHS.TBL\r\n", "utf16le"),
  ]);
  assert.deepEqual(parseLonginusIni(longinusDirect), {archiveDir: "MOD_CHS", tblName: "CHS.TBL"});

  // Real Longinus.ini numbered OldFileName1/NewFileName1 without TBL_MAPPED key
  const longinusNumbered = Buffer.from(
    "[Settings]\r\nGetGlyphOutline=1\r\n[CreateFileA]\r\nCount=1\r\nOldFileName1=data\\ARCHIVE.DAT\r\nNewFileName1=FCH_CHS\\ARCHIVE.DAT\r\n[GetGlyphOutline]\r\nType=1\r\nTBL=CHS.TBL\r\n",
  );
  assert.deepEqual(parseLonginusIni(longinusNumbered), {archiveDir: "FCH_CHS", tblName: "CHS.TBL"});

  // Explicit TBL_MAPPED=0 disables table mapping
  const longinusDisabled = Buffer.from(
    "[CreateFileA]\r\nOldFileName1=data\\ARCHIVE.DAT\r\nNewFileName1=MOD_CHS\\ARCHIVE.DAT\r\n[GetGlyphOutline]\r\nTBL_MAPPED=0\r\nTBL=CHS.TBL\r\n",
  );
  assert.deepEqual(parseLonginusIni(longinusDisabled), {archiveDir: "MOD_CHS", tblName: null});

  const bin = encodeTextOverrideBin([[1, "世界"], [0, "你好"]]);
  assert.equal(bin.toString("ascii", 0, 8), "PALTXOV1");
  assert.equal(bin.readUInt32LE(8), 2);
  assert.equal(bin.readUInt32LE(12), 0);
  assert.throws(() => encodeTextOverrideBin([[0, "a"], [0, "b"]]), /RUNTIME_SOFTPAL_PATCH_INVALID/);
  assert.throws(() => parseJsonTextMap(Buffer.from('{"bad":"x"}'), {ids: new Set([0])}), /RUNTIME_SOFTPAL_PATCH_INVALID/);
  assert.equal(parseLineIndexedTextMap(Buffer.from("a\nb\n"), {sequentialCount: 3}), null);
  assert.deepEqual(parseLineIndexedTextMap(Buffer.from("a\nb\n"), {sequentialCount: 2}), [[0, "a"], [1, "b"]]);
});

test("molebox Blowfish CBC decrypts known ciphertexts and rejects unaligned buffers", () => {
  const p = Buffer.alloc(72), s = Buffer.alloc(4096);
  for (let i = 0; i < 18; i++) {p.writeUInt32LE((0x243f6a88 + i * 0x9e3779b9) >>> 0, i * 4);}
  for (let i = 0; i < 1024; i++) {s.writeUInt32LE((0x13198a2e ^ Math.imul(i + 1, 0x45d9f3b)) >>> 0, i * 4);}
  const decrypt = makeMoleboxBlowfish(p, s, Buffer.from("0123456789abcde"));
  assert.throws(() => decrypt(Buffer.alloc(7)), /RUNTIME_MOLEBOX_INVALID/);
  const block = Buffer.alloc(16, 0x5a);
  const ecb = decrypt(block.subarray(0, 8), false);
  const cbc = decrypt(block, true);
  assert.deepEqual(cbc.subarray(0, 8), ecb);
  assert.deepEqual(cbc.subarray(8, 16), Buffer.from(ecb.map((b, i) => b ^ block[i])));
});

test("loose overlay normalization handles Longinus.ini, CHS.TBL, encrypted TEXT.DAT, font omission and idempotency", async () => {
  const baseText = makeTextDat([[0, Buffer.from([0x82, 0xa0])], [1, Buffer.from("ok")]]);
  const dataPac = makePacV2([
    {name: "ARCHIVE.DAT", bytes: Buffer.from("movie|system", "ascii")},
    {name: "TEXT.DAT", bytes: encryptPalDollar(baseText)},
  ]);
  const tbl = Buffer.alloc(0xf000 * 2);
  tbl.writeUInt16LE(0xc4e3, 0x88f3 * 2);
  const longinus = Buffer.from("[Settings]\nGetGlyphOutline=1\n[CreateFileA]\nCount=1\nOldFileName1=data\\ARCHIVE.DAT\nNewFileName1=MOD_CHS\\ARCHIVE.DAT\n[GetGlyphOutline]\nType=1\nTBL=CHS.TBL\n");
  const fix = createFixture([
    ["data.pac", dataPac],
    ["Longinus.ini", longinus],
    ["CHS.TBL", tbl],
    ["MOD_CHS/ARCHIVE.DAT", Buffer.from("movie|system|MOD_CHS\\tip|MOD_CHS", "ascii")],
    ["MOD_CHS/TEXT.DAT", encryptPalDollar(baseText)],
    ["MOD_CHS/DEFAULT_FONT.DAT", Buffer.from("bitmap-font-data")],
    ["MOD_CHS/TIPS.CSV", Buffer.from([0x22, 0x88, 0xf3, 0x22, 0x0a])],
    ["MOD_CHS/tip/TIP01.PGD", Buffer.from("pgd-bytes")],
  ]);
  try {
    const res = await runNormalization({platformId: "softpal", files: fix.files, locators: fix.locators, outputRoot: fix.outRoot}, normalizers);
    assert.ok(res.normalization);
    assert.equal(res.normalization.formatCounts["softpal-loose-overlay"], 1);
    const byKey = new Map(res.files.map(f => [f.logicalKey, f]));
    assert.ok(byKey.has(".retrom/patches/MOD_CHS/TEXT.DAT"));
    assert.ok(byKey.has(".retrom/patches/MOD_CHS/CHS.TBL"));
    assert.ok(byKey.has(".retrom/patches/MOD_CHS/tip/TIP01.PGD"));
    assert.ok(!byKey.has(".retrom/patches/MOD_CHS/DEFAULT_FONT.DAT"));
    assert.deepEqual(readFileSync(byKey.get(".retrom/patches/MOD_CHS/TEXT.DAT").path), baseText);
    assert.equal(readFileSync(byKey.get(".retrom/patches/MOD_CHS/ARCHIVE.DAT").path, "ascii"), "movie|system|tip\r\n");
    assert.equal(readFileSync(byKey.get(".retrom/patches/MOD_CHS/TIPS.CSV").path, "utf8"), '"你"\n');

    const manifestFile = byKey.get(".retrom/launches/MOD_CHS.json");
    assert.ok(manifestFile);
    const evidence = {[manifestFile.logicalKey]: {text: readFileSync(manifestFile.path, "utf8")}};
    const cfg = configureRuntime({platformId: "softpal", coreIds: ["softpal"], files: res.files, evidence});
    assert.equal(cfg.cores?.softpal?.options?.overlayRoot, ".retrom/patches/MOD_CHS");
    assert.equal(cfg.cores?.softpal?.options?.textEncoding, "utf8");
    const launches = projectLaunchOptions({files: res.files, evidence, configuration: cfg});
    assert.deepEqual(launches.items.map(i => i.id), ["original", ".retrom/patches/MOD_CHS"]);
    assert.equal(launches.selectedId, ".retrom/patches/MOD_CHS");

    // Idempotent second run produces no new normalization work.
    const loc2 = {...fix.locators};
    for (const f of res.files) {if (f.path) {loc2[f.logicalKey] = {path: f.path, offset: 0, sizeBytes: f.sizeBytes};}}
    const files2 = res.files.map(({logicalKey, name, sizeBytes, sha256}) => ({logicalKey, name: name ?? logicalKey, sizeBytes, sha256}));
    const res2 = await runNormalization({platformId: "softpal", files: files2, locators: loc2, outputRoot: join(fix.dir, "out2")}, normalizers);
    assert.equal(res2.normalization, undefined);
  } finally {rmSync(fix.dir, {recursive: true, force: true});}
});

test("RPCK v1 DLL normalization emits TEXT_OVERRIDE.BIN, companion fontPath and localized movie redirect", async () => {
  const baseText = makeTextDat([[0, Buffer.from("a")], [1, Buffer.from("b")]]);
  const dataPac = makePacV2([
    {name: "ARCHIVE.DAT", bytes: Buffer.from("movie|system", "ascii")},
    {name: "TEXT.DAT", bytes: encryptPalDollar(baseText)},
  ]);
  const gbkCsv = Buffer.concat([Buffer.from('"'), Buffer.from([0xca, 0xa5, 0xb5, 0xee]), Buffer.from('","'), Buffer.from([0x82, 0xa0]), Buffer.from('"\r\n')]);
  const rpck = makeRpckV1([
    {name: "STRINGS.JSON", bytes: Buffer.from(JSON.stringify({0: "中文第一句"})), zstd: true},
    {name: "TITLE.PGD", bytes: Buffer.from("fake-pgd"), zstd: true},
    {name: "TIPS.CSV", bytes: gbkCsv, zstd: true},
  ]);
  const dll = makePeWithRcdata(rpck, {
    importName: "AddFontResourceExW",
    rdataStrings: [
      {text: "FONT.TTF", utf16: true},
      {text: "OPENING.WMV", utf16: false},
      {text: "OPENING_CHS.WMV", utf16: false},
    ],
  });
  const fontBytes = Buffer.concat([Buffer.from([0, 1, 0, 0]), Buffer.alloc(32)]);
  const fix = createFixture([
    ["data.pac", dataPac],
    ["patch_cn.dll", dll],
    ["Font.ttf", fontBytes],
    ["movie/opening_chs.wmv", Buffer.from("wmv-data")],
  ]);
  try {
    const res = await runNormalization({platformId: "softpal", files: fix.files, locators: fix.locators, outputRoot: fix.outRoot}, normalizers);
    assert.ok(res.normalization);
    assert.equal(res.normalization.formatCounts["softpal-rpck"], 1);
    const byKey = new Map(res.files.map(f => [f.logicalKey, f]));
    assert.ok(byKey.has(".retrom/patches/patch_cn/TEXT_OVERRIDE.BIN"));
    assert.ok(byKey.has(".retrom/patches/patch_cn/TITLE.PGD"));
    assert.equal(readFileSync(byKey.get(".retrom/patches/patch_cn/TIPS.CSV").path, "utf8"), '"圣殿","あ"\r\n');
    assert.ok(byKey.has(".retrom/patches/patch_cn/Font.ttf"));
    assert.ok(byKey.has(".retrom/patches/patch_cn/movie/OPENING.WMV"));
    const manifestFile = byKey.get(".retrom/launches/patch_cn.json");
    const evidence = {[manifestFile.logicalKey]: {text: readFileSync(manifestFile.path, "utf8")}};
    const cfg = configureRuntime({platformId: "softpal", coreIds: ["softpal"], files: res.files, evidence});
    assert.equal(cfg.cores?.softpal?.options?.overlayRoot, ".retrom/patches/patch_cn");
    assert.equal(cfg.cores?.softpal?.options?.overlayFontPath, ".retrom/patches/patch_cn/Font.ttf");
  } finally {rmSync(fix.dir, {recursive: true, force: true});}
});

test("unpatched SoftPAL project stays unmatched and multiple patches fail closed with RUNTIME_LAUNCH_REQUIRED", async () => {
  const baseText = makeTextDat([[0, Buffer.from("jp")]]);
  const dataPac = makePacV2([
    {name: "ARCHIVE.DAT", bytes: Buffer.from("movie|system", "ascii")},
    {name: "TEXT.DAT", bytes: encryptPalDollar(baseText)},
  ]);
  const unpatched = createFixture([["data.pac", dataPac]]);
  try {
    const res = await runNormalization({platformId: "softpal", files: unpatched.files, locators: unpatched.locators, outputRoot: unpatched.outRoot}, normalizers);
    assert.equal(res.normalization, undefined);
    const cfg = configureRuntime({platformId: "softpal", coreIds: ["softpal"], files: res.files});
    assert.equal(cfg.cores?.softpal?.options?.textEncoding, "sjis");
    assert.equal(cfg.cores?.softpal?.options?.overlayRoot, undefined);
    assert.deepEqual(projectLaunchOptions({files: res.files, configuration: cfg}).items, []);
  } finally {rmSync(unpatched.dir, {recursive: true, force: true});}

  const dll1 = makePeWithRcdata(Buffer.from(JSON.stringify({0: "方案一"})));
  const dll2 = makePeWithRcdata(Buffer.from(JSON.stringify({0: "方案二"})));
  const multi = createFixture([["data.pac", dataPac], ["patch_a.dll", dll1], ["patch_b.dll", dll2]]);
  try {
    const res = await runNormalization({platformId: "softpal", files: multi.files, locators: multi.locators, outputRoot: multi.outRoot}, normalizers);
    const manifests = res.files.filter(f => isKirikiriPatchManifest(f.logicalKey));
    assert.equal(manifests.length, 2);
    const evidence = Object.fromEntries(manifests.map(m => [m.logicalKey, {text: readFileSync(m.path, "utf8")}]));
    assert.throws(() => configureRuntime({platformId: "softpal", coreIds: ["softpal"], files: res.files, evidence}),
      err => err.code === "RUNTIME_LAUNCH_REQUIRED");
  } finally {rmSync(multi.dir, {recursive: true, force: true});}

  // Unrelated root DLL with non-text-map JSON or binary starting with '{' must not crash import.
  const configDll = makePeWithRcdata(Buffer.from('{"version":"1.0","name":"helper"}'));
  const binaryBraceDll = makePeWithRcdata(Buffer.from("{not valid json\x00\xff"));
  const benign = createFixture([["data.pac", dataPac], ["helper.dll", configDll], ["other.dll", binaryBraceDll]]);
  try {
    const res = await runNormalization({platformId: "softpal", files: benign.files, locators: benign.locators, outputRoot: benign.outRoot}, normalizers);
    assert.equal(res.normalization, undefined);
  } finally {rmSync(benign.dir, {recursive: true, force: true});}

  // Corrupt numeric-keyed JSON text-override DLL must still fail closed.
  const corruptMapDll = makePeWithRcdata(Buffer.from(JSON.stringify({0: "ok", 999: "unknown-id"})));
  const corrupt = createFixture([["data.pac", dataPac], ["bad_patch.dll", corruptMapDll]]);
  try {
    await assert.rejects(
      runNormalization({platformId: "softpal", files: corrupt.files, locators: corrupt.locators, outputRoot: corrupt.outRoot}, normalizers),
      /RUNTIME_SOFTPAL_PATCH_INVALID/,
    );
  } finally {rmSync(corrupt.dir, {recursive: true, force: true});}

  // Patch IDs > 75 chars must fail closed instead of emitting >80-char manifest labels, while 75 chars passes validation.
  const validJsonDll = makePeWithRcdata(Buffer.from(JSON.stringify({0: "你好"})));
  const tooLong = createFixture([["data.pac", dataPac], [`${"a".repeat(76)}.dll`, validJsonDll]]);
  try {
    await assert.rejects(
      runNormalization({platformId: "softpal", files: tooLong.files, locators: tooLong.locators, outputRoot: tooLong.outRoot}, normalizers),
      /RUNTIME_SOFTPAL_PATCH_INVALID/,
    );
  } finally {rmSync(tooLong.dir, {recursive: true, force: true});}

  const maxLen = createFixture([["data.pac", dataPac], [`${"a".repeat(75)}.dll`, validJsonDll]]);
  try {
    const res = await runNormalization({platformId: "softpal", files: maxLen.files, locators: maxLen.locators, outputRoot: maxLen.outRoot}, normalizers);
    const manifestFile = res.files.find(f => isKirikiriPatchManifest(f.logicalKey));
    const evidence = {[manifestFile.logicalKey]: {text: readFileSync(manifestFile.path, "utf8")}};
    const cfg = configureRuntime({platformId: "softpal", coreIds: ["softpal"], files: res.files, evidence});
    const launches = projectLaunchOptions({files: res.files, evidence, configuration: cfg});
    assert.equal(launches.items[1].label.length, 80);
  } finally {rmSync(maxLen.dir, {recursive: true, force: true});}

  // Loose overlay with custom-named TBL inside patch dir emits canonical CHS.TBL; nested .retrom & oversized TBL fail closed.
  const tbl = Buffer.alloc(0xf000 * 2);
  tbl.writeUInt16LE(0xc4e3, 0x88f3 * 2);
  const customTblIni = Buffer.from("[Settings]\nGetGlyphOutline=1\n[CreateFileA]\nOldFileName1=data\\ARCHIVE.DAT\nNewFileName1=MOD_CHS\\ARCHIVE.DAT\n[GetGlyphOutline]\nTBL=CUSTOM.TBL\n");
  const customTbl = createFixture([
    ["data.pac", dataPac],
    ["Longinus.ini", customTblIni],
    ["MOD_CHS/ARCHIVE.DAT", Buffer.from("movie|MOD_CHS", "ascii")],
    ["MOD_CHS/TEXT.DAT", encryptPalDollar(baseText)],
    ["MOD_CHS/CUSTOM.TBL", tbl],
  ]);
  try {
    const res = await runNormalization({platformId: "softpal", files: customTbl.files, locators: customTbl.locators, outputRoot: customTbl.outRoot}, normalizers);
    const keys = new Set(res.files.map(f => f.logicalKey));
    assert.ok(keys.has(".retrom/patches/MOD_CHS/CHS.TBL"));
    assert.ok(!keys.has(".retrom/patches/MOD_CHS/CUSTOM.TBL"));
  } finally {rmSync(customTbl.dir, {recursive: true, force: true});}

  const nestedRetrom = createFixture([
    ["data.pac", dataPac],
    ["MOD_CHS/ARCHIVE.DAT", Buffer.from("movie|MOD_CHS", "ascii")],
    ["MOD_CHS/TEXT.DAT", encryptPalDollar(baseText)],
    ["MOD_CHS/.retrom/bad.bin", Buffer.from("x")],
  ]);
  try {
    await assert.rejects(
      runNormalization({platformId: "softpal", files: nestedRetrom.files, locators: nestedRetrom.locators, outputRoot: nestedRetrom.outRoot}, normalizers),
      /RUNTIME_NORMALIZATION_CONFLICT/,
    );
  } finally {rmSync(nestedRetrom.dir, {recursive: true, force: true});}

  const oversizedTbl = createFixture([
    ["data.pac", dataPac],
    ["MOD_CHS/ARCHIVE.DAT", Buffer.from("movie|MOD_CHS", "ascii")],
    ["MOD_CHS/TEXT.DAT", encryptPalDollar(baseText)],
    ["MOD_CHS/CHS.TBL", Buffer.alloc(131_074)],
  ]);
  try {
    await assert.rejects(
      runNormalization({platformId: "softpal", files: oversizedTbl.files, locators: oversizedTbl.locators, outputRoot: oversizedTbl.outRoot}, normalizers),
      /RUNTIME_SOFTPAL_PATCH_INVALID/,
    );
  } finally {rmSync(oversizedTbl.dir, {recursive: true, force: true});}
});
