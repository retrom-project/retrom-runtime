import {createHash} from "node:crypto";
import {mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import {describe, expect, it} from "vitest";
import {configureRuntime, prepareRuntime} from "../src/runtime/index.js";
import {configureHostInput} from "../scripts/runtime-host-input.mjs";
import {hostLaunchOptions} from "../scripts/runtime-kirikiri-patches.mjs";
import {runNormalization} from "../scripts/normalization/pipeline.mjs";
import {normalizers} from "../scripts/normalization/registry.mjs";
import {shiinaWarPatch} from "../scripts/normalization/shiina-war-patch.mjs";
import {UIF_CODEPAGE_BYTES} from "../scripts/normalization/uif-codepage.mjs";
import {virtualBoxExecutable, virtualBoxPackage} from "./normalization-enigma-virtualbox-fixture.js";
import {fixture as moleboxFixture} from "./normalization-molebox-fixture.js";

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function buildInput(work: string, platformId: string, entries: Record<string, Buffer>) {
  const srcDir = join(work, "src");
  const outDir = join(work, "out");
  const files = [];
  const locators: Record<string, {path: string; offset: number; sizeBytes: number}> = {};
  for (const [key, data] of Object.entries(entries)) {
    const abs = join(srcDir, key);
    await mkdir(dirname(abs), {recursive: true});
    await writeFile(abs, data);
    files.push({logicalKey: key, name: key.split("/").at(-1)!, sizeBytes: data.length, sha256: sha256(data)});
    locators[key] = {path: abs, offset: 0, sizeBytes: data.length};
  }
  return {platformId, files, locators, outputRoot: outDir};
}

function outputFilesAndLocators(
  res: Awaited<ReturnType<typeof runNormalization>>,
  originalLocators: Record<string, {path: string; offset: number; sizeBytes: number}>,
) {
  const files = res.files.map(({logicalKey, name, sizeBytes, sha256: h}) => ({logicalKey, name, sizeBytes, sha256: h}));
  const locators = {
    ...originalLocators,
    ...Object.fromEntries(res.files.filter(f => f.path).map(f => [f.logicalKey, {path: f.path!, offset: 0, sizeBytes: f.sizeBytes}])),
  };
  return {files, locators};
}

describe("cross-core static overlay normalizer extensions", () => {
  it("isolates BGI dual EVB launchers into separate BGI_RESOURCE_PATCH manifests", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-evb-bgi-"));
    try {
      const chsExe = virtualBoxExecutable([], virtualBoxPackage([{path: "00com_01", data: Buffer.from("chs-script")}])).bytes;
      const chtExe = virtualBoxExecutable([], virtualBoxPackage([{path: "00com_01", data: Buffer.from("cht-script")}])).bytes;
      const input = await buildInput(work, "bgi", {
        "system.arc": Buffer.from("PackFile    "),
        "game.exe": Buffer.from("MZ-base"),
        "game-CHS.exe": chsExe,
        "game-CHT.exe": chtExe,
      });
      const res = await runNormalization(input, normalizers);
      expect(res.normalization?.formatCounts["enigma-virtualbox"]).toBe(2);
      const {files, locators} = outputFilesAndLocators(res, input.locators);
      expect(files.some(f => f.logicalKey === ".retrom/launches/game-CHS.exe.json")).toBe(true);
      expect(files.some(f => f.logicalKey === ".retrom/launches/game-CHT.exe.json")).toBe(true);
      const cfgIn = await configureHostInput({platformId: "bgi", coreIds: ["ethornell"], files, locators});
      expect(() => configureRuntime(cfgIn)).toThrow("RUNTIME_LAUNCH_REQUIRED");
      const selected = configureRuntime({...cfgIn, selection: {launch: ".retrom/patches/game-CHS.exe"}});
      expect(selected.cores?.ethornell?.options).toEqual({
        textEncoding: "auto",
        overlayRoot: ".retrom/patches/game-CHS.exe",
      });
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });

  it("skips BGI EVB overlays whose extensionless scenario scripts are custom-encrypted", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-evb-bgi-encrypted-"));
    try {
      const encryptedBlob = (seed: number) => Buffer.from(Array.from({length: 64}, (_, i) => (0x81 + seed * 17 + i * 31) & 0xff));
      const evbExe = virtualBoxExecutable([], virtualBoxPackage([
        {path: "00com_01", data: encryptedBlob(1)},
        {path: "00com_02", data: encryptedBlob(2)},
        {path: "00com_03", data: encryptedBlob(3)},
        {path: "00com_04", data: encryptedBlob(4)},
        {path: "00com_05", data: encryptedBlob(5)},
      ])).bytes;
      const input = await buildInput(work, "bgi", {
        "system.arc": Buffer.from("PackFile    "),
        "base.exe": Buffer.from("MZ-base"),
        "game.exe": evbExe,
      });
      const res = await runNormalization(input, normalizers);
      expect(res.normalization).toBeUndefined();
      expect(res.files.some(f => f.logicalKey.includes(".retrom/launches/"))).toBe(false);
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });

  it("isolates Shiina EVB launcher with bundled .ttf into SHIINA_RESOURCE_PATCH with fontPath", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-evb-shiina-"));
    try {
      const evbExe = virtualBoxExecutable([], virtualBoxPackage([
        {path: "p/01_C_00.TXT", data: Buffer.from("translated-script")},
        {path: "patch.ttf", data: Buffer.from("\x00\x01\x00\x00font-data")},
      ])).bytes;
      const input = await buildInput(work, "shiina", {
        "RIO.INI": Buffer.from("[ShiinaRio]\nVersion=2.50\n"),
        "DATA_S.WAR": Buffer.from("WARC 1.7base"),
        "patch_chs.exe": evbExe,
      });
      const res = await runNormalization(input, normalizers);
      const {files, locators} = outputFilesAndLocators(res, input.locators);
      const cfgIn = await configureHostInput({platformId: "shiina", coreIds: ["openshiina"], files, locators});
      const config = configureRuntime(cfgIn);
      expect(config.cores?.openshiina?.options).toEqual({
        textEncoding: "auto",
        overlayRoot: ".retrom/patches/patch_chs.exe",
        overlayFontPath: ".retrom/patches/patch_chs.exe/patch.ttf",
      });
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });

  it("pins textEncoding to cp932 for Shiina EVB overlays with bundled font and CP932-encoded scripts", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-evb-shiina-cp932-"));
    try {
      // CP932 dialogue with fullwidth punctuation (「...。」) and remapped rare Kanji (彁 = 0x9C5A)
      const cp932Script = Buffer.from([
        0x81, 0x75, 0x9c, 0x5a, 0x8b, 0xb6, 0x81, 0x42, 0x81, 0x76, 0x0d, 0x0a,
        0x81, 0x75, 0x88, 0xa6, 0x9c, 0x53, 0x81, 0x42, 0x81, 0x76, 0x0d, 0x0a,
      ]);
      const evbExe = virtualBoxExecutable([], virtualBoxPackage([
        {path: "p/01_C_00.TXT", data: cp932Script},
        {path: "remapped.ttf", data: Buffer.from("\x00\x01\x00\x00font-data")},
      ])).bytes;
      const input = await buildInput(work, "shiina", {
        "RIO.INI": Buffer.from("[ShiinaRio]\nVersion=2.50\n"),
        "DATA_S.WAR": Buffer.from("WARC 1.7base"),
        "patch_chs.exe": evbExe,
      });
      const res = await runNormalization(input, normalizers);
      const {files, locators} = outputFilesAndLocators(res, input.locators);
      const cfgIn = await configureHostInput({platformId: "shiina", coreIds: ["openshiina"], files, locators});
      const config = configureRuntime(cfgIn);
      expect(config.cores?.openshiina?.options).toEqual({
        textEncoding: "cp932",
        overlayRoot: ".retrom/patches/patch_chs.exe",
        overlayFontPath: ".retrom/patches/patch_chs.exe/remapped.ttf",
      });
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });

  it("keeps textEncoding auto for Shiina EVB overlays with GBK-encoded scripts", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-evb-shiina-gbk-"));
    try {
      // GBK dialogue with GBK fullwidth punctuation (。 = A1 A3, ， = A3 AC)
      const gbkScript = Buffer.from([
        0xc4, 0xe3, 0xba, 0xc3, 0xa3, 0xac, 0xca, 0xc0, 0xbd, 0xe7, 0xa1, 0xa3, 0x0d, 0x0a,
        0xd5, 0xe2, 0xca, 0xc7, 0xb2, 0xe2, 0xca, 0xd4, 0xa1, 0xa3, 0x0d, 0x0a,
      ]);
      const evbExe = virtualBoxExecutable([], virtualBoxPackage([
        {path: "p/01_C_00.TXT", data: gbkScript},
        {path: "cn.ttf", data: Buffer.from("\x00\x01\x00\x00font-data")},
      ])).bytes;
      const input = await buildInput(work, "shiina", {
        "RIO.INI": Buffer.from("[ShiinaRio]\nVersion=2.50\n"),
        "DATA_S.WAR": Buffer.from("WARC 1.7base"),
        "patch_gbk.exe": evbExe,
      });
      const res = await runNormalization(input, normalizers);
      const {files, locators} = outputFilesAndLocators(res, input.locators);
      const cfgIn = await configureHostInput({platformId: "shiina", coreIds: ["openshiina"], files, locators});
      const config = configureRuntime(cfgIn);
      expect(config.cores?.openshiina?.options).toEqual({
        textEncoding: "auto",
        overlayRoot: ".retrom/patches/patch_gbk.exe",
        overlayFontPath: ".retrom/patches/patch_gbk.exe/cn.ttf",
      });
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });

  it("anchors subfolder CatSystem2 EVB at project root and builds UIF text-codepage.bin", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-evb-cs2-"));
    try {
      const uifJson = Buffer.from(JSON.stringify({
        character_substitution: {enable: true, source_characters: "鐔過", target_characters: "呃过"},
      }), "utf8");
      const evbExe = virtualBoxExecutable([], virtualBoxPackage([
        {path: "scene/01.cst", data: Buffer.from("CatScene")},
        {path: "uif_config.json", data: uifJson},
      ])).bytes;
      const input = await buildInput(work, "catsystem2", {
        "cs2.exe": Buffer.from("MZ-base"),
        "kcs.int": Buffer.from("KIF\0kcs"),
        "scene.int": Buffer.from("KIF\0scene"),
        "更新/打包/game_chs.exe": evbExe,
      });
      const res = await runNormalization(input, normalizers);
      const {files, locators} = outputFilesAndLocators(res, input.locators);
      const cp = res.files.find(f => f.logicalKey === ".retrom/patches/game_chs.exe/metadata/text-codepage.bin");
      expect(cp?.path).toBeTruthy();
      expect((await readFile(cp!.path!)).length).toBe(UIF_CODEPAGE_BYTES);
      const cfgIn = await configureHostInput({platformId: "catsystem2", coreIds: ["catsystem2_web"], files, locators});
      const config = configureRuntime(cfgIn);
      expect(config.cores?.catsystem2_web?.options).toEqual({
        textEncoding: "cp932",
        overlayRoot: ".retrom/patches/game_chs.exe",
        textCodepagePath: ".retrom/patches/game_chs.exe/metadata/text-codepage.bin",
      });
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });

  it("isolates Yuris EVB launcher into verified YURIS_RESOURCE_PATCH", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-evb-yuris-"));
    try {
      const evbExe = virtualBoxExecutable([], virtualBoxPackage([
        {path: "ysbin/ysc.ybn", data: Buffer.from("YSB-script")},
        {path: "cgsys/ui.png", data: Buffer.from("PNG-data")},
      ])).bytes;
      const input = await buildInput(work, "yuris", {
        "pac/base.ypf": Buffer.from("YPF\0base"),
        "game_cn.exe": evbExe,
      });
      const res = await runNormalization(input, normalizers);
      const {files, locators} = outputFilesAndLocators(res, input.locators);
      const cfgIn = await configureHostInput({platformId: "yuris", coreIds: ["yuris"], files, locators});
      const config = configureRuntime(cfgIn);
      expect(config.cores?.yuris?.options).toEqual({
        textEncoding: "auto",
        overlayRoot: ".retrom/patches/game_cn.exe",
      });
      const launches = await hostLaunchOptions({platformId: "yuris", config, files, locators});
      expect(launches.items.map(i => i.id)).toEqual(["original", ".retrom/patches/game_cn.exe"]);
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });

  it("isolates BGI MoleBox 4 named resources into BGI_RESOURCE_PATCH while omitting hidden stub executables", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-mb4-bgi-"));
    try {
      const mb = moleboxFixture({
        resources: [
          {name: "00com_01", bytes: Buffer.from("bgi-script-payload")},
          {name: "BGI.exe", bytes: Buffer.from("MZ-hidden-stub"), flags: 0x17},
        ],
      });
      const input = await buildInput(work, "bgi", {
        "system.arc": Buffer.from("PackFile    "),
        "patch_cn.exe": mb.bytes,
      });
      const res = await runNormalization(input, normalizers);
      const {files, locators} = outputFilesAndLocators(res, input.locators);
      expect(files.some(f => f.logicalKey.startsWith(".retrom/patches/patch_cn.exe/") && f.logicalKey.endsWith("00com_01"))).toBe(true);
      expect(files.some(f => f.logicalKey.includes(".retrom-molebox"))).toBe(false);
      const cfgIn = await configureHostInput({platformId: "bgi", coreIds: ["ethornell"], files, locators});
      const config = configureRuntime(cfgIn);
      expect(config.cores?.ethornell?.options).toEqual({
        textEncoding: "auto",
        overlayRoot: ".retrom/patches/patch_cn.exe",
      });
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });

  it("normalizes Shiina sibling <STEM>_T_<suffix>.WAR + root TTF into SHIINA_RESOURCE_PATCH", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-shiina-war-"));
    try {
      expect(shiinaWarPatch.phase).toBe("resource");
      const input = await buildInput(work, "shiina", {
        "RIO.INI": Buffer.from("[ShiinaRio]\nArc=LIBRA_S.WAR\n"),
        "LIBRA_S.WAR": Buffer.from("WARC 1.7sys-archive"),
        "LIBRA_T.WAR": Buffer.from("WARC 1.7jp-text-archive"),
        "LIBRA_T_gpt4o.WAR": Buffer.from("WARC 1.7cn-text-archive"),
        "Himegoto.ttf": Buffer.from("\x00\x01\x00\x00ttf-font"),
      });
      const res = await runNormalization(input, normalizers);
      expect(res.normalization?.formatCounts["shiina-war-patch"]).toBe(1);
      const {files, locators} = outputFilesAndLocators(res, input.locators);
      const cfgIn = await configureHostInput({platformId: "shiina", coreIds: ["openshiina"], files, locators});
      const config = configureRuntime(cfgIn);
      expect(config.cores?.openshiina?.options).toEqual({
        textEncoding: "auto",
        overlayRoot: ".retrom/patches/war-gpt4o",
        overlayFontPath: ".retrom/patches/war-gpt4o/Himegoto.ttf",
      });
      const launches = await hostLaunchOptions({platformId: "shiina", config, files, locators});
      expect(launches.items.map(i => i.id)).toEqual(["original", ".retrom/patches/war-gpt4o"]);
      const prepared = prepareRuntime({
        directory: {platformId: "shiina", defaultCoreId: "openshiina", allowedCoreIds: ["openshiina"]},
        config,
        files,
        fingerprints: {"retrom-runtime/shiina": "e".repeat(64)},
      });
      expect(prepared.resources[0].files).toContain(".retrom/patches/war-gpt4o/LIBRA_T.WAR");
      expect(prepared.resources[0].files).toContain(".retrom/patches/war-gpt4o/Himegoto.ttf");
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });

  it("skips unencrypted repacked Shiina <STEM>_T_<suffix>.WAR when base <STEM>_T.WAR is encrypted", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-shiina-war-mismatch-"));
    try {
      const encryptedBaseWar = Buffer.concat([
        Buffer.from("WARC 1.7", "ascii"),
        Buffer.from([0x10, 0x00, 0x00, 0x00]),
        Buffer.from([0xe3, 0x31, 0xc9, 0x01]),
      ]);
      const unencryptedPatchWar = Buffer.concat([
        Buffer.from("WARC 1.7", "ascii"),
        Buffer.from([0x10, 0x00, 0x00, 0x00]),
        Buffer.from("YPK\x01", "latin1"),
      ]);
      const input = await buildInput(work, "shiina", {
        "RIO.INI": Buffer.from("[ShiinaRio]\nArc=LIBRA_S.WAR\n"),
        "LIBRA_S.WAR": Buffer.from("WARC 1.7sys-archive"),
        "LIBRA_T.WAR": encryptedBaseWar,
        "LIBRA_T_gpt4o.WAR": unencryptedPatchWar,
        "Himegoto.ttf": Buffer.from("\x00\x01\x00\x00ttf-font"),
      });
      const res = await runNormalization(input, normalizers);
      expect(res.normalization).toBeUndefined();
      expect(res.files.some(f => f.logicalKey.includes(".retrom/launches/"))).toBe(false);
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });

  it("supports REALLIVE_RESOURCE_PATCH launch selection and prepareRuntime validation", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-reallive-patch-"));
    try {
      const seenBytes = Buffer.from("RL-SEEN-CN");
      const fontBytes = Buffer.from("\x00\x01\x00\x00font");
      const overlayRoot = ".retrom/patches/reallive_cn.exe";
      const manifest = Buffer.from(JSON.stringify({
        kind: "REALLIVE_RESOURCE_PATCH",
        version: 1,
        overlayRoot,
        textEncoding: "gbk",
        fontPath: `${overlayRoot}/cn.ttf`,
        resources: [
          {logicalKey: `${overlayRoot}/TXT/SEEN0001.TXT`, sizeBytes: seenBytes.length, sha256: sha256(seenBytes)},
          {logicalKey: `${overlayRoot}/cn.ttf`, sizeBytes: fontBytes.length, sha256: sha256(fontBytes)},
        ],
      }), "utf8");
      const input = await buildInput(work, "reallive", {
        "Gameexe.ini": Buffer.from("#CAPTION=\"SNOW\"\n"),
        "SEEN.TXT": Buffer.from("RL-SEEN-JP"),
        [`${overlayRoot}/TXT/SEEN0001.TXT`]: seenBytes,
        [`${overlayRoot}/cn.ttf`]: fontBytes,
        ".retrom/launches/reallive_cn.exe.json": manifest,
      });
      const cfgIn = await configureHostInput({platformId: "reallive", coreIds: ["siglus"], files: input.files, locators: input.locators});
      const config = configureRuntime(cfgIn);
      expect(config.cores?.siglus?.options).toEqual({
        nls: "gbk",
        overlayRoot,
        overlayFontPath: `${overlayRoot}/cn.ttf`,
      });
      const launches = await hostLaunchOptions({platformId: "reallive", config, files: input.files, locators: input.locators});
      expect(launches.items.map(i => i.id)).toEqual(["original", overlayRoot]);
      const prepared = prepareRuntime({
        directory: {platformId: "reallive", defaultCoreId: "siglus", allowedCoreIds: ["siglus"]},
        config,
        files: input.files,
        fingerprints: {"retrom-runtime/reallive": "a".repeat(64)},
      });
      expect(prepared.resources[0].files).toContain(`${overlayRoot}/TXT/SEEN0001.TXT`);
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });
});
