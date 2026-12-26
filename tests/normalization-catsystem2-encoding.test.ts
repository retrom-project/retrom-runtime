// @vitest-environment node
import {createHash} from "node:crypto";
import {mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {deflateSync} from "node:zlib";
import {afterEach, expect, it} from "vitest";
import {classifyCatSceneDialogueBytes, extractCatSceneDialogueSlices} from "../scripts/normalization/catsystem2-encoding.mjs";
import {runNormalization} from "../scripts/normalization/pipeline.mjs";
import {normalizers} from "../scripts/normalization/registry.mjs";
import {virtualBoxExecutable, virtualBoxPackage} from "./normalization-enigma-virtualbox-fixture.js";

const roots: string[] = [];
afterEach(async () => {await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})));});
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

function buildCatScene(lines: Array<{kind: number; raw: Buffer}>, compressed = true): Buffer {
  const stringChunks: Buffer[] = [];
  const offsets: number[] = [];
  let cursor = 0;
  for (const line of lines) {
    offsets.push(cursor);
    const entry = Buffer.concat([Buffer.from([0x01, line.kind]), line.raw, Buffer.from([0x00])]);
    stringChunks.push(entry);
    cursor += entry.length;
  }
  const blockTable = Buffer.alloc(8);
  blockTable.writeUInt32LE(lines.length, 0);
  blockTable.writeUInt32LE(0, 4);
  const offsetTable = Buffer.alloc(offsets.length * 4);
  offsets.forEach((off, idx) => offsetTable.writeUInt32LE(off, idx * 4));
  const stringTable = Buffer.concat(stringChunks);
  const inner = Buffer.concat([blockTable, offsetTable, stringTable]);
  const bodyHead = Buffer.alloc(16);
  bodyHead.writeUInt32LE(inner.length, 0);
  bodyHead.writeUInt32LE(1, 4);
  bodyHead.writeUInt32LE(blockTable.length, 8);
  bodyHead.writeUInt32LE(blockTable.length + offsetTable.length, 12);
  const body = Buffer.concat([bodyHead, inner]);
  const payload = compressed ? deflateSync(body) : body;
  const header = Buffer.alloc(16);
  header.write("CatScene", 0, "latin1");
  header.writeUInt32LE(compressed ? payload.length : 0, 8);
  header.writeUInt32LE(body.length, 12);
  return Buffer.concat([header, payload]);
}

function buildUnencryptedKif(entries: Array<{name: string; data: Buffer}>): Buffer {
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
  const root = await mkdtemp(join(tmpdir(), "cs2-encoding-"));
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
  return {platformId: "catsystem2", files, locators, outputRoot};
}

// GBK dialogue lines ("在一条平平无奇的胡同里。", "发生了一起车辆相撞的事故，大家都吓了一跳！")
const gbkLineA = Buffer.from([0xd4, 0xda, 0xd2, 0xbb, 0xcc, 0xf5, 0xc6, 0xbd, 0xc6, 0xbd, 0xce, 0xde, 0xc6, 0xe6, 0xb5, 0xc4, 0xba, 0xfa, 0xcd, 0xac, 0xc0, 0xef, 0xa1, 0xa3]);
const gbkLineB = Buffer.from([0xb7, 0xa2, 0xc9, 0xfa, 0xc1, 0xcb, 0xd2, 0xbb, 0xc6, 0xf0, 0xb3, 0xb5, 0xc1, 0xbe, 0xcf, 0xe0, 0xd7, 0xb2, 0xb5, 0xc4, 0xca, 0xc2, 0xb9, 0xca, 0xa3, 0xac, 0xb4, 0xf3, 0xbc, 0xd2, 0xb6, 0xbc, 0xcf, 0xc5, 0xc1, 0xcb, 0xd2, 0xbb, 0xcc, 0xf8, 0xa3, 0xa1]);

// Shift_JIS Japanese dialogue with dense hiragana/katakana ("こんにちは、今日はとてもいい天気ですね。「ありがとう」")
const sjisLineA = Buffer.from([0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd, 0x81, 0x41, 0x8d, 0xa1, 0x93, 0xfa, 0x82, 0xcd, 0x82, 0xc6, 0x82, 0xc4, 0x82, 0xe0, 0x82, 0xa2, 0x82, 0xa2, 0x93, 0x56, 0x8b, 0x43, 0x82, 0xc5, 0x82, 0xb7, 0x82, 0xcb, 0x81, 0x42]);
const sjisLineB = Buffer.from([0x81, 0x75, 0x82, 0xa0, 0x82, 0xe8, 0x82, 0xaa, 0x82, 0xc6, 0x82, 0xa4, 0x81, 0x76, 0x83, 0x5a, 0x81, 0x5b, 0x83, 0x75, 0x82, 0xb5, 0x82, 0xdc, 0x82, 0xb7, 0x81, 0x42]);

// Font-remapped CP932: valid Shift_JIS Kanji + CP932 punctuation (「」、。), zero kana
const remappedCp932Line = Buffer.concat([
  Buffer.from([0x81, 0x75]), // 「
  Buffer.from([0x88, 0x9f, 0x88, 0xa0, 0x88, 0xa1, 0x89, 0x40, 0x89, 0x41, 0x8a, 0x40, 0x8b, 0x40, 0x8c, 0x40, 0x8d, 0x40, 0x8e, 0x40]),
  Buffer.from([0x81, 0x41]), // 、
  Buffer.from([0x8f, 0x40, 0x90, 0x40, 0x91, 0x40, 0x92, 0x40, 0x93, 0x40, 0x94, 0x40, 0x95, 0x40, 0x96, 0x40, 0x97, 0x40, 0x98, 0x40]),
  Buffer.from([0x81, 0x42, 0x81, 0x76]), // 。」
]);

it("extracts and classifies UTF-8, GBK, standard CP932, and font-remapped CP932 CatScene scripts", () => {
  const utf8Cst = buildCatScene([
    {kind: 0x30, raw: Buffer.from("cg 01", "ascii")},
    {kind: 0x21, raw: Buffer.from("女主角", "utf8")},
    {kind: 0x20, raw: Buffer.from("今天天气真好，我们一起去海边散步吧！", "utf8")},
    {kind: 0x20, raw: Buffer.from("好的，我已经把行李都收拾整齐了。", "utf8")},
  ]);
  expect(classifyCatSceneDialogueBytes(extractCatSceneDialogueSlices(utf8Cst))).toMatchObject({
    encoding: "utf8",
    isFontRemappedCp932: false,
  });

  const gbkCst = buildCatScene([
    {kind: 0x20, raw: gbkLineA},
    {kind: 0x20, raw: gbkLineB},
  ], false);
  expect(classifyCatSceneDialogueBytes(extractCatSceneDialogueSlices(gbkCst))).toMatchObject({
    encoding: "gbk",
    isFontRemappedCp932: false,
  });

  const sjisCst = buildCatScene([
    {kind: 0x20, raw: sjisLineA},
    {kind: 0x20, raw: sjisLineB},
  ]);
  expect(classifyCatSceneDialogueBytes(extractCatSceneDialogueSlices(sjisCst))).toMatchObject({
    encoding: "cp932",
    isFontRemappedCp932: false,
  });

  const remappedCst = buildCatScene([
    {kind: 0x20, raw: remappedCp932Line},
    {kind: 0x20, raw: remappedCp932Line},
  ]);
  expect(classifyCatSceneDialogueBytes(extractCatSceneDialogueSlices(remappedCst))).toMatchObject({
    encoding: "cp932",
    isFontRemappedCp932: true,
  });

  expect(extractCatSceneDialogueSlices(Buffer.from("not-a-catscene"))).toEqual([]);
});

it("emits textEncoding on CatSystem2 EVB overlays for loose GBK .cst, KIF UTF-8 .cst, and font-remapped CP932 without false positives on Shift_JIS", async () => {
  const gbkCst = buildCatScene([{kind: 0x20, raw: gbkLineA}, {kind: 0x20, raw: gbkLineB}]);
  const utf8Cst = buildCatScene([
    {kind: 0x21, raw: Buffer.from("女主角", "utf8")},
    {kind: 0x20, raw: Buffer.from("今天天气真好，我们一起去海边散步吧！", "utf8")},
    {kind: 0x20, raw: Buffer.from("好的，我已经把行李都收拾整齐了。", "utf8")},
  ]);
  const sjisCst = buildCatScene([{kind: 0x20, raw: sjisLineA}, {kind: 0x20, raw: sjisLineB}]);
  const remappedCst = buildCatScene([{kind: 0x20, raw: remappedCp932Line}, {kind: 0x20, raw: remappedCp932Line}]);

  // 1. Loose GBK .cst in EVB overlay (like Grisaia2_cn.cpk) -> textEncoding: "gbk"
  const gbkReq = await createInput({
    "startup.xml": Buffer.from("<startup/>"),
    "scene.int": buildUnencryptedKif([{name: "01.cst", data: sjisCst}]),
    "game_cn.exe": virtualBoxExecutable([], virtualBoxPackage([{path: "scene/01.cst", data: gbkCst}])).bytes,
  });
  await runNormalization(gbkReq, normalizers);
  const gbkManifest = JSON.parse(await readFile(join(gbkReq.outputRoot, ".retrom/launches/game_cn.exe.json"), "utf8"));
  expect(gbkManifest.textEncoding).toBe("gbk");

  // 2. KIF archive update04.int containing UTF-8 .cst -> textEncoding: "utf8" (and beats older update01.int SJIS)
  const utf8Req = await createInput({
    "startup.xml": Buffer.from("<startup/>"),
    "scene.int": buildUnencryptedKif([{name: "01.cst", data: sjisCst}]),
    "game_u8.exe": virtualBoxExecutable([], virtualBoxPackage([
      {path: "update01.int", data: buildUnencryptedKif([{name: "01.cst", data: sjisCst}])},
      {path: "update04.int", data: buildUnencryptedKif([{name: "01.cst", data: utf8Cst}])},
    ])).bytes,
  });
  await runNormalization(utf8Req, normalizers);
  const utf8Manifest = JSON.parse(await readFile(join(utf8Req.outputRoot, ".retrom/launches/game_u8.exe.json"), "utf8"));
  expect(utf8Manifest.textEncoding).toBe("utf8");

  // 3. Ordinary Shift_JIS .cst without bundled font -> textEncoding omitted (no false positive)
  const sjisReq = await createInput({
    "startup.xml": Buffer.from("<startup/>"),
    "scene.int": buildUnencryptedKif([{name: "01.cst", data: sjisCst}]),
    "game_jp.exe": virtualBoxExecutable([], virtualBoxPackage([{path: "scene/01.cst", data: sjisCst}])).bytes,
  });
  await runNormalization(sjisReq, normalizers);
  const sjisManifest = JSON.parse(await readFile(join(sjisReq.outputRoot, ".retrom/launches/game_jp.exe.json"), "utf8"));
  expect(sjisManifest.textEncoding).toBeUndefined();

  // 4. Font-remapped CP932 .cst paired with bundled .otf font -> textEncoding: "cp932" + fontPath
  const cp932FontReq = await createInput({
    "startup.xml": Buffer.from("<startup/>"),
    "scene.int": buildUnencryptedKif([{name: "01.cst", data: sjisCst}]),
    "game_font.exe": virtualBoxExecutable([], virtualBoxPackage([
      {path: "custom.otf", data: Buffer.concat([Buffer.from("OTTO", "ascii"), Buffer.alloc(32)])},
      {path: "scene/01.cst", data: remappedCst},
    ])).bytes,
  });
  await runNormalization(cp932FontReq, normalizers);
  const cp932Manifest = JSON.parse(await readFile(join(cp932FontReq.outputRoot, ".retrom/launches/game_font.exe.json"), "utf8"));
  expect(cp932Manifest.textEncoding).toBe("cp932");
  expect(cp932Manifest.fontPath).toBe(".retrom/patches/game_font.exe/custom.otf");
});
