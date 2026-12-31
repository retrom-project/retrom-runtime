import {createHash} from "node:crypto";
import {mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import {describe, expect, it} from "vitest";
import {configureRuntime, prepareRuntime, qliePackFooterBytes} from "../src/runtime/index.js";
import {configureHostInput} from "../scripts/runtime-host-input.mjs";
import {hostLaunchOptions} from "../scripts/runtime-kirikiri-patches.mjs";
import {runNormalization} from "../scripts/normalization/pipeline.mjs";
import {normalizers} from "../scripts/normalization/registry.mjs";
import {virtualBoxExecutable, virtualBoxPackage} from "./normalization-enigma-virtualbox-fixture.js";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function syntheticQliePack(version: "3.0" | "3.1" = "3.0"): Buffer {
  const buf = Buffer.alloc(64 + qliePackFooterBytes);
  Buffer.from(`FilePackVer${version}\0\0`, "ascii").copy(buf, 64);
  return buf;
}

function utf16LeBom(text: string): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
}

async function buildInput(work: string, entries: Record<string, Buffer>) {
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
  return {platformId: "qlie", files, locators, outputRoot: outDir};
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

describe("QLIE Enigma Virtual Box static patch normalization", () => {
  it("isolates UTF-16LE QLIE EVB overlay into QLIE_RESOURCE_PATCH with textEncoding auto and preserves base packs", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-evb-qlie-utf16-"));
    try {
      const evbExe = virtualBoxExecutable([], virtualBoxPackage([
        {path: "scenario/root.s", data: utf16LeBom("@@MAIN\r\n「你好世界，中文测试对话。」\r\n")},
        {path: "GameData/System/config.txt", data: utf16LeBom("FPSLimit=60\r\n")},
      ])).bytes;
      const input = await buildInput(work, {
        "MyGame/GameData/data0.pack": syntheticQliePack("3.1"),
        "MyGame/GameData/System/config.txt": utf16LeBom("FPSLimit=60\r\n"),
        "MyGame/game.exe": Buffer.from("MZ-base"),
        "MyGame/game_cn.exe": evbExe,
      });
      const res = await runNormalization(input, normalizers);
      expect(res.normalization?.formatCounts["enigma-virtualbox"]).toBe(1);
      const {files, locators} = outputFilesAndLocators(res, input.locators);
      expect(files.some(f => f.logicalKey === "MyGame/.retrom/launches/game_cn.exe.json")).toBe(true);
      expect(files.some(f => f.logicalKey === "MyGame/.retrom/patches/game_cn.exe/scenario/root.s")).toBe(true);
      expect(files.some(f => f.logicalKey === "MyGame/.retrom/patches/game_cn.exe/GameData/System/config.txt")).toBe(true);

      const cfgIn = await configureHostInput({platformId: "qlie", coreIds: ["qlie"], files, locators});
      const config = configureRuntime(cfgIn);
      expect(config).toEqual({
        content: {kind: "QLIE_PROJECT"},
        cores: {qlie: {options: {textEncoding: "auto", overlayRoot: ".retrom/patches/game_cn.exe"}}},
      });
      const launches = await hostLaunchOptions({platformId: "qlie", config, files, locators});
      expect(launches.items.map(i => i.id)).toEqual(["original", "MyGame/.retrom/patches/game_cn.exe"]);
      expect(launches.selectedId).toBe("MyGame/.retrom/patches/game_cn.exe");

      const prepared = prepareRuntime({
        directory: {platformId: "qlie", defaultCoreId: "qlie", allowedCoreIds: ["qlie"]},
        config,
        files,
        fingerprints: {"retrom-runtime/qlie": "a".repeat(64)},
      });
      expect(prepared.resources[0]?.files).toContain("MyGame/.retrom/patches/game_cn.exe/scenario/root.s");

      const origConfig = configureRuntime({...cfgIn, selection: {launch: "original"}});
      const origPrepared = prepareRuntime({
        directory: {platformId: "qlie", defaultCoreId: "qlie", allowedCoreIds: ["qlie"]},
        config: origConfig,
        files,
        fingerprints: {"retrom-runtime/qlie": "a".repeat(64)},
      });
      expect(origPrepared.resources[0]?.files.some(k => k.includes(".retrom/"))).toBe(false);
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });

  it("isolates dual QLIE EVB launch domains (with external packages) and detects gbkWrappers for CP932-wrapped GBK scripts", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-evb-qlie-dual-"));
    try {
      // Mixed CP932 directive + CP932 `【...】` wrapping GBK speaker (`彰人` = D5 C3 C8 CB) + GBK dialogue (`「再见啦。」`)
      const wrappedGbkScript = Buffer.concat([
        Buffer.from("^bg01,file:bg/bg01\r\n", "ascii"),
        Buffer.from([0x81, 0x79, 0xd5, 0xc3, 0xc8, 0xcb, 0x81, 0x7a, 0x0d, 0x0a]),
        Buffer.from([0xa1, 0xb8, 0xd4, 0xd9, 0xbc, 0xfb, 0xc0, 0xb2, 0xa1, 0xa3, 0xa1, 0xb9, 0x0d, 0x0a]),
      ]);
      const exeA = virtualBoxExecutable([], virtualBoxPackage([
        {path: "scenario/01.s", data: wrappedGbkScript},
        {path: "movie/ed_cn.ogv", data: Buffer.from("OggS-cn-ed")},
      ])).bytes;
      const ext1 = virtualBoxPackage([
        {path: "scenario/01.s", data: wrappedGbkScript},
      ], {timestamp: 100});
      const ext2 = virtualBoxPackage([
        {path: "image/ev/ev01.png", data: Buffer.from("\x89PNG\r\n\x1a\nuncensored")},
      ], {timestamp: 200});
      const exeB = virtualBoxExecutable(["patch_chs.1", "patch_chs.2"], virtualBoxPackage([], {timestamp: 50})).bytes;
      const input = await buildInput(work, {
        "GameData/data0.pack": syntheticQliePack("3.0"),
        "base.exe": Buffer.from("MZ-base"),
        "patch_censored.exe": exeA,
        "patch_chs.exe": exeB,
        "patch_chs.1": ext1,
        "patch_chs.2": ext2,
      });
      const res = await runNormalization(input, normalizers);
      expect(res.normalization?.formatCounts["enigma-virtualbox"]).toBe(4);
      const {files, locators} = outputFilesAndLocators(res, input.locators);
      expect(files.some(f => f.logicalKey === ".retrom/launches/patch_censored.exe.json")).toBe(true);
      expect(files.some(f => f.logicalKey === ".retrom/launches/patch_chs.exe.json")).toBe(true);
      expect(files.some(f => f.logicalKey === ".retrom/patches/patch_chs.exe/image/ev/ev01.png")).toBe(true);

      const manifestChs = JSON.parse(await readFile(locators[".retrom/launches/patch_chs.exe.json"].path, "utf8"));
      expect(manifestChs.kind).toBe("QLIE_RESOURCE_PATCH");
      expect(manifestChs.gbkWrappers).toBe(true);
      expect(manifestChs.textEncoding).toBeUndefined();

      const cfgIn = await configureHostInput({platformId: "qlie", coreIds: ["qlie"], files, locators});
      expect(() => configureRuntime(cfgIn)).toThrow("RUNTIME_LAUNCH_REQUIRED");

      const original = configureRuntime({...cfgIn, selection: {launch: "original"}});
      expect(original.cores?.qlie?.options).toEqual({textEncoding: "auto"});

      const selectedChs = configureRuntime({...cfgIn, selection: {launch: ".retrom/patches/patch_chs.exe"}});
      expect(selectedChs.cores?.qlie?.options).toEqual({
        textEncoding: "auto",
        overlayRoot: ".retrom/patches/patch_chs.exe",
        gbkWrappers: true,
      });

      const launches = await hostLaunchOptions({platformId: "qlie", config: original, files, locators});
      expect(launches.items.map(i => i.id)).toEqual([
        "original",
        ".retrom/patches/patch_censored.exe",
        ".retrom/patches/patch_chs.exe",
      ]);
      expect(launches.selectedId).toBe("original");
      expect(launches.items[2]?.configuration.cores?.qlie?.options).toEqual({
        textEncoding: "auto",
        overlayRoot: ".retrom/patches/patch_chs.exe",
        gbkWrappers: true,
      });
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });

  it("pins textEncoding to sjis for font-remapped pure-CP932 QLIE overlays with bundled .ttf", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-evb-qlie-cp932-"));
    try {
      const cp932Script = Buffer.from([
        0x81, 0x79, 0xb1, 0xb2, 0x81, 0x7a, 0x0d, 0x0a, // 【ｱｲ】 halfwidth kana must not trigger gbkWrappers
        0x81, 0x75, 0x9c, 0x5a, 0x8b, 0xb6, 0x81, 0x42, 0x81, 0x76, 0x0d, 0x0a,
        0x81, 0x75, 0x88, 0xa6, 0x9c, 0x53, 0x81, 0x42, 0x81, 0x76, 0x0d, 0x0a,
      ]);
      const evbExe = virtualBoxExecutable([], virtualBoxPackage([
        {path: "scenario/01.s", data: cp932Script},
        {path: "patch.ttf", data: Buffer.from("\x00\x01\x00\x00font-data")},
      ])).bytes;
      const input = await buildInput(work, {
        "GameData/data0.pack": syntheticQliePack("3.0"),
        "patch_cp932.exe": evbExe,
      });
      const res = await runNormalization(input, normalizers);
      const {files, locators} = outputFilesAndLocators(res, input.locators);
      const cfgIn = await configureHostInput({platformId: "qlie", coreIds: ["qlie"], files, locators});
      const config = configureRuntime(cfgIn);
      expect(config.cores?.qlie?.options).toEqual({
        textEncoding: "sjis",
        overlayRoot: ".retrom/patches/patch_cp932.exe",
        overlayFontPath: ".retrom/patches/patch_cp932.exe/patch.ttf",
      });
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });

  it("skips native-hook-only and custom-encrypted QLIE EVB containers fail-closed", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-evb-qlie-skip-"));
    try {
      const hookOnlyExe = virtualBoxExecutable([], virtualBoxPackage([
        {path: "hook.dll", data: Buffer.from("MZ-native-hook-only")},
        {path: "loader.exe", data: Buffer.from("MZ-native-loader")},
      ])).bytes;
      const encryptedScript = Buffer.from(Array.from({length: 128}, (_, i) => ((i * 37 + 1) & 0x1f)));
      const encryptedExe = virtualBoxExecutable([], virtualBoxPackage([
        {path: "scenario/01.s", data: encryptedScript},
        {path: "scenario/02.s", data: encryptedScript},
      ])).bytes;
      const input = await buildInput(work, {
        "GameData/data0.pack": syntheticQliePack("3.0"),
        "hook_only.exe": hookOnlyExe,
        "encrypted_scripts.exe": encryptedExe,
      });
      const res = await runNormalization(input, normalizers);
      expect(res.normalization).toBeUndefined();
      expect(res.files.some(f => f.logicalKey.includes(".retrom/"))).toBe(false);
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });
});
