import {afterEach, describe, expect, it} from "vitest";
import {mkdtemp, rm, writeFile, mkdir} from "node:fs/promises";
import {dirname, join} from "node:path";
import {tmpdir} from "node:os";
import {hashBytes} from "../src/runtime/identity.js";
import {configureRuntime} from "../src/runtime/configure.js";
import {prepareRuntime} from "../src/runtime/prepare.js";
import {hostLaunchOptions} from "../scripts/runtime-kirikiri-patches.mjs";
import {configureHostInput, prepareHostInput} from "../scripts/runtime-host-input.mjs";
import type {RuntimeContentFile} from "../src/runtime/types.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) {await rm(roots.pop()!, {recursive: true, force: true});}
});

const directory = {platformId: "bgi", defaultCoreId: "ethornell", allowedCoreIds: ["ethornell"]};
const fingerprints = {"retrom-runtime/bgi": "f".repeat(64)};

async function writeTree(entries: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "retrom-bgi-patch-"));
  roots.push(root);
  const files: RuntimeContentFile[] = [];
  const locators: Record<string, {path: string; offset: number; sizeBytes: number}> = {};
  for (const [logicalKey, text] of Object.entries(entries)) {
    const full = join(root, logicalKey);
    await mkdir(dirname(full), {recursive: true});
    const bytes = new TextEncoder().encode(text);
    await writeFile(full, bytes);
    files.push({logicalKey, name: logicalKey.split("/").at(-1)!, sha256: hashBytes(bytes), sizeBytes: bytes.length});
    locators[logicalKey] = {path: full, offset: 0, sizeBytes: bytes.length};
  }
  return {root, files, locators};
}

function fact(file: RuntimeContentFile) {
  return {logicalKey: file.logicalKey, sizeBytes: file.sizeBytes, sha256: file.sha256};
}

async function addManifest(
  root: string,
  files: RuntimeContentFile[],
  locators: Record<string, {path: string; offset: number; sizeBytes: number}>,
  id: string,
  manifest: Record<string, unknown>,
) {
  const text = JSON.stringify(manifest);
  const logicalKey = `.retrom/launches/${id}.json`;
  const full = join(root, logicalKey);
  await mkdir(dirname(full), {recursive: true});
  const bytes = new TextEncoder().encode(text);
  await writeFile(full, bytes);
  const manifestFile: RuntimeContentFile = {logicalKey, name: `${id}.json`, sha256: hashBytes(bytes), sizeBytes: bytes.length};
  return {
    files: [...files, manifestFile],
    locators: {...locators, [logicalKey]: {path: full, offset: 0, sizeBytes: bytes.length}},
  };
}

async function multiEntryFixture(overrides: Record<string, unknown> = {}) {
  const base = await writeTree({
    "system.arc": "base-system",
    "data01000.arc": "base-data",
    "Game.exe": "pe-base",
    ".retrom/patches/chs/system.arc": "patched-system",
    ".retrom/patches/chs/data_chs.arc": "patched-arc",
    ".retrom/patches/chs/font.otf": "patched-font",
  });
  const resources = base.files.filter(f => f.logicalKey.startsWith(".retrom/patches/chs/")).map(fact);
  return addManifest(base.root, base.files, base.locators, "chs", {
    kind: "BGI_RESOURCE_PATCH",
    version: 1,
    label: "简体中文补丁",
    overlayRoot: ".retrom/patches/chs",
    textEncoding: "gbk",
    fontPath: ".retrom/patches/chs/font.otf",
    resources,
    ...overrides,
  });
}

describe("BGI resource-patch launch schemes (KiriKiri-aligned)", () => {
  it("keeps CatSystem2 text codepage fields outside the BGI manifest contract", async () => {
    const f = await multiEntryFixture({textCodepagePath: ".retrom/patches/chs/font.otf"});
    await expect(configureHostInput({platformId: "bgi", coreIds: ["ethornell"], files: f.files, locators: f.locators})
      .then(configureRuntime)).rejects.toThrow("RUNTIME_PATCH_MANIFEST_INVALID");
  });
  it("auto-selects a single BGI patch on import, projects Original + Patched schemes, and prepares both", async () => {
    const f = await multiEntryFixture();
    const configured = configureRuntime(await configureHostInput({
      platformId: "bgi", coreIds: ["ethornell"], files: f.files, locators: f.locators,
    }));
    expect(configured).toEqual({
      content: {kind: "BGI_PROJECT", entryFile: "system.arc"},
      cores: {ethornell: {options: {textEncoding: "gbk", overlayRoot: ".retrom/patches/chs", overlayFontPath: ".retrom/patches/chs/font.otf"}}},
    });

    const launches = await hostLaunchOptions({
      platformId: "bgi", config: configured, files: f.files, locators: f.locators,
    });
    expect(launches).toEqual({
      selectedId: ".retrom/patches/chs",
      items: [
        {
          id: "original",
          label: "原版资源",
          configuration: {content: {kind: "BGI_PROJECT", entryFile: "system.arc"}, cores: {ethornell: {options: {textEncoding: "auto"}}}},
        },
        {
          id: ".retrom/patches/chs",
          label: "简体中文补丁",
          configuration: configured,
        },
      ],
    });

    const originalRun = prepareRuntime(await prepareHostInput({
      directory, config: launches.items[0]!.configuration, files: f.files, locators: f.locators, fingerprints,
    }));
    expect(originalRun.targetOptions).toEqual({textEncoding: "auto"});

    const patchedRun = prepareRuntime(await prepareHostInput({
      directory, config: launches.items[1]!.configuration, files: f.files, locators: f.locators, fingerprints,
    }));
    expect(patchedRun.targetOptions).toEqual({
      textEncoding: "gbk", overlayRoot: ".retrom/patches/chs", overlayFontPath: ".retrom/patches/chs/font.otf",
    });

    const origSelected = await hostLaunchOptions({
      platformId: "bgi", config: launches.items[0]!.configuration, files: f.files, locators: f.locators,
    });
    expect(origSelected.selectedId).toBe("original");

    // Frozen save context still replays its recorded runtimeOptions.
    const savedContext = {
      coreId: "ethornell", providerId: "retrom-runtime", targetId: "bgi", coreFingerprint: fingerprints["retrom-runtime/bgi"],
      romHash: originalRun.romHash, checkpointFormat: originalRun.checkpoint!.writeFormat,
      content: {kind: "BGI_PROJECT", entryFile: "system.arc"}, runtimeOptions: {textEncoding: "auto"},
    };
    const resumed = prepareRuntime(await prepareHostInput({
      directory, config: configured, files: f.files, locators: f.locators, fingerprints, savedContext,
    }));
    expect(resumed.targetOptions).toEqual({textEncoding: "auto"});
  });

  it("requires explicit launch selection when multiple BGI patch manifests exist", async () => {
    const base = await writeTree({
      "system.arc": "base-system",
      "Game.exe": "pe-base",
      ".retrom/patches/chs/patch.arc": "chs",
      ".retrom/patches/cht/patch.arc": "cht",
    });
    const chsRes = base.files.filter(f => f.logicalKey.startsWith(".retrom/patches/chs/")).map(fact);
    const chtRes = base.files.filter(f => f.logicalKey.startsWith(".retrom/patches/cht/")).map(fact);
    const step1 = await addManifest(base.root, base.files, base.locators, "chs", {
      kind: "BGI_RESOURCE_PATCH", version: 1, overlayRoot: ".retrom/patches/chs", textEncoding: "gbk", resources: chsRes,
    });
    const step2 = await addManifest(base.root, step1.files, step1.locators, "cht", {
      kind: "BGI_RESOURCE_PATCH", version: 1, overlayRoot: ".retrom/patches/cht", textEncoding: "utf-8", resources: chtRes,
    });
    const input = await configureHostInput({
      platformId: "bgi", coreIds: ["ethornell"], files: step2.files, locators: step2.locators,
    });
    expect(() => configureRuntime(input)).toThrow("RUNTIME_LAUNCH_REQUIRED");
  });

  it("fails closed on unlisted overlay files, invalid textEncoding, or out-of-overlay fontPath", async () => {
    const badFont = await multiEntryFixture({fontPath: "Game.exe"});
    await expect(hostLaunchOptions({
      platformId: "bgi", config: {content: {kind: "BGI_PROJECT", entryFile: "system.arc"}},
      files: badFont.files, locators: badFont.locators,
    })).rejects.toThrow("RUNTIME_PATCH_MANIFEST_INVALID");

    const badEncoding = await multiEntryFixture({textEncoding: "latin1"});
    await expect(hostLaunchOptions({
      platformId: "bgi", config: {content: {kind: "BGI_PROJECT", entryFile: "system.arc"}},
      files: badEncoding.files, locators: badEncoding.locators,
    })).rejects.toThrow("RUNTIME_PATCH_MANIFEST_INVALID");

    const singleEntry = await writeTree({"system.arc": "base", "Game.exe": "pe"});
    const none = await hostLaunchOptions({
      platformId: "bgi", config: {content: {kind: "BGI_PROJECT", entryFile: "system.arc"}},
      files: singleEntry.files, locators: singleEntry.locators,
    });
    expect(none).toEqual({items: [], selectedId: ""});
  });
});
