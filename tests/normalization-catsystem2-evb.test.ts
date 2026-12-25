// @vitest-environment node
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {deflateSync} from "node:zlib";
import {afterEach, expect, it} from "vitest";
import {CATSYSTEM2_MEDIA_MANIFEST} from "../scripts/normalization/catsystem2-media.mjs";
import {runNormalization} from "../scripts/normalization/pipeline.mjs";
import {normalizers} from "../scripts/normalization/registry.mjs";
import {virtualBoxExecutable, virtualBoxPackage} from "./normalization-enigma-virtualbox-fixture.js";

const roots: string[] = [];
afterEach(async () => {await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})));});
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

function buildCatSceneUtf8(lines: string[]): Buffer {
  const stringChunks: Buffer[] = [];
  const offsets: number[] = [];
  let cursor = 0;
  for (const text of lines) {
    offsets.push(cursor);
    const entry = Buffer.concat([Buffer.from([0x01, 0x20]), Buffer.from(text, "utf8"), Buffer.from([0x00])]);
    stringChunks.push(entry);
    cursor += entry.length;
  }
  const blockTable = Buffer.alloc(8);
  blockTable.writeUInt32LE(lines.length, 0);
  const offsetTable = Buffer.alloc(offsets.length * 4);
  offsets.forEach((off, idx) => offsetTable.writeUInt32LE(off, idx * 4));
  const inner = Buffer.concat([blockTable, offsetTable, Buffer.concat(stringChunks)]);
  const bodyHead = Buffer.alloc(16);
  bodyHead.writeUInt32LE(inner.length, 0);
  bodyHead.writeUInt32LE(1, 4);
  bodyHead.writeUInt32LE(blockTable.length, 8);
  bodyHead.writeUInt32LE(blockTable.length + offsetTable.length, 12);
  const body = Buffer.concat([bodyHead, inner]);
  const payload = deflateSync(body);
  const header = Buffer.alloc(16);
  header.write("CatScene", 0, "latin1");
  header.writeUInt32LE(payload.length, 8);
  header.writeUInt32LE(body.length, 12);
  return Buffer.concat([header, payload]);
}

function buildKif(entries: Array<{name: string; data: Buffer}>): Buffer {
  const header = Buffer.alloc(8);
  header.write("KIF\0", 0, "latin1");
  header.writeUInt32LE(entries.length, 4);
  let dataOffset = 8 + entries.length * 72;
  const table = Buffer.alloc(entries.length * 72);
  entries.forEach((entry, idx) => {
    const at = idx * 72;
    Buffer.from(entry.name, "latin1").copy(table, at, 0, 63);
    table.writeUInt32LE(dataOffset, at + 64);
    table.writeUInt32LE(entry.data.length, at + 68);
    dataOffset += entry.data.length;
  });
  return Buffer.concat([header, table, ...entries.map(e => e.data)]);
}

async function createInput(members: Record<string, Buffer>) {
  const root = await mkdtemp(join(tmpdir(), "cs2-evb11-"));
  roots.push(root);
  const outputRoot = join(root, "output");
  await mkdir(outputRoot);
  const files: {logicalKey: string; name: string; sha256: string; sizeBytes: number}[] = [];
  const locators: Record<string, {path: string; offset: number; sizeBytes: number}> = {};
  let index = 0;
  for (const [logicalKey, bytes] of Object.entries(members)) {
    const path = join(root, `src-${index++}`);
    await writeFile(path, bytes);
    files.push({logicalKey, name: logicalKey.split("/").at(-1)!, sha256: sha(bytes), sizeBytes: bytes.length});
    locators[logicalKey] = {path, offset: 0, sizeBytes: bytes.length};
  }
  return {platformId: "catsystem2", files, locators, outputRoot, root};
}

it("unpacks EVB 11.x layout external packages, maps patched <6-char>??.INT sibling KIFs into updateNN.int, detects UTF-8, and transcodes overlay videos", async () => {
  const sampleDir = await mkdtemp(join(tmpdir(), "cs2-evb11-vid-"));
  roots.push(sampleDir);
  const mpgPath = join(sampleDir, "op.mpg");
  execFileSync("ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "color=c=blue:s=160x120:d=0.4:r=25",
    "-c:v", "mpeg1video", "-b:v", "400k", mpgPath,
  ]);
  const mpgBytes = await readFile(mpgPath);

  const utf8Cst = buildCatSceneUtf8([
    "今天天气真好，我们一起去海边散步吧！",
    "好的，我已经把行李都收拾整齐了。",
  ]);
  const startupXml = Buffer.from(
    "<?xml version=\"1.0\"?><startup><INT><int00><name>movie</name><int>movie.int</int><dir>movie</dir></int00></INT></startup>",
    "ascii",
  );
  const chsConfig = virtualBoxPackage([
    {path: "config/startup.xml", data: startupXml},
    {path: "language_cn.txt", data: Buffer.from("cn", "utf8")},
  ]);
  const rdata = Buffer.concat([Buffer.alloc(32), Buffer.from("cndate??.INT\0", "utf16le"), Buffer.alloc(32)]);
  const exe = virtualBoxExecutable(["chsconfig.int"], virtualBoxPackage([]), {evb11: true, rdata}).bytes;
  const cndate04 = buildKif([{name: "01.cst", data: utf8Cst}]);
  const cndate05 = buildKif([{name: "ama2p_op.mpg", data: mpgBytes}]);

  const request = await createInput({
    "startup.xml": startupXml,
    "movie.int": Buffer.from("stub-not-kif"),
    "chs_launcher.exe": exe,
    "chsconfig.int": chsConfig,
    "cndate04.int": cndate04,
    "cndate05.int": cndate05,
    "cndate06.int": Buffer.from("not-a-kif-archive-ignored"),
  });

  const result = await runNormalization(request, normalizers);
  const keys = result.files.map(file => file.logicalKey);
  expect(keys).toEqual(expect.arrayContaining([
    "chs_launcher.exe",
    "chsconfig.int",
    "cndate04.int",
    "cndate05.int",
    "cndate06.int",
    ".retrom/patches/chs_launcher.exe/config/startup.xml",
    ".retrom/patches/chs_launcher.exe/language_cn.txt",
    ".retrom/patches/chs_launcher.exe/update04.int",
    ".retrom/patches/chs_launcher.exe/update05.int",
    ".retrom/launches/chs_launcher.exe.json",
    CATSYSTEM2_MEDIA_MANIFEST,
  ]));
  expect(keys).not.toContain(".retrom/patches/chs_launcher.exe/update06.int");

  expect(await readFile(join(request.outputRoot, ".retrom/patches/chs_launcher.exe/update04.int"))).toEqual(cndate04);
  expect(await readFile(join(request.outputRoot, ".retrom/patches/chs_launcher.exe/update05.int"))).toEqual(cndate05);

  const manifest = JSON.parse(await readFile(join(request.outputRoot, ".retrom/launches/chs_launcher.exe.json"), "utf8"));
  expect(manifest).toMatchObject({
    kind: "CATSYSTEM2_RESOURCE_PATCH",
    version: 1,
    overlayRoot: ".retrom/patches/chs_launcher.exe",
    textEncoding: "utf8",
  });
  expect(manifest.sourceFiles.map((s: {logicalKey: string}) => s.logicalKey)).toEqual([
    "chs_launcher.exe",
    "chsconfig.int",
    "cndate04.int",
    "cndate05.int",
  ]);

  const mediaManifest = JSON.parse(await readFile(join(request.outputRoot, CATSYSTEM2_MEDIA_MANIFEST), "utf8"));
  const overlayRecord = mediaManifest.records.find((r: {sources: string[]}) =>
    r.sources.includes("update05.int/ama2p_op.mpg"));
  expect(overlayRecord).toBeDefined();
  expect(overlayRecord.sources).toEqual(expect.arrayContaining([
    "update05.int/ama2p_op.mpg",
    "movie.int/ama2p_op.mpg",
    "ama2p_op.mpg",
  ]));
}, 45000);

it("remaps sibling KIF slots past existing base updateNN.int in order and ignores standard update??.INT", async () => {
  const utf8Cst = buildCatSceneUtf8([
    "今天天气真好，我们一起去海边散步吧！",
    "好的，我已经把行李都收拾整齐了。",
  ]);
  const rdataCustom = Buffer.concat([Buffer.alloc(16), Buffer.from("patchx??.int\0", "ascii"), Buffer.alloc(16)]);
  const exeCustom = virtualBoxExecutable([], virtualBoxPackage([{path: "language_cn.txt", data: Buffer.from("cn")}]), {
    evb11: true,
    rdata: rdataCustom,
  }).bytes;
  const p02 = buildKif([{name: "a.cst", data: utf8Cst}]);
  const p04 = buildKif([{name: "b.cst", data: utf8Cst}]);
  const base04 = buildKif([{name: "base.cst", data: Buffer.from("stub")}]);

  const reqCollision = await createInput({
    "startup.xml": Buffer.from("<startup/>"),
    "update04.int": base04,
    "game_cn.exe": exeCustom,
    "patchx02.int": p02,
    "patchx04.int": p04,
  });
  const resCollision = await runNormalization(reqCollision, normalizers);
  const collisionKeys = resCollision.files.map(f => f.logicalKey);
  expect(collisionKeys).toEqual(expect.arrayContaining([
    ".retrom/patches/game_cn.exe/update05.int",
    ".retrom/patches/game_cn.exe/update06.int",
  ]));
  expect(await readFile(join(reqCollision.outputRoot, ".retrom/patches/game_cn.exe/update05.int"))).toEqual(p02);
  expect(await readFile(join(reqCollision.outputRoot, ".retrom/patches/game_cn.exe/update06.int"))).toEqual(p04);

  // Standard "update??.INT" must NOT remap sibling updateNN.int files.
  const rdataDefault = Buffer.concat([Buffer.alloc(16), Buffer.from("update??.INT\0", "utf16le"), Buffer.alloc(16)]);
  const exeDefault = virtualBoxExecutable([], virtualBoxPackage([{path: "language_cn.txt", data: Buffer.from("cn")}]), {
    evb11: true,
    rdata: rdataDefault,
  }).bytes;
  const reqDefault = await createInput({
    "startup.xml": Buffer.from("<startup/>"),
    "update04.int": base04,
    "game_std.exe": exeDefault,
  });
  const resDefault = await runNormalization(reqDefault, normalizers);
  expect(resDefault.files.map(f => f.logicalKey)).not.toContain(".retrom/patches/game_std.exe/update04.int");
  expect(resDefault.files.map(f => f.logicalKey)).not.toContain(".retrom/patches/game_std.exe/update05.int");
});

it("coalesces byte-identical CatSystem2 EVB patch copies in a backup subfolder into the project-root launcher", async () => {
  const gbkLineA = Buffer.from([0xd4, 0xda, 0xd2, 0xbb, 0xcc, 0xf5, 0xc6, 0xbd, 0xc6, 0xbd, 0xce, 0xde, 0xc6, 0xe6, 0xb5, 0xc4, 0xba, 0xfa, 0xcd, 0xac, 0xc0, 0xef, 0xa1, 0xa3]);
  const gbkLineB = Buffer.from([0xb7, 0xa2, 0xc9, 0xfa, 0xc1, 0xcb, 0xd2, 0xbb, 0xc6, 0xf0, 0xb3, 0xb5, 0xc1, 0xbe, 0xcf, 0xe0, 0xd7, 0xb2, 0xb5, 0xc4, 0xca, 0xc2, 0xb9, 0xca, 0xa3, 0xac, 0xb4, 0xf3, 0xbc, 0xd2, 0xb6, 0xbc, 0xcf, 0xc5, 0xc1, 0xcb, 0xd2, 0xbb, 0xcc, 0xf8, 0xa3, 0xa1]);
  const stringChunks: Buffer[] = [];
  const offsets: number[] = [];
  let cursor = 0;
  for (const raw of [gbkLineA, gbkLineB]) {
    offsets.push(cursor);
    const entry = Buffer.concat([Buffer.from([0x01, 0x20]), raw, Buffer.from([0x00])]);
    stringChunks.push(entry);
    cursor += entry.length;
  }
  const blockTable = Buffer.alloc(8);
  blockTable.writeUInt32LE(2, 0);
  const offsetTable = Buffer.alloc(offsets.length * 4);
  offsets.forEach((off, idx) => offsetTable.writeUInt32LE(off, idx * 4));
  const inner = Buffer.concat([blockTable, offsetTable, Buffer.concat(stringChunks)]);
  const bodyHead = Buffer.alloc(16);
  bodyHead.writeUInt32LE(inner.length, 0);
  bodyHead.writeUInt32LE(1, 4);
  bodyHead.writeUInt32LE(blockTable.length, 8);
  bodyHead.writeUInt32LE(blockTable.length + offsetTable.length, 12);
  const body = Buffer.concat([bodyHead, inner]);
  const payload = deflateSync(body);
  const header = Buffer.alloc(16);
  header.write("CatScene", 0, "latin1");
  header.writeUInt32LE(payload.length, 8);
  header.writeUInt32LE(body.length, 12);
  const gbkCst = Buffer.concat([header, payload]);

  const cpk = virtualBoxPackage([{path: "scene/01.cst", data: gbkCst}]);
  const exe = virtualBoxExecutable(["patch_cn.cpk"], virtualBoxPackage([])).bytes;
  const request = await createInput({
    "game/game.exe": Buffer.from("MZ-base"),
    "game/startup.xml": Buffer.from("<startup/>"),
    "game/patch_cn.exe": exe,
    "game/patch_cn.cpk": cpk,
    "game/backup_patch/patch_cn.exe": Buffer.from(exe),
    "game/backup_patch/patch_cn.cpk": Buffer.from(cpk),
  });
  const result = await runNormalization(request, normalizers);
  const launches = result.files.filter(f => f.logicalKey.includes(".retrom/launches/"));
  expect(launches.map(f => f.logicalKey)).toEqual(["game/.retrom/launches/patch_cn.exe.json"]);
  const manifest = JSON.parse(await readFile(join(request.outputRoot, "game/.retrom/launches/patch_cn.exe.json"), "utf8"));
  expect(manifest).toMatchObject({
    kind: "CATSYSTEM2_RESOURCE_PATCH",
    overlayRoot: "game/.retrom/patches/patch_cn.exe",
    textEncoding: "gbk",
  });
  expect(manifest.sourceFiles.map((s: {logicalKey: string}) => s.logicalKey)).toEqual([
    "game/patch_cn.cpk",
    "game/patch_cn.exe",
  ]);
});
