// @vitest-environment node
import {createHash} from "node:crypto";
import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect, it} from "vitest";
import {configureRuntime} from "../runtime/configure.js";
import {prepareRuntime} from "../runtime/prepare.js";
import {majiroPatchLaunches, projectLaunchOptions} from "../runtime/kirikiri-patches.js";
import {runtimeCatalog} from "../runtime/catalog.js";
import {
  isMajiroArchiveHeader,
  isMajiroScriptHeader,
  majiroHeaderBytes,
  majiroProjectRoot,
} from "../runtime/majiro.js";
import {majiroDerivedMediaDir, majiroDerivedMediaManifestPath} from "./media.js";
import {configureHostInput} from "../../scripts/runtime-host-input.mjs";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const file = (logicalKey: string, sizeBytes = 128, digest = "a".repeat(64)) => ({
  name: logicalKey,
  logicalKey,
  sizeBytes,
  sha256: digest,
});
const directory = {platformId: "majiro", defaultCoreId: "majiro", allowedCoreIds: ["majiro"]};

function magicBytes(magic: string, totalSize = 64): Uint8Array {
  const bytes = new Uint8Array(totalSize);
  for (let i = 0; i < magic.length; i += 1) {bytes[i] = magic.charCodeAt(i);}
  return bytes;
}

it("declares majiro target with GAME_SAVE, ON_DEMAND_AND_PRELOAD, original/smooth video modes, and cursor input schema", () => {
  const files = ["game.exe", "scenario.arc", "data.arc", "voice.arc", "majiro.env"].map(path => file(path));
  const config = configureRuntime({...directory, coreIds: ["majiro"], files});
  expect(config).toEqual({content: {kind: "MAJIRO_PROJECT"}, cores: {majiro: {options: {textEncoding: "auto"}}}});

  const prepared = prepareRuntime({
    directory,
    config: {...config, cores: {majiro: {options: {textEncoding: "gbk"}}}},
    files,
    fingerprints: {"retrom-runtime/majiro": "b".repeat(64)},
  });
  expect(prepared.targetId).toBe("majiro");
  expect(prepared.targetOptions).toEqual({textEncoding: "gbk"});
  expect(prepared.resources[0]).toMatchObject({kind: "FILE_TREE", files: files.map(item => item.logicalKey)});
  expect(prepared.checkpoint).toEqual({
    semantics: "GAME_SAVE",
    maxBytes: 128 * 1024 * 1024,
    writeFormat: "majiro-save-files-v1-storage-v1",
    readFormats: ["majiro-save-files-v1-storage-v1"],
  });

  const catalog = runtimeCatalog();
  const target = catalog.providers.flatMap(provider => provider.targets).find(item => item.id === "majiro");
  expect(target?.assetPaths).toEqual([
    "assets/content-io/sync-client.mjs",
    "assets/content-io/worker.mjs",
    "assets/majiro/font.ttf",
    "assets/majiro/majiro-worker.mjs",
    "assets/majiro/majiro.mjs",
    "assets/majiro/majiro_bg.wasm",
  ]);
  expect(target?.capabilities).toMatchObject({
    contentLoading: "ON_DEMAND_AND_PRELOAD",
    standardGamepad: true,
    requiresThreads: true,
    checkpoint: true,
  });
  expect(target?.capabilities.videoModes).toEqual(["original", "smooth"]);
  expect(target?.capabilities.videoModes).not.toContain("pixel");

  const binding = catalog.bindings.find(item => item.targetId === "majiro");
  expect(binding).toMatchObject({
    coreId: "majiro",
    providerId: "retrom-runtime",
    platformIds: ["majiro"],
    contentKinds: ["MAJIRO_PROJECT"],
    storageLayout: "ZIP_STORE",
  });
  expect(binding?.inputSchema?.mode).toBe("RAW_KEYBOARD_WITH_PAD");
  expect(binding?.controlGuide?.summary).toContain("Majiro");
});

it("detects archive and unpacked start.mjo layouts while ignoring backup subdir arcs and .retrom/", () => {
  expect(majiroProjectRoot([file("scenario.arc"), file("bakup/fastdata.arc")])).toBe("");
  expect(majiroProjectRoot([file("MyGame/scenario.arc"), file("MyGame/bakup/fastdata.arc")])).toBe("MyGame/");
  expect(majiroProjectRoot([file("MyGame/start.mjo"), file("MyGame/game.exe")])).toBe("MyGame/");
  expect(majiroProjectRoot([file("start.mjo"), file("majiro.env")])).toBe("");

  const nestedFiles = ["MyGame/scenario.arc", "MyGame/data.arc", "MyGame/game.exe"].map(path => file(path));
  const nestedConfig = configureRuntime({...directory, coreIds: ["majiro"], files: nestedFiles});
  const nestedPrepared = prepareRuntime({
    directory,
    config: nestedConfig,
    files: nestedFiles,
    fingerprints: {"retrom-runtime/majiro": "b".repeat(64)},
  });
  expect(nestedPrepared.resources[0]?.paths).toEqual({
    "MyGame/scenario.arc": "scenario.arc",
    "MyGame/data.arc": "data.arc",
    "MyGame/game.exe": "game.exe",
  });

  for (const invalid of [
    [".retrom/patches/cn/update1.arc", "game.exe"],
    ["readme.txt", "game.exe"],
    ["scenario.arc", "SCENARIO.ARC"],
    ["GameA/scenario.arc", "GameB/scenario.arc"],
  ]) {
    expect(() => configureRuntime({...directory, coreIds: ["majiro"], files: invalid.map(path => file(path))}))
      .toThrow("RUNTIME_MAJIRO_PROJECT_INVALID");
  }
  expect(() => configureRuntime({...directory, coreIds: ["majiro"], files: [file("scenario.arc", majiroHeaderBytes - 1)]}))
    .toThrow("RUNTIME_MAJIRO_PROJECT_INVALID");
});

it("validates bounded 16-byte Majiro archive/script headers via configureHostInput and rejects non-Majiro arcs", async () => {
  expect(isMajiroArchiveHeader(magicBytes("MajiroArcV1.000\0"))).toBe(true);
  expect(isMajiroArchiveHeader(magicBytes("MajiroArcV2.000\0"))).toBe(true);
  expect(isMajiroArchiveHeader(magicBytes("MajiroArcV3.000\0"))).toBe(true);
  expect(isMajiroArchiveHeader(magicBytes("BURIKO ARC20\0\0\0\0"))).toBe(false);
  expect(isMajiroScriptHeader(magicBytes("MajiroObjV1.000\0"))).toBe(true);
  expect(isMajiroScriptHeader(magicBytes("MajiroObjX1.000\0"))).toBe(true);
  expect(isMajiroScriptHeader(magicBytes("NOT_MAJIRO_OBJ!\0"))).toBe(false);

  const dir = await mkdtemp(join(tmpdir(), "retrom-majiro-detect-"));
  try {
    for (const [name, bytes] of [
      ["scenario.arc", magicBytes("MajiroArcV2.000\0")],
      ["data.arc", magicBytes("MajiroArcV3.000\0")],
      ["start.mjo", magicBytes("MajiroObjX1.000\0")],
    ] as const) {
      const targetPath = join(dir, name);
      await writeFile(targetPath, bytes);
      const files = [file(name, bytes.byteLength, sha256(bytes))];
      const configured = await configureHostInput({
        platformId: "majiro",
        coreIds: ["majiro"],
        files,
        locators: {[name]: {path: targetPath, offset: 0, sizeBytes: bytes.byteLength}},
      });
      expect(configured.evidence?.[name]?.prefixBase64).toBeDefined();
      expect(Buffer.from(configured.evidence![name]!.prefixBase64!, "base64").byteLength).toBe(majiroHeaderBytes);
      expect(configureRuntime(configured)).toEqual({
        content: {kind: "MAJIRO_PROJECT"},
        cores: {majiro: {options: {textEncoding: "auto"}}},
      });
    }

    const bgiBytes = magicBytes("BURIKO ARC20\0\0\0\0");
    const bgiPath = join(dir, "system.arc");
    await writeFile(bgiPath, bgiBytes);
    const bgiFiles = [file("system.arc", bgiBytes.byteLength, sha256(bgiBytes))];
    const bgiInput = await configureHostInput({
      platformId: "majiro",
      coreIds: ["majiro"],
      files: bgiFiles,
      locators: {"system.arc": {path: bgiPath, offset: 0, sizeBytes: bgiBytes.byteLength}},
    });
    expect(() => configureRuntime(bgiInput)).toThrow("RUNTIME_MAJIRO_PROJECT_INVALID");
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

it("discovers MAJIRO_RESOURCE_PATCH overlay manifests, selects unique defaults, and prepares active overlay only", () => {
  const scenario = file("MyGame/scenario.arc", 128, "1".repeat(64));
  const patchFile = file("MyGame/.retrom/patches/chs/update1.arc", 64, "2".repeat(64));
  const fontFile = file("MyGame/.retrom/patches/chs/font.ttf", 64, "3".repeat(64));
  const manifestText = JSON.stringify({
    kind: "MAJIRO_RESOURCE_PATCH",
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
  const files = [scenario, patchFile, fontFile, manifestFile];
  const evidence = {[manifestFile.logicalKey]: {text: manifestText}};

  const configured = configureRuntime({...directory, coreIds: ["majiro"], files, evidence});
  expect(configured).toEqual({
    content: {kind: "MAJIRO_PROJECT"},
    cores: {
      majiro: {
        options: {
          textEncoding: "gbk",
          overlayRoot: ".retrom/patches/chs",
          overlayFontPath: ".retrom/patches/chs/font.ttf",
        },
      },
    },
  });

  const launches = majiroPatchLaunches({files, evidence, configuration: configured});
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
    fingerprints: {"retrom-runtime/majiro": "b".repeat(64)},
  });
  expect(prepared.resources[0]?.files).toEqual([scenario.logicalKey, patchFile.logicalKey, fontFile.logicalKey]);
  expect(prepared.resources[0]?.paths).toEqual({
    [scenario.logicalKey]: "scenario.arc",
    [patchFile.logicalKey]: ".retrom/patches/chs/update1.arc",
    [fontFile.logicalKey]: ".retrom/patches/chs/font.ttf",
  });

  const originalConfig = configureRuntime({...directory, coreIds: ["majiro"], files, evidence, selection: {launch: "original"}});
  expect(originalConfig).toEqual({content: {kind: "MAJIRO_PROJECT"}, cores: {majiro: {options: {textEncoding: "auto"}}}});
  const originalPrepared = prepareRuntime({
    directory,
    config: originalConfig,
    files,
    fingerprints: {"retrom-runtime/majiro": "b".repeat(64)},
  });
  expect(originalPrepared.resources[0]?.files).toEqual([scenario.logicalKey]);
});

it("includes .retrom/media/majiro/ in prepareRuntime without triggering launch schemes or leaking patches", () => {
  const mediaClip = `${majiroDerivedMediaDir}clip-0001-0123456789ab.mp4`;
  const files = [
    file("SubDir/scenario.arc", 128, "1".repeat(64)),
    file(`SubDir/${majiroDerivedMediaManifestPath}`, 256, "2".repeat(64)),
    file(`SubDir/${mediaClip}`, 512, "3".repeat(64)),
    file(`SubDir/${majiroDerivedMediaDir}.retrom/escape.mp4`, 64, "4".repeat(64)),
  ];
  const config = configureRuntime({...directory, coreIds: ["majiro"], files});
  expect(config).toEqual({content: {kind: "MAJIRO_PROJECT"}, cores: {majiro: {options: {textEncoding: "auto"}}}});
  expect(projectLaunchOptions({files, configuration: config})).toEqual({items: [], selectedId: ""});

  const prepared = prepareRuntime({
    directory,
    config,
    files,
    fingerprints: {"retrom-runtime/majiro": "b".repeat(64)},
  });
  expect(prepared.resources[0]?.files).toEqual([
    "SubDir/scenario.arc",
    `SubDir/${majiroDerivedMediaManifestPath}`,
    `SubDir/${mediaClip}`,
  ]);
  expect(prepared.resources[0]?.paths).toEqual({
    "SubDir/scenario.arc": "scenario.arc",
    [`SubDir/${majiroDerivedMediaManifestPath}`]: majiroDerivedMediaManifestPath,
    [`SubDir/${mediaClip}`]: mediaClip,
  });
});
