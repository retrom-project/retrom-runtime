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
import {configureHostInput, prepareHostInput} from "../scripts/runtime-host-input.mjs";
import {hostLaunchOptions} from "../scripts/runtime-kirikiri-patches.mjs";
import {configureRuntime} from "../src/runtime/configure.js";
import {prepareRuntime} from "../src/runtime/prepare.js";
import {virtualBoxExecutable, virtualBoxPackage} from "./normalization-enigma-virtualbox-fixture.js";

const roots: string[] = [];
afterEach(async () => {await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})));});
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const directory = {platformId: "catsystem2", defaultCoreId: "catsystem2_web", allowedCoreIds: ["catsystem2_web"]};
const fingerprints = {"retrom-runtime/catsystem2": "e".repeat(64)};

const otfBytes = Buffer.concat([Buffer.from("OTTO", "ascii"), Buffer.alloc(64, 0x11)]);
const ttfBytes = Buffer.concat([Buffer.from([0x00, 0x01, 0x00, 0x00]), Buffer.alloc(64, 0x22)]);

function buildCatScene(lines: Buffer[]): Buffer {
  const stringChunks: Buffer[] = [];
  const offsets: number[] = [];
  let cursor = 0;
  for (const raw of lines) {
    offsets.push(cursor);
    const entry = Buffer.concat([Buffer.from([0x01, 0x20]), raw, Buffer.from([0x00])]);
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

function buildImportDll(importNames: string[]): Buffer {
  const align = 0x200, nt = 0x80, optSize = 0xe0, rdataRva = 0x1000;
  const head = Buffer.alloc(align);
  head.write("MZ", 0, "latin1");
  head.writeUInt32LE(nt, 60);
  head.writeUInt32LE(0x4550, nt);
  head.writeUInt16LE(0x14c, nt + 4);
  head.writeUInt16LE(1, nt + 6);
  head.writeUInt16LE(optSize, nt + 20);
  head.writeUInt16LE(0x2102, nt + 22);
  const opt = nt + 24;
  head.writeUInt16LE(0x10b, opt);
  head.writeUInt32LE(0x10000000, opt + 28);
  head.writeUInt32LE(16, opt + 92);
  head.writeUInt32LE(rdataRva, opt + 96 + 8);
  head.writeUInt32LE(40, opt + 100 + 8);
  const sec = opt + optSize;
  head.write(".rdata", sec, "latin1");
  head.writeUInt32LE(0x200, sec + 8);
  head.writeUInt32LE(rdataRva, sec + 12);
  head.writeUInt32LE(0x200, sec + 16);
  head.writeUInt32LE(align, sec + 20);
  head.writeUInt32LE(0x40000040, sec + 36);

  const rdata = Buffer.alloc(0x200);
  const iltOff = 0x40, dllNameOff = 0x80;
  let strOff = 0xa0;
  rdata.writeUInt32LE(rdataRva + iltOff, 0);
  rdata.writeUInt32LE(rdataRva + dllNameOff, 12);
  rdata.writeUInt32LE(rdataRva + iltOff, 16);
  rdata.write("GDI32.dll\0", dllNameOff, "ascii");
  importNames.forEach((name, idx) => {
    rdata.writeUInt32LE(rdataRva + strOff, iltOff + idx * 4);
    rdata.writeUInt16LE(0, strOff);
    rdata.write(name + "\0", strOff + 2, "ascii");
    strOff += 2 + name.length + 1;
  });
  return Buffer.concat([head, rdata]);
}

async function createInput(members: Record<string, Buffer>) {
  const root = await mkdtemp(join(tmpdir(), "cs2-font-patch-"));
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

function normalizedLocators(
  resultFiles: readonly {logicalKey: string; path?: string; sizeBytes: number}[],
  originalLocators: Record<string, {path: string; offset: number; sizeBytes: number}>,
) {
  const locators: Record<string, {path: string; offset: number; sizeBytes: number}> = {};
  for (const file of resultFiles) {
    locators[file.logicalKey] = file.path
      ? {path: file.path, offset: 0, sizeBytes: file.sizeBytes}
      : originalLocators[file.logicalKey]!;
  }
  return locators;
}

// Sample dialogue bytes
const sjisLineA = Buffer.from([0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd, 0x81, 0x41, 0x8d, 0xa1, 0x93, 0xfa, 0x82, 0xcd, 0x82, 0xc6, 0x82, 0xc4, 0x82, 0xe0, 0x82, 0xa2, 0x82, 0xa2, 0x93, 0x56, 0x8b, 0x43, 0x82, 0xc5, 0x82, 0xb7, 0x82, 0xcb, 0x81, 0x42]);
const sjisLineB = Buffer.from([0x81, 0x75, 0x82, 0xa0, 0x82, 0xe8, 0x82, 0xaa, 0x82, 0xc6, 0x82, 0xa4, 0x81, 0x76, 0x83, 0x5a, 0x81, 0x5b, 0x83, 0x75, 0x82, 0xb5, 0x82, 0xdc, 0x82, 0xb7, 0x81, 0x42]);
const gbkLineA = Buffer.from([0xd4, 0xda, 0xd2, 0xbb, 0xcc, 0xf5, 0xc6, 0xbd, 0xc6, 0xbd, 0xce, 0xde, 0xc6, 0xe6, 0xb5, 0xc4, 0xba, 0xfa, 0xcd, 0xac, 0xc0, 0xef, 0xa1, 0xa3]);
const gbkLineB = Buffer.from([0xb7, 0xa2, 0xc9, 0xfa, 0xc1, 0xcb, 0xd2, 0xbb, 0xc6, 0xf0, 0xb3, 0xb5, 0xc1, 0xbe, 0xcf, 0xe0, 0xd7, 0xb2, 0xb5, 0xc4, 0xca, 0xc2, 0xb9, 0xca, 0xa3, 0xac, 0xb4, 0xf3, 0xbc, 0xd2, 0xb6, 0xbc, 0xcf, 0xc5, 0xc1, 0xcb, 0xd2, 0xbb, 0xcc, 0xf8, 0xa3, 0xa1]);
const remappedCp932Line = Buffer.concat([
  Buffer.from([0x81, 0x75]),
  Buffer.from([0x88, 0x9f, 0x88, 0xa0, 0x88, 0xa1, 0x89, 0x40, 0x89, 0x41, 0x8a, 0x40, 0x8b, 0x40, 0x8c, 0x40, 0x8d, 0x40, 0x8e, 0x40]),
  Buffer.from([0x81, 0x41]),
  Buffer.from([0x8f, 0x40, 0x90, 0x40, 0x91, 0x40, 0x92, 0x40, 0x93, 0x40, 0x94, 0x40, 0x95, 0x40, 0x96, 0x40, 0x97, 0x40, 0x98, 0x40]),
  Buffer.from([0x81, 0x42, 0x81, 0x76]),
]);

it("Rule C1: normalizes [HookFont] font.ini + root font into .retrom/patches/font-patch and round-trips through runtime configuration", async () => {
  const fontIni = Buffer.from("[RiaLoader]\nDll=hook.dll\n[HookFont]\nCharset = 0x80\nFontName =MSBN200\n", "ascii");
  const request = await createInput({
    "game/game.exe": Buffer.from("MZ-base"),
    "game/startup.xml": Buffer.from("<startup/>"),
    "game/font.ini": fontIni,
    "game/MSBN200.otf": otfBytes,
    "game/extra.ttf": ttfBytes,
    "game/scene/01.cst": buildCatScene([remappedCp932Line, remappedCp932Line]),
  });

  const result = await runNormalization(request, normalizers);
  expect(result.normalization?.formatCounts["catsystem2-font-patch"]).toBe(1);
  const manifestKey = "game/.retrom/launches/font-patch.json";
  const fontKey = "game/.retrom/patches/font-patch/MSBN200.otf";
  expect(result.files.map(f => f.logicalKey)).toEqual(expect.arrayContaining([
    "game/MSBN200.otf",
    "game/font.ini",
    fontKey,
    manifestKey,
  ]));
  expect(await readFile(join(request.outputRoot, fontKey))).toEqual(otfBytes);
  const manifest = JSON.parse(await readFile(join(request.outputRoot, manifestKey), "utf8"));
  expect(manifest).toMatchObject({
    kind: "CATSYSTEM2_RESOURCE_PATCH",
    version: 1,
    overlayRoot: "game/.retrom/patches/font-patch",
    fontPath: fontKey,
    textEncoding: "cp932",
  });

  const locators = normalizedLocators(result.files, request.locators);
  const configured = configureRuntime(await configureHostInput({
    platformId: "catsystem2",
    coreIds: ["catsystem2_web"],
    files: result.files,
    locators,
  }));
  expect(configured).toEqual({
    content: {kind: "CATSYSTEM2_PROJECT"},
    cores: {
      catsystem2_web: {
        options: {
          textEncoding: "cp932",
          overlayRoot: ".retrom/patches/font-patch",
          overlayFontPath: ".retrom/patches/font-patch/MSBN200.otf",
        },
      },
    },
  });
  const launches = await hostLaunchOptions({platformId: "catsystem2", config: configured, files: result.files, locators});
  expect(launches.items.map(item => item.id)).toEqual(["original", "game/.retrom/patches/font-patch"]);
  const prepared = prepareRuntime(await prepareHostInput({directory, config: configured, files: result.files, locators, fingerprints}));
  expect(prepared.resources[0]!.files).toContain(fontKey);
});

it("Rule C2: normalizes companion root font with font-remapped CP932 updateNN.int OR hook DLL + GBK scripts alongside catsystem2-media", async () => {
  // Signal (ii): single root font + font-remapped CP932 update03.int (no font.ini, no hook DLL)
  const reqRemap = await createInput({
    "game.exe": Buffer.from("MZ-base"),
    "startup.xml": Buffer.from("<startup/>"),
    "WenQuanYi_msgothic.otf": otfBytes,
    "update03.int": buildKif([{name: "01.cst", data: buildCatScene([remappedCp932Line, remappedCp932Line])}]),
  });
  const resRemap = await runNormalization(reqRemap, normalizers);
  expect(resRemap.normalization?.formatCounts["catsystem2-font-patch"]).toBe(1);
  const remapManifest = JSON.parse(await readFile(join(reqRemap.outputRoot, ".retrom/launches/font-patch.json"), "utf8"));
  expect(remapManifest).toMatchObject({
    fontPath: ".retrom/patches/font-patch/WenQuanYi_msgothic.otf",
    textEncoding: "cp932",
  });

  // Signal (i) + catsystem2-media interaction: single root font + hook DLL importing CreateFontIndirectW + GBK UPDATE09.int + video
  const sampleDir = await mkdtemp(join(tmpdir(), "cs2-font-vid-"));
  roots.push(sampleDir);
  const mpgPath = join(sampleDir, "op.mpg");
  execFileSync("ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "color=c=red:s=160x120:d=0.4:r=25",
    "-c:v", "mpeg1video", "-b:v", "400k", mpgPath,
  ]);
  const mpgBytes = await readFile(mpgPath);

  const reqHook = await createInput({
    "game.exe": Buffer.from("MZ-base"),
    "startup.xml": Buffer.from("<startup/>"),
    "ChihanaHeitiKaguya.ttf": ttfBytes,
    "SUAD.dll": buildImportDll(["CreateFontIndirectW"]),
    "UPDATE09.int": buildKif([{name: "01.cst", data: buildCatScene([gbkLineA, gbkLineB])}]),
    "movie.int": buildKif([{name: "op.mpg", data: mpgBytes}]),
  });
  const resHook = await runNormalization(reqHook, normalizers);
  expect(resHook.normalization?.formatCounts["catsystem2-font-patch"]).toBe(1);
  expect(resHook.normalization?.formatCounts["catsystem2-media-mp4"]).toBe(1);
  expect(resHook.files.map(f => f.logicalKey)).toContain(CATSYSTEM2_MEDIA_MANIFEST);
  const hookManifest = JSON.parse(await readFile(join(reqHook.outputRoot, ".retrom/launches/font-patch.json"), "utf8"));
  expect(hookManifest).toMatchObject({
    fontPath: ".retrom/patches/font-patch/ChihanaHeitiKaguya.ttf",
    textEncoding: "gbk",
  });
  expect(hookManifest.sourceFiles.map((s: {logicalKey: string}) => s.logicalKey)).toEqual([
    "ChihanaHeitiKaguya.ttf",
    "SUAD.dll",
  ]);
}, 45000);

it("does not trigger on fonts inside subdirectories, ordinary Japanese Shift_JIS games, invalid font magic, EVB overlays, or UIF patches", async () => {
  const jpKif = buildKif([{name: "01.cst", data: buildCatScene([sjisLineA, sjisLineB])}]);

  // 1. Font in font/ subdirectory -> no match
  const subFont = await createInput({
    "game.exe": Buffer.from("MZ-base"),
    "startup.xml": Buffer.from("<startup/>"),
    "font/official.ttf": ttfBytes,
    "scene.int": buildKif([{name: "01.cst", data: buildCatScene([gbkLineA, gbkLineB])}]),
  });
  expect((await runNormalization(subFont, normalizers)).normalization).toBeUndefined();

  // 2. Root font with ordinary Japanese Shift_JIS scripts and no HookFont/hook DLL -> no match
  const jpRootFont = await createInput({
    "game.exe": Buffer.from("MZ-base"),
    "startup.xml": Buffer.from("<startup/>"),
    "official.otf": otfBytes,
    "scene.int": jpKif,
  });
  expect((await runNormalization(jpRootFont, normalizers)).normalization).toBeUndefined();

  // 3. Invalid font magic -> no match
  const badMagic = await createInput({
    "game.exe": Buffer.from("MZ-base"),
    "startup.xml": Buffer.from("<startup/>"),
    "font.ini": Buffer.from("[HookFont]\nFontName=bad\n", "ascii"),
    "bad.otf": Buffer.from("NOT-A-VALID-FONT-FILE"),
    "scene.int": jpKif,
  });
  expect((await runNormalization(badMagic, normalizers)).normalization).toBeUndefined();

  // 4. Existing EVB overlay -> catsystem2-font-patch does not duplicate or conflict
  const withEvb = await createInput({
    "game.exe": Buffer.from("MZ-base"),
    "startup.xml": Buffer.from("<startup/>"),
    "MSBN200.otf": otfBytes,
    "font.ini": Buffer.from("[HookFont]\nFontName=MSBN200\n", "ascii"),
    "patch_evb.exe": virtualBoxExecutable([], virtualBoxPackage([{path: "scene/01.cst", data: buildCatScene([gbkLineA, gbkLineB])}])).bytes,
  });
  const resEvb = await runNormalization(withEvb, normalizers);
  expect(resEvb.normalization?.formatCounts["enigma-virtualbox"]).toBe(1);
  expect(resEvb.normalization?.formatCounts["catsystem2-font-patch"]).toBeUndefined();

  // 5. Existing UIF patch + root font -> uif-char-sub owns the font without conflict
  const uifConfig = Buffer.from(JSON.stringify({
    character_substitution: {enable: true, source_characters: "あ", target_characters: "你"},
  }));
  const withUif = await createInput({
    "game.exe": Buffer.from("MZ-base"),
    "startup.xml": Buffer.from("<startup/>"),
    "uif_config.json": uifConfig,
    "uif_font.ttf": ttfBytes,
    "scene.int": buildKif([{name: "01.cst", data: buildCatScene([remappedCp932Line, remappedCp932Line])}]),
  });
  const resUif = await runNormalization(withUif, normalizers);
  expect(resUif.normalization?.formatCounts["uif-char-sub"]).toBe(1);
  expect(resUif.normalization?.formatCounts["catsystem2-font-patch"]).toBeUndefined();
});
