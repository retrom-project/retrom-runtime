import {afterEach, describe, expect, it} from "vitest";
import {mkdir, mkdtemp, rm, writeFile} from "node:fs/promises";
import {dirname, join} from "node:path";
import {tmpdir} from "node:os";
import {configureRuntime} from "../src/runtime/configure.js";
import {hashBytes} from "../src/runtime/identity.js";
import {prepareRuntime} from "../src/runtime/prepare.js";
import {configureHostInput, prepareHostInput} from "../scripts/runtime-host-input.mjs";
import {hostLaunchOptions} from "../scripts/runtime-kirikiri-patches.mjs";
import type {RuntimeContentFile} from "../src/runtime/types.js";

type LocatorMap = Record<string, {path: string; offset: number; sizeBytes: number}>;
type FixtureBundle = {dir: string; files: RuntimeContentFile[]; locators: LocatorMap};

const tempDirs: string[] = [];
afterEach(async () => {
  while (tempDirs.length) {await rm(tempDirs.pop()!, {recursive: true, force: true});}
});

const wolfDir = {platformId: "wolf", defaultCoreId: "wolf_web", allowedCoreIds: ["wolf_web"]};
const wolfFingerprints = {"retrom-runtime/wolf": "e".repeat(64)};

async function createWolfFixture(entries: Record<string, string>, manifests: Record<string, Record<string, unknown>> = {}): Promise<FixtureBundle> {
  const dir = await mkdtemp(join(tmpdir(), "retrom-wolf-overlay-"));
  tempDirs.push(dir);
  const files: RuntimeContentFile[] = [];
  const locators: LocatorMap = {};
  const addEntry = async (logicalKey: string, payload: string) => {
    const abs = join(dir, logicalKey);
    await mkdir(dirname(abs), {recursive: true});
    const raw = new TextEncoder().encode(payload);
    await writeFile(abs, raw);
    files.push({logicalKey, name: logicalKey.split("/").at(-1)!, sha256: hashBytes(raw), sizeBytes: raw.length});
    locators[logicalKey] = {path: abs, offset: 0, sizeBytes: raw.length};
  };
  for (const [key, content] of Object.entries(entries)) {await addEntry(key, content);}
  for (const [key, doc] of Object.entries(manifests)) {await addEntry(key, JSON.stringify(doc));}
  return {dir, files, locators};
}

function fileFacts(files: readonly RuntimeContentFile[], prefix: string) {
  return files
    .filter(item => item.logicalKey.startsWith(prefix))
    .map(({logicalKey, sizeBytes, sha256}) => ({logicalKey, sizeBytes, sha256}));
}

async function singleOverlayFixture(root = "", manifestPatch: Record<string, unknown> = {}) {
  const base = await createWolfFixture({
    [`${root}Data.wolf`]: "wolf-archive-bytes",
    [`${root}Game.ini`]: "[Start]\nSoftMode=0\n",
    [`${root}.retrom/patches/chs/Data/BasicData/Game.dat`]: "patched-game-dat",
    [`${root}.retrom/patches/chs/font.ttf`]: "patched-font-bytes",
  });
  const overlayRoot = `${root}.retrom/patches/chs`;
  const manifest = {
    kind: "WOLF_RESOURCE_PATCH",
    version: 1,
    label: "简中汉化补丁",
    overlayRoot,
    textEncoding: "gbk",
    fontPath: `${overlayRoot}/font.ttf`,
    sourceFiles: fileFacts(base.files, `${root}Data.wolf`),
    resources: fileFacts(base.files, `${overlayRoot}/`),
    ...manifestPatch,
  };
  const manifestKey = `${root}.retrom/launches/chs.json`;
  const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
  const abs = join(base.dir, manifestKey);
  await mkdir(dirname(abs), {recursive: true});
  await writeFile(abs, manifestBytes);
  return {
    dir: base.dir,
    files: [...base.files, {logicalKey: manifestKey, name: "chs.json", sha256: hashBytes(manifestBytes), sizeBytes: manifestBytes.length}],
    locators: {...base.locators, [manifestKey]: {path: abs, offset: 0, sizeBytes: manifestBytes.length}},
  };
}

describe("WOLF (.retrom/) resource-patch launch schemes", () => {
  it("keeps single-entry WOLF projects without .retrom/ unchanged", async () => {
    const plain = await createWolfFixture({"Data.wolf": "wolf", "Game.exe": "mz"});
    const configured = configureRuntime(await configureHostInput({
      platformId: "wolf", coreIds: ["wolf_web"], files: plain.files, locators: plain.locators,
    }));
    expect(configured).toEqual({
      content: {kind: "WOLF_PROJECT"},
      cores: {wolf_web: {options: {textEncoding: "auto"}}},
    });
    const launches = await hostLaunchOptions({
      platformId: "wolf", config: configured, files: plain.files, locators: plain.locators,
    });
    expect(launches).toEqual({items: [], selectedId: ""});
  });

  it("auto-selects a single patch, projects Original + Patched, strips inactive .retrom files, and replays savedContext", async () => {
    const f = await singleOverlayFixture();
    const configured = configureRuntime(await configureHostInput({
      platformId: "wolf", coreIds: ["wolf_web"], files: f.files, locators: f.locators,
    }));
    expect(configured).toEqual({
      content: {kind: "WOLF_PROJECT"},
      cores: {wolf_web: {options: {
        textEncoding: "gbk",
        overlayRoot: ".retrom/patches/chs",
        overlayFontPath: ".retrom/patches/chs/font.ttf",
      }}},
    });

    const launches = await hostLaunchOptions({
      platformId: "wolf", config: configured, files: f.files, locators: f.locators,
    });
    expect(launches).toEqual({
      selectedId: ".retrom/patches/chs",
      items: [
        {
          id: "original",
          label: "原版资源",
          configuration: {content: {kind: "WOLF_PROJECT"}, cores: {wolf_web: {options: {textEncoding: "auto"}}}},
        },
        {
          id: ".retrom/patches/chs",
          label: "简中汉化补丁",
          configuration: configured,
        },
      ],
    });

    // Original preparation excludes all .retrom/ files completely.
    const originalPrepared = prepareRuntime(await prepareHostInput({
      directory: wolfDir, config: launches.items[0]!.configuration, files: f.files, locators: f.locators, fingerprints: wolfFingerprints,
    }));
    expect(originalPrepared.resources[0]?.files.sort()).toEqual(["Data.wolf", "Game.ini"]);

    // Patched preparation includes only the active overlay directory (never .retrom/launches/).
    const patchedPrepared = prepareRuntime(await prepareHostInput({
      directory: wolfDir, config: configured, files: f.files, locators: f.locators, fingerprints: wolfFingerprints,
    }));
    expect(patchedPrepared.resources[0]?.files.sort()).toEqual([
      ".retrom/patches/chs/Data/BasicData/Game.dat",
      ".retrom/patches/chs/font.ttf",
      "Data.wolf",
      "Game.ini",
    ]);

    // Saved context replays the frozen patched options even if current game config switched back to original.
    const frozen = {
      coreId: patchedPrepared.coreId,
      providerId: patchedPrepared.providerId,
      targetId: patchedPrepared.targetId,
      coreFingerprint: patchedPrepared.coreFingerprint,
      romHash: patchedPrepared.romHash,
      checkpointFormat: patchedPrepared.checkpoint!.writeFormat,
      content: patchedPrepared.config.content,
      runtimeOptions: patchedPrepared.targetOptions,
    };
    const restored = prepareRuntime(await prepareHostInput({
      directory: wolfDir,
      config: launches.items[0]!.configuration,
      files: f.files,
      locators: f.locators,
      fingerprints: wolfFingerprints,
      savedContext: frozen,
    }));
    expect(restored.targetOptions).toEqual(patchedPrepared.targetOptions);
  });

  it("supports nested single-subdir WOLF projects with .retrom/ overlays", async () => {
    const f = await singleOverlayFixture("WrappedGame/");
    const configured = configureRuntime(await configureHostInput({
      platformId: "wolf", coreIds: ["wolf_web"], files: f.files, locators: f.locators,
    }));
    expect(configured.cores?.wolf_web?.options).toEqual({
      textEncoding: "gbk",
      overlayRoot: ".retrom/patches/chs",
      overlayFontPath: ".retrom/patches/chs/font.ttf",
    });
    const prepared = prepareRuntime(await prepareHostInput({
      directory: wolfDir, config: configured, files: f.files, locators: f.locators, fingerprints: wolfFingerprints,
    }));
    expect(prepared.resources[0]?.paths).toEqual({
      "WrappedGame/Data.wolf": "Data.wolf",
      "WrappedGame/Game.ini": "Game.ini",
      "WrappedGame/.retrom/patches/chs/Data/BasicData/Game.dat": ".retrom/patches/chs/Data/BasicData/Game.dat",
      "WrappedGame/.retrom/patches/chs/font.ttf": ".retrom/patches/chs/font.ttf",
    });
  });

  it("fails closed on multiple patches, tampered or unlisted overlay files, and unsafe overlayRoot", async () => {
    const base = await createWolfFixture({
      "Data.wolf": "wolf",
      ".retrom/patches/chs/a.dat": "a",
      ".retrom/patches/cht/b.dat": "b",
    });
    const withBoth = await createWolfFixture(
      {"Data.wolf": "wolf", ".retrom/patches/chs/a.dat": "a", ".retrom/patches/cht/b.dat": "b"},
      {
        ".retrom/launches/chs.json": {
          kind: "WOLF_RESOURCE_PATCH", version: 1, overlayRoot: ".retrom/patches/chs",
          resources: fileFacts(base.files, ".retrom/patches/chs/"),
        },
        ".retrom/launches/cht.json": {
          kind: "WOLF_RESOURCE_PATCH", version: 1, overlayRoot: ".retrom/patches/cht",
          resources: fileFacts(base.files, ".retrom/patches/cht/"),
        },
      },
    );
    await expect(configureHostInput({
      platformId: "wolf", coreIds: ["wolf_web"], files: withBoth.files, locators: withBoth.locators,
    }).then(configureRuntime)).rejects.toThrow("RUNTIME_LAUNCH_REQUIRED");

    const badKind = await singleOverlayFixture("", {kind: "SHIINA_RESOURCE_PATCH"});
    await expect(hostLaunchOptions({
      platformId: "wolf", config: {content: {kind: "WOLF_PROJECT"}}, files: badKind.files, locators: badKind.locators,
    })).rejects.toThrow("RUNTIME_PATCH_MANIFEST_INVALID");

    const badFont = await singleOverlayFixture("", {fontPath: "Data.wolf"});
    await expect(hostLaunchOptions({
      platformId: "wolf", config: {content: {kind: "WOLF_PROJECT"}}, files: badFont.files, locators: badFont.locators,
    })).rejects.toThrow("RUNTIME_PATCH_MANIFEST_INVALID");

    const valid = await singleOverlayFixture();
    await expect(prepareHostInput({
      directory: wolfDir,
      config: {content: {kind: "WOLF_PROJECT"}, cores: {wolf_web: {options: {textEncoding: "auto", overlayRoot: ".retrom/launches"}}}},
      files: valid.files, locators: valid.locators, fingerprints: wolfFingerprints,
    }).then(prepareRuntime)).rejects.toThrow("RUNTIME_OPTIONS_INVALID");
  });
});
