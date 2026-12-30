// @vitest-environment node
import {createHash} from "node:crypto";
import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect, it} from "vitest";
import {configureRuntime} from "../runtime/configure.js";
import {prepareRuntime} from "../runtime/prepare.js";
import {projectLaunchOptions, qliePatchLaunches} from "../runtime/kirikiri-patches.js";
import {runtimeCatalog} from "../runtime/catalog.js";
import {isQliePackFooter, qliePackFooterBytes, qlieProjectRoot} from "../runtime/qlie.js";
import {configureHostInput} from "../../scripts/runtime-host-input.mjs";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const file = (logicalKey: string, sizeBytes = 128, digest = "a".repeat(64)) => ({
  name: logicalKey,
  logicalKey,
  sizeBytes,
  sha256: digest,
});
const directory = {platformId: "qlie", defaultCoreId: "qlie", allowedCoreIds: ["qlie"]};

/** Build a tiny owned synthetic QLIE FilePack file ending with the exact 28-byte footer. */
function syntheticQliePack(version: "1.0" | "2.0" | "3.0" | "3.1", bodyBytes = 32): Uint8Array {
  const bytes = new Uint8Array(bodyBytes + qliePackFooterBytes);
  const magic = `FilePackVer${version}\0\0`;
  for (let i = 0; i < magic.length; i++) {bytes[bodyBytes + i] = magic.charCodeAt(i);}
  return bytes;
}

it("declares qlie target with GAME_SAVE, ON_DEMAND_AND_PRELOAD, original/smooth video modes, and cursor input schema", () => {
  const files = ["game.exe", "GameData/data0.pack", "GameData/data1.pack", "UnInstallData.pack"].map(path => file(path));
  const config = configureRuntime({...directory, coreIds: ["qlie"], files});
  expect(config).toEqual({content: {kind: "QLIE_PROJECT"}, cores: {qlie: {options: {textEncoding: "auto"}}}});

  const prepared = prepareRuntime({
    directory,
    config: {...config, cores: {qlie: {options: {textEncoding: "gbk", gbkWrappers: true, relaxedRuby: true}}}},
    files,
    fingerprints: {"retrom-runtime/qlie": "b".repeat(64)},
  });
  expect(prepared.targetId).toBe("qlie");
  expect(prepared.targetOptions).toEqual({textEncoding: "gbk", gbkWrappers: true, relaxedRuby: true});
  expect(prepared.resources[0]).toMatchObject({kind: "FILE_TREE", files: files.map(item => item.logicalKey)});
  expect(prepared.checkpoint).toEqual({
    semantics: "GAME_SAVE",
    maxBytes: 128 * 1024 * 1024,
    writeFormat: "qlie-save-files-v1-storage-v1",
    readFormats: ["qlie-save-files-v1-storage-v1"],
  });

  const catalog = runtimeCatalog();
  const target = catalog.providers.flatMap(provider => provider.targets).find(item => item.id === "qlie");
  expect(target?.capabilities).toMatchObject({
    contentLoading: "ON_DEMAND_AND_PRELOAD",
    standardGamepad: true,
    requiresThreads: true,
    checkpoint: true,
  });
  expect(target?.capabilities.videoModes).toEqual(["original", "smooth"]);
  expect(target?.capabilities.videoModes).not.toContain("pixel");

  const binding = catalog.bindings.find(item => item.targetId === "qlie");
  expect(binding).toMatchObject({
    coreId: "qlie",
    providerId: "retrom-runtime",
    platformIds: ["qlie"],
    contentKinds: ["QLIE_PROJECT"],
    storageLayout: "ZIP_STORE",
  });
  expect(binding?.inputSchema?.mode).toBe("RAW_KEYBOARD_WITH_PAD");
  expect(binding?.controlGuide?.summary).toContain("QLIE");
});

it("detects root and case-insensitive GameData/*.pack layouts while excluding UnInstallData.pack and .retrom/", () => {
  expect(qlieProjectRoot([file("GameData/Data0.pack"), file("UnInstallData.pack")])).toBe("");
  expect(qlieProjectRoot([file("MyGame/GAMEDATA/DATA1.PACK"), file("MyGame/game.exe")])).toBe("MyGame/");
  expect(qlieProjectRoot([file("data0.pack"), file("game.exe")])).toBe("");
  expect(qlieProjectRoot([file("Nested/data0.pack")])).toBe("Nested/");

  const nestedFiles = ["MyGame/GameData/Data0.pack", "MyGame/game.exe", "MyGame/UnInstallData.pack"].map(path => file(path));
  const nestedConfig = configureRuntime({...directory, coreIds: ["qlie"], files: nestedFiles});
  const nestedPrepared = prepareRuntime({
    directory,
    config: nestedConfig,
    files: nestedFiles,
    fingerprints: {"retrom-runtime/qlie": "b".repeat(64)},
  });
  expect(nestedPrepared.resources[0]?.paths).toEqual({
    "MyGame/GameData/Data0.pack": "GameData/Data0.pack",
    "MyGame/game.exe": "game.exe",
    "MyGame/UnInstallData.pack": "UnInstallData.pack",
  });

  for (const invalid of [
    ["UnInstallData.pack", "game.exe"],
    [".retrom/patches/cn/GameData/data9.pack", "game.exe"],
    ["readme.txt", "game.exe"],
    ["GameData/data0.pack", "gamedata/Data0.pack"],
    ["GameA/GameData/data0.pack", "GameB/GameData/data0.pack"],
  ]) {
    expect(() => configureRuntime({...directory, coreIds: ["qlie"], files: invalid.map(path => file(path))}))
      .toThrow("RUNTIME_QLIE_PROJECT_INVALID");
  }
  expect(() => configureRuntime({...directory, coreIds: ["qlie"], files: [file("GameData/data0.pack", 16)]}))
    .toThrow("RUNTIME_QLIE_PROJECT_INVALID");
});

it("validates synthetic FilePackVer1.0-3.1 footers via configureHostInput and rejects non-QLIE .pack files", async () => {
  for (const version of ["1.0", "2.0", "3.0", "3.1"] as const) {
    expect(isQliePackFooter(syntheticQliePack(version))).toBe(true);
  }
  expect(isQliePackFooter(new TextEncoder().encode("FilePackVer4.0\0\0" + "0".repeat(12)))).toBe(false);
  expect(isQliePackFooter(new Uint8Array(27))).toBe(false);

  const dir = await mkdtemp(join(tmpdir(), "retrom-qlie-detect-"));
  try {
    for (const version of ["3.0", "3.1"] as const) {
      const packBytes = syntheticQliePack(version, 64);
      const packPath = join(dir, `data-${version}.pack`);
      await writeFile(packPath, packBytes);
      const files = [file("GameData/Data0.pack", packBytes.byteLength, sha256(packBytes))];
      const configured = await configureHostInput({
        platformId: "qlie",
        coreIds: ["qlie"],
        files,
        locators: {"GameData/Data0.pack": {path: packPath, offset: 0, sizeBytes: packBytes.byteLength}},
      });
      expect(configured.evidence?.["GameData/Data0.pack"]?.suffixBase64).toBeDefined();
      expect(configureRuntime(configured)).toEqual({
        content: {kind: "QLIE_PROJECT"},
        cores: {qlie: {options: {textEncoding: "auto"}}},
      });
    }

    const bogusBytes = new TextEncoder().encode("NOT_A_QLIE_PACK_ARCHIVE_PAYLOAD_1234567890");
    const bogusPath = join(dir, "bogus.pack");
    await writeFile(bogusPath, bogusBytes);
    const bogusFiles = [file("GameData/bogus.pack", bogusBytes.byteLength, sha256(bogusBytes))];
    const bogusInput = await configureHostInput({
      platformId: "qlie",
      coreIds: ["qlie"],
      files: bogusFiles,
      locators: {"GameData/bogus.pack": {path: bogusPath, offset: 0, sizeBytes: bogusBytes.byteLength}},
    });
    expect(() => configureRuntime(bogusInput)).toThrow("RUNTIME_QLIE_PROJECT_INVALID");
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

it("discovers QLIE_RESOURCE_PATCH overlay manifests, selects unique defaults, and prepares active overlay only", () => {
  const pack = file("MyGame/GameData/data0.pack", 128, "1".repeat(64));
  const patchFile = file("MyGame/.retrom/patches/chs/GameData/data9.pack", 64, "2".repeat(64));
  const fontFile = file("MyGame/.retrom/patches/chs/font.ttf", 64, "3".repeat(64));
  const manifestText = JSON.stringify({
    kind: "QLIE_RESOURCE_PATCH",
    version: 1,
    label: "中文汉化补丁",
    overlayRoot: "MyGame/.retrom/patches/chs",
    textEncoding: "gbk",
    fontPath: fontFile.logicalKey,
    resources: [
      {logicalKey: patchFile.logicalKey, sizeBytes: patchFile.sizeBytes, sha256: patchFile.sha256},
      {logicalKey: fontFile.logicalKey, sizeBytes: fontFile.sizeBytes, sha256: fontFile.sha256},
    ],
  });
  const manifestBytes = new TextEncoder().encode(manifestText);
  const manifestFile = file("MyGame/.retrom/launches/chs.json", manifestBytes.byteLength, sha256(manifestBytes));
  const files = [pack, patchFile, fontFile, manifestFile];
  const evidence = {[manifestFile.logicalKey]: {text: manifestText}};

  const configured = configureRuntime({...directory, coreIds: ["qlie"], files, evidence});
  expect(configured).toEqual({
    content: {kind: "QLIE_PROJECT"},
    cores: {
      qlie: {
        options: {
          textEncoding: "gbk",
          overlayRoot: ".retrom/patches/chs",
          overlayFontPath: ".retrom/patches/chs/font.ttf",
        },
      },
    },
  });

  const launches = qliePatchLaunches({files, evidence, configuration: configured});
  expect(launches).toEqual(projectLaunchOptions({files, evidence, configuration: configured}));
  expect(launches.items.map(item => [item.id, item.label])).toEqual([
    ["original", "原版资源"],
    ["MyGame/.retrom/patches/chs", "中文汉化补丁"],
  ]);
  expect(launches.selectedId).toBe("MyGame/.retrom/patches/chs");

  const prepared = prepareRuntime({
    directory,
    config: configured,
    files,
    fingerprints: {"retrom-runtime/qlie": "b".repeat(64)},
  });
  expect(prepared.resources[0]?.files).toEqual([pack.logicalKey, patchFile.logicalKey, fontFile.logicalKey]);
  expect(prepared.resources[0]?.paths).toEqual({
    [pack.logicalKey]: "GameData/data0.pack",
    [patchFile.logicalKey]: ".retrom/patches/chs/GameData/data9.pack",
    [fontFile.logicalKey]: ".retrom/patches/chs/font.ttf",
  });

  const originalConfig = configureRuntime({...directory, coreIds: ["qlie"], files, evidence, selection: {launch: "original"}});
  expect(originalConfig).toEqual({content: {kind: "QLIE_PROJECT"}, cores: {qlie: {options: {textEncoding: "auto"}}}});
  const originalPrepared = prepareRuntime({
    directory,
    config: originalConfig,
    files,
    fingerprints: {"retrom-runtime/qlie": "b".repeat(64)},
  });
  expect(originalPrepared.resources[0]?.files).toEqual([pack.logicalKey]);
});

it("propagates optional gbkWrappers in QLIE_RESOURCE_PATCH manifests and rejects non-boolean values", () => {
  const pack = file("GameData/data0.pack", 128, "1".repeat(64));
  const scriptFile = file(".retrom/patches/cn/scenario/01.s", 64, "2".repeat(64));
  const validText = JSON.stringify({
    kind: "QLIE_RESOURCE_PATCH",
    version: 1,
    overlayRoot: ".retrom/patches/cn",
    gbkWrappers: true,
    resources: [{logicalKey: scriptFile.logicalKey, sizeBytes: scriptFile.sizeBytes, sha256: scriptFile.sha256}],
  });
  const validBytes = new TextEncoder().encode(validText);
  const validManifest = file(".retrom/launches/cn.json", validBytes.byteLength, sha256(validBytes));
  const files = [pack, scriptFile, validManifest];
  const evidence = {[validManifest.logicalKey]: {text: validText}};

  const configured = configureRuntime({...directory, coreIds: ["qlie"], files, evidence});
  expect(configured.cores?.qlie?.options).toEqual({
    textEncoding: "auto",
    overlayRoot: ".retrom/patches/cn",
    gbkWrappers: true,
  });

  const launches = qliePatchLaunches({files, evidence, configuration: configured});
  expect(launches.items[0]?.configuration.cores?.qlie?.options).toEqual({textEncoding: "auto"});
  expect(launches.items[1]?.configuration.cores?.qlie?.options).toEqual({
    textEncoding: "auto",
    overlayRoot: ".retrom/patches/cn",
    gbkWrappers: true,
  });

  const badText = JSON.stringify({
    kind: "QLIE_RESOURCE_PATCH",
    version: 1,
    overlayRoot: ".retrom/patches/cn",
    gbkWrappers: "yes",
    resources: [{logicalKey: scriptFile.logicalKey, sizeBytes: scriptFile.sizeBytes, sha256: scriptFile.sha256}],
  });
  const badBytes = new TextEncoder().encode(badText);
  const badManifest = file(".retrom/launches/cn.json", badBytes.byteLength, sha256(badBytes));
  expect(() => configureRuntime({
    ...directory,
    coreIds: ["qlie"],
    files: [pack, scriptFile, badManifest],
    evidence: {[badManifest.logicalKey]: {text: badText}},
  })).toThrow("RUNTIME_PATCH_MANIFEST_INVALID");
});
