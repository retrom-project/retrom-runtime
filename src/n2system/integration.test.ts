// @vitest-environment node
import {createHash} from "node:crypto";
import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect, it} from "vitest";
import {configureRuntime} from "../runtime/configure.js";
import {prepareRuntime} from "../runtime/prepare.js";
import {n2systemPatchLaunches, projectLaunchOptions} from "../runtime/kirikiri-patches.js";
import {runtimeCatalog} from "../runtime/catalog.js";
import {
  isN2SystemArchiveHeader,
  n2systemHeaderBytes,
  n2systemProjectRoot,
} from "../runtime/n2system.js";
import {configureHostInput} from "../../scripts/runtime-host-input.mjs";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const file = (logicalKey: string, sizeBytes = 128, digest = "a".repeat(64)) => ({
  name: logicalKey,
  logicalKey,
  sizeBytes,
  sha256: digest,
});
const directory = {platformId: "n2system", defaultCoreId: "n2system", allowedCoreIds: ["n2system"]};

function syntheticNpaHeader(totalSize = 64): Uint8Array {
  const bytes = new Uint8Array(totalSize);
  bytes.set([0x4e, 0x50, 0x41, 0x01, 0x00, 0x00, 0x00], 0);
  return bytes;
}

function syntheticNpk2Header(totalSize = 64): Uint8Array {
  const bytes = new Uint8Array(totalSize);
  bytes.set([0x4e, 0x50, 0x4b, 0x32, 0x01, 0x00, 0x00, 0x00], 0);
  return bytes;
}

function syntheticNitroPakHeader(totalSize = 320): Uint8Array {
  const bytes = new Uint8Array(totalSize);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 2, true);
  view.setUint32(4, 10, true);
  view.setUint32(8, 256, true);
  view.setUint32(12, 64, true);
  return bytes;
}

function syntheticNpaSgHeader(tableSize = 64, totalSize = 256): Uint8Array {
  const bytes = new Uint8Array(totalSize);
  new DataView(bytes.buffer).setUint32(0, tableSize, true);
  return bytes;
}

it("declares n2system target with GAME_SAVE, ON_DEMAND_AND_PRELOAD, original/smooth video modes, and cursor input schema", () => {
  const files = ["game.exe", "nss.npa", "system.npa", "cg.npa", "sound.npa", "voice.npa"].map(path => file(path));
  const config = configureRuntime({...directory, coreIds: ["n2system"], files});
  expect(config).toEqual({content: {kind: "N2SYSTEM_PROJECT"}, cores: {n2system: {options: {textEncoding: "auto"}}}});

  const prepared = prepareRuntime({
    directory,
    config: {...config, cores: {n2system: {options: {textEncoding: "gbk"}}}},
    files,
    fingerprints: {"retrom-runtime/n2system": "b".repeat(64)},
  });
  expect(prepared.targetId).toBe("n2system");
  expect(prepared.targetOptions).toEqual({textEncoding: "gbk"});
  expect(prepared.resources[0]).toMatchObject({kind: "FILE_TREE", files: files.map(item => item.logicalKey)});
  expect(prepared.checkpoint).toEqual({
    semantics: "GAME_SAVE",
    maxBytes: 128 * 1024 * 1024,
    writeFormat: "n2system-save-files-v1-storage-v1",
    readFormats: ["n2system-save-files-v1-storage-v1"],
  });

  const catalog = runtimeCatalog();
  const target = catalog.providers.flatMap(provider => provider.targets).find(item => item.id === "n2system");
  expect(target?.assetPaths).toEqual([
    "assets/content-io/sync-client.mjs",
    "assets/content-io/worker.mjs",
    "assets/crysirror/audio-worklet.mjs",
    "assets/crysirror/font.ttf",
    "assets/crysirror/n2system-worker.mjs",
    "assets/crysirror/n2system.mjs",
    "assets/crysirror/n2system_bg.wasm",
  ]);
  expect(target?.capabilities).toMatchObject({
    contentLoading: "ON_DEMAND_AND_PRELOAD",
    standardGamepad: true,
    requiresThreads: true,
    checkpoint: true,
  });
  expect(target?.capabilities.videoModes).toEqual(["original", "smooth"]);
  expect(target?.capabilities.videoModes).not.toContain("pixel");

  const binding = catalog.bindings.find(item => item.targetId === "n2system");
  expect(binding).toMatchObject({
    coreId: "n2system",
    providerId: "retrom-runtime",
    platformIds: ["n2system"],
    contentKinds: ["N2SYSTEM_PROJECT"],
    storageLayout: "ZIP_STORE",
  });
  expect(binding?.inputSchema?.mode).toBe("RAW_KEYBOARD_WITH_PAD");
  expect(binding?.controlGuide?.summary).toContain("N2System");
});

it("detects archive and unpacked nss/nsb layouts while excluding .retrom/ and rejecting ambiguous roots", () => {
  expect(n2systemProjectRoot([file("nss.npa"), file("system.npa"), file("dx/op.ngs")])).toBe("");
  expect(n2systemProjectRoot([file("MyGame/NSS.NPA"), file("MyGame/game.exe")])).toBe("MyGame/");
  expect(n2systemProjectRoot([file("MyGame/script.npk"), file("MyGame/game.exe")])).toBe("MyGame/");
  expect(n2systemProjectRoot([file("MyGame/nss/0_boot.nss"), file("MyGame/system/system.ini")])).toBe("MyGame/");
  expect(n2systemProjectRoot([file("nss/0_boot.nsb"), file("system.ini")])).toBe("");

  const nestedFiles = ["MyGame/nss.npa", "MyGame/system.npa", "MyGame/game.exe"].map(path => file(path));
  const nestedConfig = configureRuntime({...directory, coreIds: ["n2system"], files: nestedFiles});
  const nestedPrepared = prepareRuntime({
    directory,
    config: nestedConfig,
    files: nestedFiles,
    fingerprints: {"retrom-runtime/n2system": "b".repeat(64)},
  });
  expect(nestedPrepared.resources[0]?.paths).toEqual({
    "MyGame/nss.npa": "nss.npa",
    "MyGame/system.npa": "system.npa",
    "MyGame/game.exe": "game.exe",
  });

  for (const invalid of [
    [".retrom/patches/cn/nss.npa", "game.exe"],
    ["IMAGE.PK2", "SCRIPT.PK2", "SOUND.PK2", "script.chs", "KIKOKUGAI.exe"],
    ["readme.txt", "game.exe"],
    ["nss/0_boot.nss"],
    ["nss.npa", "NSS.NPA"],
    ["GameA/nss.npa", "GameB/nss.npa"],
  ]) {
    expect(() => configureRuntime({...directory, coreIds: ["n2system"], files: invalid.map(path => file(path))}))
      .toThrow("RUNTIME_N2SYSTEM_PROJECT_INVALID");
  }
  expect(() => configureRuntime({...directory, coreIds: ["n2system"], files: [file("nss.npa", n2systemHeaderBytes - 1)]}))
    .toThrow("RUNTIME_N2SYSTEM_PROJECT_INVALID");
});

it("validates bounded 16-byte Nitroplus archive headers via configureHostInput and rejects unrelated archives", async () => {
  expect(isN2SystemArchiveHeader(syntheticNpaHeader())).toBe(true);
  expect(isN2SystemArchiveHeader(syntheticNpk2Header())).toBe(true);
  expect(isN2SystemArchiveHeader(syntheticNitroPakHeader())).toBe(true);
  expect(isN2SystemArchiveHeader(syntheticNpaSgHeader(64, 256), {logicalKey: "nss.npa", sizeBytes: 256})).toBe(true);
  expect(isN2SystemArchiveHeader(syntheticNpaSgHeader(64, 256), {logicalKey: "other.pak", sizeBytes: 256})).toBe(false);
  expect(isN2SystemArchiveHeader(new TextEncoder().encode("NOT_A_NITROPLUS_ARCHIVE_PAYLOAD_1234"), {logicalKey: "nss.npa", sizeBytes: 36})).toBe(false);
  expect(isN2SystemArchiveHeader(new Uint8Array([0x41, 0x52, 0x43, 0x56, 0x45, 0x00, 0x00, 0x00, 0x7a, 0x00, 0x00, 0x5a, 0x78, 0xda, 0x8b, 0x2f]), {logicalKey: "script.npa", sizeBytes: 216778})).toBe(false);
  expect(isN2SystemArchiveHeader(new Uint8Array(64), {logicalKey: "nss.npa", sizeBytes: 64})).toBe(false);

  const dir = await mkdtemp(join(tmpdir(), "retrom-n2system-detect-"));
  try {
    for (const [name, bytes] of [
      ["nss.npa", syntheticNpaHeader()],
      ["script.npk", syntheticNpk2Header()],
      ["data.pak", syntheticNitroPakHeader()],
      ["sg.npa", syntheticNpaSgHeader(64, 256)],
    ] as const) {
      const archivePath = join(dir, name);
      await writeFile(archivePath, bytes);
      const files = [file(name, bytes.byteLength, sha256(bytes))];
      const configured = await configureHostInput({
        platformId: "n2system",
        coreIds: ["n2system"],
        files,
        locators: {[name]: {path: archivePath, offset: 0, sizeBytes: bytes.byteLength}},
      });
      expect(configured.evidence?.[name]?.prefixBase64).toBeDefined();
      expect(Buffer.from(configured.evidence![name]!.prefixBase64!, "base64").byteLength).toBe(n2systemHeaderBytes);
      expect(configureRuntime(configured)).toEqual({
        content: {kind: "N2SYSTEM_PROJECT"},
        cores: {n2system: {options: {textEncoding: "auto"}}},
      });
    }

    const bogusBytes = new TextEncoder().encode("NOT_AN_N2SYSTEM_ARCHIVE_PAYLOAD_1234567890");
    const bogusPath = join(dir, "bogus.npa");
    await writeFile(bogusPath, bogusBytes);
    const bogusFiles = [file("bogus.npa", bogusBytes.byteLength, sha256(bogusBytes))];
    const bogusInput = await configureHostInput({
      platformId: "n2system",
      coreIds: ["n2system"],
      files: bogusFiles,
      locators: {"bogus.npa": {path: bogusPath, offset: 0, sizeBytes: bogusBytes.byteLength}},
    });
    expect(() => configureRuntime(bogusInput)).toThrow("RUNTIME_N2SYSTEM_PROJECT_INVALID");
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

it("discovers N2SYSTEM_RESOURCE_PATCH overlay manifests, selects unique defaults, and prepares active overlay only", () => {
  const nss = file("MyGame/nss.npa", 128, "1".repeat(64));
  const patchFile = file("MyGame/.retrom/patches/chs/nss-1.npa", 64, "2".repeat(64));
  const fontFile = file("MyGame/.retrom/patches/chs/font.ttf", 64, "3".repeat(64));
  const manifestText = JSON.stringify({
    kind: "N2SYSTEM_RESOURCE_PATCH",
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
  const files = [nss, patchFile, fontFile, manifestFile];
  const evidence = {[manifestFile.logicalKey]: {text: manifestText}};

  const configured = configureRuntime({...directory, coreIds: ["n2system"], files, evidence});
  expect(configured).toEqual({
    content: {kind: "N2SYSTEM_PROJECT"},
    cores: {
      n2system: {
        options: {
          textEncoding: "gbk",
          overlayRoot: ".retrom/patches/chs",
          overlayFontPath: ".retrom/patches/chs/font.ttf",
        },
      },
    },
  });

  const launches = n2systemPatchLaunches({files, evidence, configuration: configured});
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
    fingerprints: {"retrom-runtime/n2system": "b".repeat(64)},
  });
  expect(prepared.resources[0]?.files).toEqual([nss.logicalKey, patchFile.logicalKey, fontFile.logicalKey]);
  expect(prepared.resources[0]?.paths).toEqual({
    [nss.logicalKey]: "nss.npa",
    [patchFile.logicalKey]: ".retrom/patches/chs/nss-1.npa",
    [fontFile.logicalKey]: ".retrom/patches/chs/font.ttf",
  });

  const originalConfig = configureRuntime({...directory, coreIds: ["n2system"], files, evidence, selection: {launch: "original"}});
  expect(originalConfig).toEqual({content: {kind: "N2SYSTEM_PROJECT"}, cores: {n2system: {options: {textEncoding: "auto"}}}});
  const originalPrepared = prepareRuntime({
    directory,
    config: originalConfig,
    files,
    fingerprints: {"retrom-runtime/n2system": "b".repeat(64)},
  });
  expect(originalPrepared.resources[0]?.files).toEqual([nss.logicalKey]);
});
