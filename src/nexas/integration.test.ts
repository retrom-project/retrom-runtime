// @vitest-environment node
import {createHash} from "node:crypto";
import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect, it} from "vitest";
import {configureRuntime} from "../runtime/configure.js";
import {prepareRuntime} from "../runtime/prepare.js";
import {nexasPatchLaunches, projectLaunchOptions} from "../runtime/kirikiri-patches.js";
import {runtimeCatalog} from "../runtime/catalog.js";
import {isNexasArchiveHeader, nexasHeaderBytes, nexasProjectRoot} from "../runtime/nexas.js";
import {configureHostInput} from "../../scripts/runtime-host-input.mjs";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const file = (logicalKey: string, sizeBytes = 128, digest = "a".repeat(64)) => ({
  name: logicalKey,
  logicalKey,
  sizeBytes,
  sha256: digest,
});
const directory = {platformId: "nexas", defaultCoreId: "opennexas", allowedCoreIds: ["opennexas"]};

function pacV1Header(fourthByte: number, count: number, packType: number, size = 64): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes[0] = 0x50; bytes[1] = 0x41; bytes[2] = 0x43; bytes[3] = fourthByte;
  new DataView(bytes.buffer).setUint32(4, count, true);
  new DataView(bytes.buffer).setUint32(8, packType, true);
  return bytes;
}

function pacV0Header(headerSize: number, firstChar: string, size = 64): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes[0] = 0x50; bytes[1] = 0x41; bytes[2] = 0x43;
  new DataView(bytes.buffer).setUint32(3, headerSize, true);
  bytes[7] = (~firstChar.charCodeAt(0)) & 0xff;
  return bytes;
}

it("declares nexas target with GAME_SAVE, ON_DEMAND_AND_PRELOAD, original/smooth video modes, and cursor schema", () => {
  const files = ["Config.pac", "Script.pac", "System.pac", "Visual.pac", "Voice.pac", "Data/Script.pac"].map(p => file(p));
  const config = configureRuntime({...directory, coreIds: ["opennexas"], files});
  expect(config).toEqual({content: {kind: "NEXAS_PROJECT"}, cores: {opennexas: {options: {textEncoding: "auto"}}}});

  const prepared = prepareRuntime({
    directory,
    config: {...config, cores: {opennexas: {options: {textEncoding: "cp932"}}}},
    files,
    fingerprints: {"retrom-runtime/nexas": "b".repeat(64)},
  });
  expect(prepared.targetId).toBe("nexas");
  expect(prepared.targetOptions).toEqual({textEncoding: "cp932"});
  expect(prepared.resources[0]).toMatchObject({kind: "FILE_TREE", files: files.map(item => item.logicalKey)});
  expect(prepared.checkpoint).toEqual({
    semantics: "GAME_SAVE",
    maxBytes: 128 * 1024 * 1024,
    writeFormat: "nexas-save-files-v1-storage-v1",
    readFormats: ["nexas-save-files-v1-storage-v1"],
  });

  const catalog = runtimeCatalog();
  const target = catalog.providers.flatMap(provider => provider.targets).find(item => item.id === "nexas");
  expect(target?.assetPaths).toEqual([
    "assets/content-io/sync-client.mjs",
    "assets/content-io/worker.mjs",
    "assets/ons/cjk-font.otf",
    "assets/opennexas/audio-worklet.mjs",
    "assets/opennexas/font.ttf",
    "assets/opennexas/opennexas-worker.mjs",
    "assets/opennexas/opennexas.mjs",
    "assets/opennexas/opennexas.wasm",
  ]);
  expect(target?.capabilities).toMatchObject({
    contentLoading: "ON_DEMAND_AND_PRELOAD",
    standardGamepad: true,
    requiresThreads: true,
    checkpoint: true,
  });
  expect(target?.capabilities.videoModes).toEqual(["original", "smooth"]);
  expect(target?.capabilities.videoModes).not.toContain("pixel");

  const binding = catalog.bindings.find(item => item.targetId === "nexas");
  expect(binding).toMatchObject({
    coreId: "opennexas",
    providerId: "retrom-runtime",
    platformIds: ["nexas"],
    contentKinds: ["NEXAS_PROJECT"],
    storageLayout: "ZIP_STORE",
  });
  expect(binding?.inputSchema?.mode).toBe("RAW_KEYBOARD_WITH_PAD");
  expect(binding?.controlGuide?.summary).toContain("NeXAS");
});

it("detects root, nested, Data/ update, and unpacked Script/*.bin + System.dat layouts while rejecting invalid trees", () => {
  expect(nexasProjectRoot([file("Script.pac"), file("Data/Script.pac")])).toBe("");
  expect(nexasProjectRoot([file("GameDir/Script.pac"), file("GameDir/Data/Script.pac")])).toBe("GameDir/");
  expect(nexasProjectRoot([file("GameDir/Script/000.bin"), file("GameDir/Config/System.dat")])).toBe("GameDir/");
  expect(nexasProjectRoot([file("Script/000.bin"), file("System.dat")])).toBe("");

  const nested = ["GameDir/Config.pac", "GameDir/Script.pac", "GameDir/Data/Script.pac"].map(p => file(p));
  const nestedPrepared = prepareRuntime({
    directory,
    config: configureRuntime({...directory, coreIds: ["opennexas"], files: nested}),
    files: nested,
    fingerprints: {"retrom-runtime/nexas": "b".repeat(64)},
  });
  expect(nestedPrepared.resources[0]?.paths).toEqual({
    "GameDir/Config.pac": "Config.pac",
    "GameDir/Script.pac": "Script.pac",
    "GameDir/Data/Script.pac": "Data/Script.pac",
  });

  for (const invalid of [
    [".retrom/patches/zh/Update.pac", "Game.exe"],
    ["readme.txt", "Game.exe"],
    ["Script/000.bin"],
    ["Script.pac", "script.pac"],
    ["GameA/Script.pac", "GameB/Script.pac"],
  ]) {
    expect(() => configureRuntime({...directory, coreIds: ["opennexas"], files: invalid.map(p => file(p))}))
      .toThrow("RUNTIME_NEXAS_PROJECT_INVALID");
  }
  expect(() => configureRuntime({...directory, coreIds: ["opennexas"], files: [file("Script.pac", nexasHeaderBytes - 1)]}))
    .toThrow("RUNTIME_NEXAS_PROJECT_INVALID");
});

it("validates bounded 16-byte NeXAS V1/V0 PAC headers via configureHostInput and rejects SoftPAL PAC v2 or bogus files", async () => {
  expect(isNexasArchiveHeader(pacV1Header(0x00, 204, 4))).toBe(true);
  expect(isNexasArchiveHeader(pacV1Header(0x10, 40, 4))).toBe(true);
  expect(isNexasArchiveHeader(pacV1Header(0x75, 194, 4))).toBe(true);
  expect(isNexasArchiveHeader(pacV0Header(48, "S"), {sizeBytes: 64})).toBe(true);
  // SoftPAL PAC v2 ("PAC " with space 0x20) must be rejected.
  expect(isNexasArchiveHeader(pacV1Header(0x20, 40, 0))).toBe(false);
  // Invalid packType (>7) or zero entry count must be rejected.
  expect(isNexasArchiveHeader(pacV1Header(0x00, 0, 4))).toBe(false);
  expect(isNexasArchiveHeader(pacV1Header(0x00, 10, 99))).toBe(false);

  const dir = await mkdtemp(join(tmpdir(), "retrom-nexas-detect-"));
  try {
    for (const [name, bytes] of [
      ["Script.pac", pacV1Header(0x00, 204, 4)],
      ["Config.pac", pacV1Header(0x75, 32, 4)],
      ["Table.pac", pacV0Header(32, "T")],
    ] as const) {
      const targetPath = join(dir, name);
      await writeFile(targetPath, bytes);
      const files = [file(name, bytes.byteLength, sha256(bytes))];
      const configured = await configureHostInput({
        platformId: "nexas",
        coreIds: ["opennexas"],
        files,
        locators: {[name]: {path: targetPath, offset: 0, sizeBytes: bytes.byteLength}},
      });
      expect(configured.evidence?.[name]?.prefixBase64).toBeDefined();
      expect(Buffer.from(configured.evidence![name]!.prefixBase64!, "base64").byteLength).toBe(nexasHeaderBytes);
      expect(configureRuntime(configured)).toEqual({
        content: {kind: "NEXAS_PROJECT"},
        cores: {opennexas: {options: {textEncoding: "auto"}}},
      });
    }

    const softpalBytes = pacV1Header(0x20, 12, 0);
    const softpalPath = join(dir, "data.pac");
    await writeFile(softpalPath, softpalBytes);
    const softpalFiles = [file("data.pac", softpalBytes.byteLength, sha256(softpalBytes))];
    const softpalInput = await configureHostInput({
      platformId: "nexas",
      coreIds: ["opennexas"],
      files: softpalFiles,
      locators: {"data.pac": {path: softpalPath, offset: 0, sizeBytes: softpalBytes.byteLength}},
    });
    expect(() => configureRuntime(softpalInput)).toThrow("RUNTIME_NEXAS_PROJECT_INVALID");
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

it("discovers NEXAS_RESOURCE_PATCH overlay manifests, selects defaults, and prepares active overlay only", () => {
  const script = file("GameDir/Script.pac", 128, "1".repeat(64));
  const patchPac = file("GameDir/.retrom/patches/chs/Update.pac", 64, "2".repeat(64));
  const fontFile = file("GameDir/.retrom/patches/chs/font.ttf", 64, "3".repeat(64));
  const manifestText = JSON.stringify({
    kind: "NEXAS_RESOURCE_PATCH",
    version: 1,
    label: "中文汉化补丁",
    overlayRoot: "GameDir/.retrom/patches/chs",
    textEncoding: "gbk",
    fontPath: fontFile.logicalKey,
    resources: [
      {logicalKey: patchPac.logicalKey, sizeBytes: patchPac.sizeBytes, sha256: patchPac.sha256},
      {logicalKey: fontFile.logicalKey, sizeBytes: fontFile.sizeBytes, sha256: fontFile.sha256},
    ],
  });
  const manifestBytes = new TextEncoder().encode(manifestText);
  const manifestFile = file("GameDir/.retrom/launches/chs.json", manifestBytes.byteLength, sha256(manifestBytes));
  const files = [script, patchPac, fontFile, manifestFile];
  const evidence = {[manifestFile.logicalKey]: {text: manifestText}};

  const configured = configureRuntime({...directory, coreIds: ["opennexas"], files, evidence});
  expect(configured).toEqual({
    content: {kind: "NEXAS_PROJECT"},
    cores: {
      opennexas: {
        options: {
          textEncoding: "gbk",
          overlayRoot: ".retrom/patches/chs",
          overlayFontPath: ".retrom/patches/chs/font.ttf",
        },
      },
    },
  });

  const launches = nexasPatchLaunches({files, evidence, configuration: configured});
  expect(launches).toEqual(projectLaunchOptions({files, evidence, configuration: configured}));
  expect(launches.items.map(item => [item.id, item.label])).toEqual([
    ["original", "原版资源"],
    ["GameDir/.retrom/patches/chs", "中文汉化补丁"],
  ]);
  expect(launches.selectedId).toBe("GameDir/.retrom/patches/chs");

  const prepared = prepareRuntime({
    directory,
    config: configured,
    files,
    fingerprints: {"retrom-runtime/nexas": "b".repeat(64)},
  });
  expect(prepared.resources[0]?.files).toEqual([script.logicalKey, patchPac.logicalKey, fontFile.logicalKey]);
  expect(prepared.resources[0]?.paths).toEqual({
    [script.logicalKey]: "Script.pac",
    [patchPac.logicalKey]: ".retrom/patches/chs/Update.pac",
    [fontFile.logicalKey]: ".retrom/patches/chs/font.ttf",
  });

  const originalConfig = configureRuntime({...directory, coreIds: ["opennexas"], files, evidence, selection: {launch: "original"}});
  expect(originalConfig).toEqual({content: {kind: "NEXAS_PROJECT"}, cores: {opennexas: {options: {textEncoding: "auto"}}}});
  const originalPrepared = prepareRuntime({
    directory,
    config: originalConfig,
    files,
    fingerprints: {"retrom-runtime/nexas": "b".repeat(64)},
  });
  expect(originalPrepared.resources[0]?.files).toEqual([script.logicalKey]);
});
