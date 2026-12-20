// @vitest-environment node
import {afterEach, expect, it} from "vitest";
import {mkdtemp, mkdir, writeFile, readFile, rm} from "node:fs/promises";
import {createHash} from "node:crypto";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {runNormalization} from "../scripts/normalization/pipeline.mjs";
import {normalizers} from "../scripts/normalization/registry.mjs";
import {virtualBoxExecutable, virtualBoxExecutable64, virtualBoxPackage, type VirtualFile} from "./normalization-enigma-virtualbox-fixture.js";

const roots: string[] = [];
afterEach(async () => {await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})));});
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
type Request = Awaited<ReturnType<typeof input>>;
async function input(members: Record<string, Buffer>, platformId = "kirikiri") {
  const root = await mkdtemp(join(tmpdir(), "evb-normalization-")); roots.push(root);
  const outputRoot = join(root, "output"); await mkdir(outputRoot);
  const files: {logicalKey: string; name: string; sha256: string; sizeBytes: number}[] = [];
  const locators: Record<string, {path: string; offset: number; sizeBytes: number}> = {};
  let n = 0;
  for (const [logicalKey, bytes] of Object.entries(members)) {
    const path = join(root, "source-" + n++); await writeFile(path, bytes);
    files.push({logicalKey, name: logicalKey.split("/").at(-1)!, sha256: sha(bytes), sizeBytes: bytes.length});
    locators[logicalKey] = {path, offset: 0, sizeBytes: bytes.length};
  }
  return {platformId, files, locators, outputRoot};
}
const read = (request: Request, key: string) => readFile(join(request.outputRoot, key));
const story = Buffer.from("translated scenario"), font = Buffer.alloc(70000, 7);
const files: VirtualFile[] = [{path: "data/startup.tjs", data: Buffer.from("startup")}, {path: "data/scenario/a.ks", data: story},
  {path: "ui_font/f.ttf", data: font}];

it("materializes an explicitly configured external layout-3 package beside the executable", async () => {
  const exe = virtualBoxExecutable(["pack_*.dat", "missing.dat"], virtualBoxPackage([])).bytes;
  const request = await input({"game/run.exe": exe, "game/pack_a.dat": virtualBoxPackage(files), "game/data.xp3": Buffer.from("xp3"),
    "other/pack_b.dat": virtualBoxPackage([{path: "data/x.ks", data: Buffer.from("x")}])});
  const result = await runNormalization(request, normalizers);
  const keys = result.files.map(file => file.logicalKey);
  expect(keys).toEqual(expect.arrayContaining(["game/data/startup.tjs", "game/data/scenario/a.ks", "game/ui_font/f.ttf",
    "game/run.exe", "game/pack_a.dat", "game/data.xp3", "other/pack_b.dat"]));
  expect(keys).not.toContain("game/data/x.ks");
  expect(await read(request, "game/data/scenario/a.ks")).toEqual(story);
  expect(await read(request, "game/ui_font/f.ttf")).toEqual(font);
  expect(await read(request, "game/run.exe")).toEqual(exe);
});

it("reads full-mask PE32 configuration and indexed 64KiB aPLib payload blocks", async () => {
  const payload = Buffer.from("translated byte stream\n".repeat(7000));
  const exe = virtualBoxExecutable(["patch.dat"], virtualBoxPackage([
    {path: "scene/opening.cst", data: payload, compressed: true},
  ]), {fullMasks: true}).bytes;
  const request = await input({"run.exe": exe});
  const result = await runNormalization(request, normalizers);
  expect(result.files.map(file => file.logicalKey)).toContain("scene/opening.cst");
  expect(await read(request, "scene/opening.cst")).toEqual(payload);
  expect(await read(request, "run.exe")).toEqual(exe);
});

it("supports EVB File Action 3 (prefer disk), bare relative masks, and non-eax full-mask list add", async () => {
  const virtualOnly = Buffer.from("from-virtual-action-3"), diskKept = Buffer.from("existing-physical");
  const pack = virtualBoxPackage([
    {path: "Project/new.tjs", data: virtualOnly, fileAction: 3},
    {path: "Project/kept.tjs", data: Buffer.from("virtual-ignored"), fileAction: 3},
  ]);
  const exe = virtualBoxExecutable(["ext.chs"], virtualBoxPackage([]), {fullMasks: true, prefix: "", fullMaskReg: 7}).bytes;
  const request = await input({"game_chs.exe": exe, "ext.chs": pack, "Project/kept.tjs": diskKept});
  const result = await runNormalization(request, normalizers);
  expect(await read(request, "Project/new.tjs")).toEqual(virtualOnly);
  expect(result.files.find(file => file.logicalKey === "Project/kept.tjs")?.sha256).toBe(sha(diskKept));
});

it("coalesces byte-identical EVB wrappers and isolates multi-launcher KiriKiri packages into .retrom/patches", async () => {
  const shared = virtualBoxPackage([{path: "Project/common.ks", data: Buffer.from("shared-cn")}], {timestamp: 10});
  const dlExe = virtualBoxExecutable(["*.pck"], virtualBoxPackage([]), {fullMasks: true}).bytes;
  const pakExe = virtualBoxExecutable(["*.pck"], virtualBoxPackage([{path: "Project/default.tjs", data: Buffer.from("pak-init")}], {timestamp: 20}), {fullMasks: true}).bytes;
  const request = await input({
    "dl_a.exe": dlExe,
    "dl_b.exe": Buffer.from(dlExe),
    "pak_a.exe": pakExe,
    "pak_b.exe": Buffer.from(pakExe),
    "chsdata.pck": shared,
    "data.xp3": Buffer.from("base"),
  });
  const result = await runNormalization(request, normalizers);
  const keys = result.files.map(file => file.logicalKey);
  expect(keys).toEqual(expect.arrayContaining([
    ".retrom/patches/dl_a.exe/Project/common.ks",
    ".retrom/launches/dl_a.exe.json",
    ".retrom/patches/pak_a.exe/Project/common.ks",
    ".retrom/patches/pak_a.exe/Project/default.tjs",
    ".retrom/launches/pak_a.exe.json",
  ]));
  expect(keys).not.toContain(".retrom/launches/dl_b.exe.json");
  expect(keys).not.toContain(".retrom/launches/pak_b.exe.json");
  const manifest = JSON.parse((await read(request, ".retrom/launches/pak_a.exe.json")).toString("utf8"));
  expect(manifest).toMatchObject({kind: "KIRIKIRI_RESOURCE_PATCH", version: 1, overlayRoot: ".retrom/patches/pak_a.exe"});
  expect(manifest.resources.map((r: {logicalKey: string}) => r.logicalKey).sort()).toEqual([
    ".retrom/patches/pak_a.exe/Project/common.ks",
    ".retrom/patches/pak_a.exe/Project/default.tjs",
  ]);
});

it("extracts EVB Layout-1 inline payloads with +0x6c full-mask config and isolates single KiriKiri patch launchers beside a sibling EXE", async () => {
  const layout1Pack = virtualBoxPackage([
    {path: "Project/cn.ks", data: Buffer.from("layout1-cn-script")},
    {path: "patch.xp3", data: Buffer.from("XP3-patch-bytes")},
  ], {layout: 1});
  const exe = virtualBoxExecutable([], layout1Pack, {fullMasks: true, fullMaskSizeOffset: 0x6c}).bytes;
  const request = await input({
    "original.exe": Buffer.from("MZ-original-game-launcher"),
    "game_cn.exe": exe,
    "data.xp3": Buffer.from("base-data-xp3"),
  });
  const result = await runNormalization(request, normalizers);
  const keys = result.files.map(file => file.logicalKey);
  expect(keys).toEqual(expect.arrayContaining([
    ".retrom/patches/game_cn.exe/Project/cn.ks",
    ".retrom/patches/game_cn.exe/patch.xp3",
    ".retrom/launches/game_cn.exe.json",
  ]));
  expect(keys).not.toContain("Project/cn.ks");
  expect(await read(request, ".retrom/patches/game_cn.exe/Project/cn.ks")).toEqual(Buffer.from("layout1-cn-script"));
  expect(await read(request, ".retrom/patches/game_cn.exe/patch.xp3")).toEqual(Buffer.from("XP3-patch-bytes"));
  const manifest = JSON.parse((await read(request, ".retrom/launches/game_cn.exe.json")).toString("utf8"));
  expect(manifest).toMatchObject({kind: "KIRIKIRI_RESOURCE_PATCH", version: 1, overlayRoot: ".retrom/patches/game_cn.exe"});
});

it("rejects malformed indexed aPLib offsets rather than copying compressed bytes", async () => {
  const pack = virtualBoxPackage([{path: "scene/a.cst", data: Buffer.alloc(70000, 7), compressed: true}]);
  const metadata = pack.readUInt32LE(64), payload = 68 + metadata;
  pack.writeBigUInt64LE(0n, payload);
  const exe = virtualBoxExecutable([], pack).bytes;
  await expect(runNormalization(await input({"run.exe": exe}), normalizers)).rejects.toThrow("RUNTIME_ENIGMA_INVALID");
});

it("keeps the newest package first and the first same-name record inside a package", async () => {
  const exe = virtualBoxExecutable(["*.dat"], virtualBoxPackage([{path: "data/a.ks", data: Buffer.from("internal")}], {timestamp: 1})).bytes;
  const older = virtualBoxPackage([{path: "data/a.ks", data: Buffer.from("older")}, {path: "data/b.ks", data: Buffer.from("older b")}], {timestamp: 2});
  const newer = virtualBoxPackage([{path: "data/a.ks", data: Buffer.from("newer")}, {path: "DATA/A.KS", data: Buffer.from("dup")}], {timestamp: 3});
  const request = await input({"run.exe": exe, "a.dat": older, "b.dat": newer});
  await runNormalization(request, normalizers);
  expect(await read(request, "data/a.ks")).toEqual(Buffer.from("newer"));
  expect(await read(request, "data/b.ks")).toEqual(Buffer.from("older b"));
});

it("declares replacement of physical files with the same virtual path", async () => {
  const exe = virtualBoxExecutable(["p.dat"], virtualBoxPackage([])).bytes, old = Buffer.from("old");
  const request = await input({"run.exe": exe, "p.dat": virtualBoxPackage(files), "data/startup.tjs": old});
  const result = await runNormalization(request, normalizers);
  expect(await read(request, "data/startup.tjs")).toEqual(Buffer.from("startup"));
  expect(result.normalization?.details).toContainEqual(expect.objectContaining({code: "CONTAINER_FILE_OVERRIDE", member: "data/startup.tjs", sourceSha256: sha(old)}));
});

it("leaves executables without the connected loader and non-package mask matches unchanged", async () => {
  const disconnected = virtualBoxExecutable(["p.dat"], virtualBoxPackage([]), {disconnect: true}).bytes;
  const request = await input({"run.exe": disconnected, "p.dat": virtualBoxPackage(files)});
  const result = await runNormalization(request, normalizers);
  expect(result.files.map(file => file.logicalKey).sort()).toEqual(["p.dat", "run.exe"]);
  const plain = await input({"run.exe": virtualBoxExecutable(["p.dat"], virtualBoxPackage([])).bytes, "p.dat": Buffer.from("not a package")});
  expect((await runNormalization(plain, normalizers)).files.map(file => file.logicalKey).sort()).toEqual(["p.dat", "run.exe"]);
});

it.each([
  ["compressed record", {files: [{path: "a.ks", data: Buffer.from("x"), flags: 1}]}, "RUNTIME_ENIGMA_UNSUPPORTED"],
  ["redirect target", {files: [{path: "a.ks", data: Buffer.from("x"), target: "C:\\x"}]}, "RUNTIME_ENIGMA_UNSUPPORTED"],
  ["other layout", {files, layout: 2}, "RUNTIME_ENIGMA_UNSUPPORTED"],
  ["other virtual root", {files, root: "%SYSTEM%"}, "RUNTIME_ENIGMA_UNSUPPORTED"],
  ["escaping path", {files: [{path: "../escape", data: Buffer.from("x")}]}, "RUNTIME_ENIGMA_PATH_INVALID"],
])("rejects a matched package with %s", async (_, options, code) => {
  const {files: members, ...rest} = options as {files: VirtualFile[]; layout?: number; root?: string};
  const request = await input({"run.exe": virtualBoxExecutable(["p.dat"], virtualBoxPackage([])).bytes, "p.dat": virtualBoxPackage(members, rest)});
  await expect(runNormalization(request, normalizers)).rejects.toThrow(code);
});

it("rejects truncated or trailing metadata and payload ranges outside the filesystem", async () => {
  const pack = virtualBoxPackage(files), exe = virtualBoxExecutable(["p.dat"], virtualBoxPackage([])).bytes;
  const trailing = Buffer.from(pack); trailing.writeUInt32LE(trailing.readUInt32LE(64) + 1, 64);
  await expect(runNormalization(await input({"run.exe": exe, "p.dat": trailing}), normalizers)).rejects.toThrow(/RUNTIME_ENIGMA_/);
  const truncated = Buffer.from(pack); truncated.writeBigUInt64LE(truncated.readBigUInt64LE(32) - 1n, 32);
  await expect(runNormalization(await input({"run.exe": exe, "p.dat": truncated}), normalizers)).rejects.toThrow(/RUNTIME_ENIGMA_/);
});

it("rejects an unsupported configuration prefix after the loader is recognized", async () => {
  const exe = virtualBoxExecutable(["p.dat"], virtualBoxPackage([]), {prefix: "%APPDATA%\\"}).bytes;
  await expect(runNormalization(await input({"run.exe": exe, "p.dat": virtualBoxPackage(files)}), normalizers)).rejects.toThrow("RUNTIME_ENIGMA_UNSUPPORTED");
});

it("materializes PE32+ (x86-64) internal and external virtual files on artemis", async () => {
  const script = Buffer.from("ast = { block_00000 = {} }");
  const movie = Buffer.from("patched movie payload");
  const exe = virtualBoxExecutable64(["video.xp3"], virtualBoxPackage([{path: "script/01_00.ast", data: script}], {timestamp: 10})).bytes;
  const xp3 = virtualBoxPackage([{path: "movie/op.dat", data: movie}], {timestamp: 20});
  const request = await input({"GAME_CHS.exe": exe, "video.xp3": xp3, "movie/op.dat": Buffer.from("original movie")}, "artemis");
  const result = await runNormalization(request, normalizers);
  expect(result.files.map(file => file.logicalKey)).toEqual(
    expect.arrayContaining(["GAME_CHS.exe", "video.xp3", "script/01_00.ast", "movie/op.dat"])
  );
  expect(await read(request, "script/01_00.ast")).toEqual(script);
  expect(await read(request, "movie/op.dat")).toEqual(movie);
  expect(result.normalization?.details).toContainEqual(expect.objectContaining({code: "CONTAINER_FILE_OVERRIDE", member: "movie/op.dat"}));
});

it("leaves disconnected PE32+ executables unchanged and rejects unsupported PE32+ mask prefixes", async () => {
  const disconnected = virtualBoxExecutable64(["video.xp3"], virtualBoxPackage([{path: "script/a.ast", data: Buffer.from("a")}]), {disconnect: true}).bytes;
  const res = await runNormalization(await input({"run.exe": disconnected, "video.xp3": virtualBoxPackage(files)}, "artemis"), normalizers);
  expect(res.files.map(file => file.logicalKey).sort()).toEqual(["run.exe", "video.xp3"]);
  const badPrefix = virtualBoxExecutable64(["video.xp3"], virtualBoxPackage([]), {prefix: "%APPDATA%\\"}).bytes;
  await expect(runNormalization(await input({"run.exe": badPrefix, "video.xp3": virtualBoxPackage(files)}, "artemis"), normalizers)).rejects.toThrow("RUNTIME_ENIGMA_UNSUPPORTED");
});

it("transcodes mixed GBK/Shift-JIS CSV files emitted from SoftPAL EVB patches to UTF-8", async () => {
  const gbkCsv = Buffer.concat([Buffer.from('"'), Buffer.from([0xca, 0xa5, 0xb5, 0xee]), Buffer.from('","'), Buffer.from([0x82, 0xa0]), Buffer.from('"\r\n')]);
  const exe = virtualBoxExecutable([], virtualBoxPackage([
    {path: "csv/TIPS.CSV", data: gbkCsv},
    {path: "TITLE.PGD", data: Buffer.from("pgd-bytes")},
  ])).bytes;
  const request = await input({"data.pac": Buffer.from("base"), "patch_evb.exe": exe}, "softpal");
  const result = await runNormalization(request, normalizers);
  expect(result.normalization?.formatCounts["softpal-evb-patch"]).toBe(1);
  expect((await read(request, ".retrom/patches/patch_evb/csv/TIPS.CSV")).toString("utf8")).toBe('"圣殿","あ"\r\n');
  expect(await read(request, ".retrom/patches/patch_evb/TITLE.PGD")).toEqual(Buffer.from("pgd-bytes"));
});

function buildTextDat(records: [number, Buffer][], encrypt = false): Buffer {
  const header = Buffer.alloc(16);
  header.write("$TEXT_LIST__", 0, "latin1");
  header.writeUInt32LE(records.length, 12);
  const parts: Buffer[] = [header];
  for (const [id, text] of records) {
    const idBuf = Buffer.alloc(4);
    idBuf.writeUInt32LE(id, 0);
    parts.push(idBuf, text, Buffer.from([0]));
  }
  const plain = Buffer.concat(parts);
  if (!encrypt) {return plain;}
  const out = Buffer.from(plain);
  const aligned = (out.length - 16) & ~3;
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

function decodeTextOverrideBin(bytes: Buffer): Map<number, string> {
  expect(bytes.subarray(0, 8).toString("ascii")).toBe("PALTXOV1");
  const count = bytes.readUInt32LE(8);
  const map = new Map<number, string>();
  let pos = 12;
  for (let i = 0; i < count; i++) {
    const id = bytes.readUInt32LE(pos);
    const len = bytes.readUInt32LE(pos + 4);
    pos += 8;
    map.set(id, bytes.subarray(pos, pos + len).toString("utf8"));
    pos += len;
  }
  expect(pos).toBe(bytes.length);
  return map;
}

it("decrypts encrypted mixed GBK/Shift-JIS TEXT.DAT inside SoftPAL EVB patches and emits UTF-8 TEXT_OVERRIDE.BIN", async () => {
  // Base Japanese TEXT.DAT with untranslated Shift-JIS UI tooltip records (including Kanji '履歴' and Katakana 'クイックセーブ').
  const baseRecords: [number, Buffer][] = [
    [0, Buffer.from("DEF_BK_WIDTH", "ascii")],
    [1, Buffer.from([0x97, 0x9a, 0x97, 0xf0])], // SJIS "履歴"
    [2, Buffer.from([0x83, 0x4e, 0x83, 0x43, 0x83, 0x62, 0x83, 0x4e, 0x83, 0x5a, 0x81, 0x5b, 0x83, 0x75])], // SJIS "クイックセーブ"
    [3, Buffer.from([0x82, 0xa0, 0x82, 0xa2, 0x82, 0xa4])], // Original Japanese dialogue
    [4, Buffer.from([0x82, 0xa6, 0x82, 0xa8])],
  ];
  const gbkRecords: [number, Buffer][] = [
    baseRecords[0],
    baseRecords[1], // Untranslated Kanji tooltip preserved in Shift-JIS
    baseRecords[2], // Untranslated Katakana tooltip preserved in Shift-JIS
    // GBK translated dialogue: "在一条平平无奇的胡同里" / "发生了一起车辆相撞的事故"
    [3, Buffer.from([0xd4, 0xda, 0xd2, 0xbb, 0xcc, 0xf5, 0xc6, 0xbd, 0xc6, 0xbd, 0xce, 0xde, 0xc6, 0xe6, 0xb5, 0xc4, 0xba, 0xfa, 0xcd, 0xac, 0xc0, 0xef])],
    [4, Buffer.from([0xb7, 0xa2, 0xc9, 0xfa, 0xc1, 0xcb, 0xd2, 0xbb, 0xc6, 0xf0, 0xb3, 0xb5, 0xc1, 0xbe, 0xcf, 0xe0, 0xd7, 0xb2, 0xb5, 0xc4, 0xca, 0xc2, 0xb9, 0xca])],
  ];
  const plainTextDat = buildTextDat(gbkRecords, false);
  const encryptedTextDat = buildTextDat(gbkRecords, true);
  const exe = virtualBoxExecutable([], virtualBoxPackage([
    {path: "patch/SCRIPT.SRC", data: Buffer.from("Sv20script")},
    {path: "patch/TEXT.DAT", data: encryptedTextDat},
  ])).bytes;
  const request = await input({
    "data/TEXT.DAT": buildTextDat(baseRecords, false),
    "SCRIPT.SRC": Buffer.from("Sv20base"),
    "game_cn.exe": exe,
  }, "softpal");
  const result = await runNormalization(request, normalizers);
  expect(result.normalization?.formatCounts["softpal-evb-patch"]).toBe(1);
  expect(await read(request, ".retrom/patches/game_cn/patch/TEXT.DAT")).toEqual(plainTextDat);
  const manifest = JSON.parse((await read(request, ".retrom/launches/game_cn.json")).toString("utf8"));
  expect(manifest.textEncoding).toBe("utf8");
  const overrides = decodeTextOverrideBin(await read(request, ".retrom/patches/game_cn/TEXT_OVERRIDE.BIN"));
  expect(overrides.has(0)).toBe(false); // Pure ASCII left directly in TEXT.DAT
  expect(overrides.get(1)).toBe("履歴");
  expect(overrides.get(2)).toBe("クイックセーブ");
  expect(overrides.get(3)).toBe("在一条平平无奇的胡同里");
  expect(overrides.get(4)).toBe("发生了一起车辆相撞的事故");
});

it("falls back to gbk textEncoding when a GBK TEXT.DAT has duplicate record ids", async () => {
  const dupRecords: [number, Buffer][] = [
    [0, Buffer.from("DEF_BK_WIDTH", "ascii")],
    [1, Buffer.from([0xd4, 0xda, 0xd2, 0xbb, 0xcc, 0xf5, 0xc6, 0xbd, 0xc6, 0xbd, 0xce, 0xde, 0xc6, 0xe6, 0xb5, 0xc4, 0xba, 0xfa, 0xcd, 0xac, 0xc0, 0xef])],
    [1, Buffer.from([0xb7, 0xa2, 0xc9, 0xfa, 0xc1, 0xcb, 0xd2, 0xbb, 0xc6, 0xf0, 0xb3, 0xb5, 0xc1, 0xbe, 0xcf, 0xe0, 0xd7, 0xb2, 0xb5, 0xc4, 0xca, 0xc2, 0xb9, 0xca])],
  ];
  const exe = virtualBoxExecutable([], virtualBoxPackage([{path: "patch/TEXT.DAT", data: buildTextDat(dupRecords, true)}])).bytes;
  const request = await input({"data.pac": Buffer.from("base"), "dup_gbk.exe": exe}, "softpal");
  await runNormalization(request, normalizers);
  const manifest = JSON.parse((await read(request, ".retrom/launches/dup_gbk.json")).toString("utf8"));
  expect(manifest.textEncoding).toBe("gbk");
  expect(manifest.resources.some((r: {logicalKey: string}) => r.logicalKey.endsWith("TEXT_OVERRIDE.BIN"))).toBe(false);
});

it("detects utf8 and sjis encodings for raw TEXT.DAT in SoftPAL EVB patches", async () => {
  const utf8Dat = buildTextDat([
    [0, Buffer.from("DEF_BK_WIDTH", "ascii")],
    [1, Buffer.from("在一条平平无奇的胡同里。", "utf8")],
  ], true);
  const utf8Exe = virtualBoxExecutable([], virtualBoxPackage([{path: "patch/TEXT.DAT", data: utf8Dat}])).bytes;
  const utf8Req = await input({"data.pac": Buffer.from("base"), "patch_utf8.exe": utf8Exe}, "softpal");
  await runNormalization(utf8Req, normalizers);
  const utf8Manifest = JSON.parse((await read(utf8Req, ".retrom/launches/patch_utf8.json")).toString("utf8"));
  expect(utf8Manifest.textEncoding).toBe("utf8");

  // Shift-JIS kana dialogue: "こんにちは、世界！"
  const sjisDat = buildTextDat([
    [0, Buffer.from("DEF_BK_WIDTH", "ascii")],
    [1, Buffer.from([0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd, 0x81, 0x41, 0x90, 0xa2, 0x8a, 0x45])],
  ], true);
  const sjisExe = virtualBoxExecutable([], virtualBoxPackage([{path: "patch/TEXT.DAT", data: sjisDat}])).bytes;
  const sjisReq = await input({"data.pac": Buffer.from("base"), "patch_sjis.exe": sjisExe}, "softpal");
  await runNormalization(sjisReq, normalizers);
  const sjisManifest = JSON.parse((await read(sjisReq, ".retrom/launches/patch_sjis.json")).toString("utf8"));
  expect(sjisManifest.textEncoding).toBe("sjis");
});
