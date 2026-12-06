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

const shiinaDir = {platformId: "shiina", defaultCoreId: "openshiina", allowedCoreIds: ["openshiina"]};
const shiinaFingerprints = {"retrom-runtime/shiina": "e".repeat(64)};

async function createShiinaFixture(entries: Record<string, string>, manifests: Record<string, Record<string, unknown>> = {}): Promise<FixtureBundle> {
  const dir = await mkdtemp(join(tmpdir(), "retrom-shiina-overlay-"));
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
  const base = await createShiinaFixture({
    [`${root}RIO.INI`]: "[ShiinaRio]\nVersion=2.50\n",
    [`${root}DATA.WAR`]: "base-war-bytes",
    [`${root}.retrom/patches/chs/sjs.pk2`]: "pk02-translation-bytes",
    [`${root}.retrom/patches/chs/font.ttf`]: "ttf-overlay-bytes",
  });
  const overlayRoot = `${root}.retrom/patches/chs`;
  const manifest = {
    kind: "SHIINA_RESOURCE_PATCH",
    version: 1,
    label: "未来視汉化补丁 (简中)",
    overlayRoot,
    textEncoding: "gbk",
    fontPath: `${overlayRoot}/font.ttf`,
    sourceFiles: fileFacts(base.files, `${root}DATA.WAR`),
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

describe("ShiinaRio (.retrom/) resource-patch launch schemes", () => {
  it("keeps CatSystem2 text codepage fields outside the ShiinaRio manifest contract", async () => {
    const f = await singleOverlayFixture("", {textCodepagePath: ".retrom/patches/chs/font.ttf"});
    await expect(configureHostInput({platformId: "shiina", coreIds: ["openshiina"], files: f.files, locators: f.locators})
      .then(configureRuntime)).rejects.toThrow("RUNTIME_PATCH_MANIFEST_INVALID");
  });
  it("keeps single-entry ShiinaRio projects without .retrom/ unchanged", async () => {
    const plain = await createShiinaFixture({"RIO.INI": "[ShiinaRio]\n", "DATA.WAR": "war"});
    const configured = configureRuntime(await configureHostInput({
      platformId: "shiina", coreIds: ["openshiina"], files: plain.files, locators: plain.locators,
    }));
    expect(configured).toEqual({
      content: {kind: "SHIINA_PROJECT"},
      cores: {openshiina: {options: {textEncoding: "auto"}}},
    });
    const launches = await hostLaunchOptions({
      platformId: "shiina", config: configured, files: plain.files, locators: plain.locators,
    });
    expect(launches).toEqual({items: [], selectedId: ""});
  });

  it("auto-selects a single patch, projects Original + Patched, strips inactive .retrom files, and replays savedContext", async () => {
    const f = await singleOverlayFixture();
    const configured = configureRuntime(await configureHostInput({
      platformId: "shiina", coreIds: ["openshiina"], files: f.files, locators: f.locators,
    }));
    expect(configured).toEqual({
      content: {kind: "SHIINA_PROJECT"},
      cores: {openshiina: {options: {
        textEncoding: "gbk",
        overlayRoot: ".retrom/patches/chs",
        overlayFontPath: ".retrom/patches/chs/font.ttf",
      }}},
    });

    const launches = await hostLaunchOptions({
      platformId: "shiina", config: configured, files: f.files, locators: f.locators,
    });
    expect(launches).toEqual({
      selectedId: ".retrom/patches/chs",
      items: [
        {
          id: "original",
          label: "原版资源",
          configuration: {content: {kind: "SHIINA_PROJECT"}, cores: {openshiina: {options: {textEncoding: "auto"}}}},
        },
        {
          id: ".retrom/patches/chs",
          label: "未来視汉化补丁 (简中)",
          configuration: configured,
        },
      ],
    });

    const origPrepared = prepareRuntime(await prepareHostInput({
      directory: shiinaDir, config: launches.items[0]!.configuration, files: f.files, locators: f.locators, fingerprints: shiinaFingerprints,
    }));
    expect(origPrepared.targetOptions).toEqual({textEncoding: "auto"});
    expect(origPrepared.resources[0]!.files).toEqual(["RIO.INI", "DATA.WAR"]);

    const patchedPrepared = prepareRuntime(await prepareHostInput({
      directory: shiinaDir, config: launches.items[1]!.configuration, files: f.files, locators: f.locators, fingerprints: shiinaFingerprints,
    }));
    expect(patchedPrepared.targetOptions).toEqual({
      textEncoding: "gbk",
      overlayRoot: ".retrom/patches/chs",
      overlayFontPath: ".retrom/patches/chs/font.ttf",
    });
    expect(patchedPrepared.resources[0]!.files).toEqual([
      "RIO.INI",
      "DATA.WAR",
      ".retrom/patches/chs/sjs.pk2",
      ".retrom/patches/chs/font.ttf",
    ]);
    expect(patchedPrepared.romHash).toBe(origPrepared.romHash);

    const savedOriginal = {
      coreId: "openshiina", providerId: "retrom-runtime", targetId: "shiina",
      coreFingerprint: shiinaFingerprints["retrom-runtime/shiina"],
      romHash: origPrepared.romHash, checkpointFormat: origPrepared.checkpoint!.writeFormat,
      content: {kind: "SHIINA_PROJECT"}, runtimeOptions: {textEncoding: "auto"},
    };
    const resumed = prepareRuntime(await prepareHostInput({
      directory: shiinaDir, config: configured, files: f.files, locators: f.locators,
      fingerprints: shiinaFingerprints, savedContext: savedOriginal,
    }));
    expect(resumed.targetOptions).toEqual({textEncoding: "auto"});
    expect(resumed.resources[0]!.files).toEqual(["RIO.INI", "DATA.WAR"]);
  });

  it("resolves nested projectRoot deterministically from base RIO.INI and strips it in prepared paths", async () => {
    const f = await singleOverlayFixture("GameDir/");
    const configured = configureRuntime(await configureHostInput({
      platformId: "shiina", coreIds: ["openshiina"], files: f.files, locators: f.locators,
    }));
    expect(configured.cores?.openshiina?.options).toEqual({
      textEncoding: "gbk",
      overlayRoot: ".retrom/patches/chs",
      overlayFontPath: ".retrom/patches/chs/font.ttf",
    });
    const prepared = prepareRuntime(await prepareHostInput({
      directory: shiinaDir, config: configured, files: f.files, locators: f.locators, fingerprints: shiinaFingerprints,
    }));
    expect(prepared.resources[0]!.paths).toEqual({
      "GameDir/RIO.INI": "RIO.INI",
      "GameDir/DATA.WAR": "DATA.WAR",
      "GameDir/.retrom/patches/chs/sjs.pk2": ".retrom/patches/chs/sjs.pk2",
      "GameDir/.retrom/patches/chs/font.ttf": ".retrom/patches/chs/font.ttf",
    });
  });

  it("ignores .retrom/ files during base ShiinaRio project validation", async () => {
    const onlyOverlayRio = await createShiinaFixture({
      "DATA.WAR": "base-war",
      ".retrom/patches/chs/RIO.INI": "[ShiinaRio]\n",
    });
    expect(() => configureRuntime({
      platformId: "shiina", coreIds: ["openshiina"], files: onlyOverlayRio.files,
    })).toThrow("RUNTIME_SHIINA_PROJECT_INVALID");

    const onlyOverlayWar = await createShiinaFixture({
      "RIO.INI": "[ShiinaRio]\n",
      ".retrom/patches/chs/BR_S.WAR": "patch-war",
    });
    expect(() => configureRuntime({
      platformId: "shiina", coreIds: ["openshiina"], files: onlyOverlayWar.files,
    })).toThrow("RUNTIME_SHIINA_PROJECT_INVALID");
  });

  it("fails closed with RUNTIME_LAUNCH_REQUIRED when multiple valid patches exist", async () => {
    const base = await createShiinaFixture({
      "RIO.INI": "[ShiinaRio]\n",
      "DATA.WAR": "base-war",
      ".retrom/patches/chs/sjs.pk2": "chs-data",
      ".retrom/patches/cht/sjs.pk2": "cht-data",
    });
    const withBoth = await createShiinaFixture({
      "RIO.INI": "[ShiinaRio]\n",
      "DATA.WAR": "base-war",
      ".retrom/patches/chs/sjs.pk2": "chs-data",
      ".retrom/patches/cht/sjs.pk2": "cht-data",
    }, {
      ".retrom/launches/chs.json": {
        kind: "SHIINA_RESOURCE_PATCH", version: 1, overlayRoot: ".retrom/patches/chs",
        textEncoding: "gbk", resources: fileFacts(base.files, ".retrom/patches/chs/"),
      },
      ".retrom/launches/cht.json": {
        kind: "SHIINA_RESOURCE_PATCH", version: 1, overlayRoot: ".retrom/patches/cht",
        textEncoding: "big5", resources: fileFacts(base.files, ".retrom/patches/cht/"),
      },
    });
    const input = await configureHostInput({
      platformId: "shiina", coreIds: ["openshiina"], files: withBoth.files, locators: withBoth.locators,
    });
    expect(() => configureRuntime(input)).toThrow("RUNTIME_LAUNCH_REQUIRED");

    const launches = await hostLaunchOptions({
      platformId: "shiina",
      config: {content: {kind: "SHIINA_PROJECT"}, cores: {openshiina: {options: {textEncoding: "auto"}}}},
      files: withBoth.files, locators: withBoth.locators,
    });
    expect(launches.items.map(item => item.id)).toEqual([
      "original", ".retrom/patches/chs", ".retrom/patches/cht",
    ]);
  });

  it("fails closed on tampered resources, unlisted overlay files, invalid encodings, bad fontPath, or .retrom/launches overlayRoot", async () => {
    const wrongEncoding = await singleOverlayFixture("", {textEncoding: "utf-8"});
    await expect(hostLaunchOptions({
      platformId: "shiina", config: {content: {kind: "SHIINA_PROJECT"}},
      files: wrongEncoding.files, locators: wrongEncoding.locators,
    })).rejects.toThrow("RUNTIME_PATCH_MANIFEST_INVALID");

    const badFont = await singleOverlayFixture("", {fontPath: "DATA.WAR"});
    await expect(hostLaunchOptions({
      platformId: "shiina", config: {content: {kind: "SHIINA_PROJECT"}},
      files: badFont.files, locators: badFont.locators,
    })).rejects.toThrow("RUNTIME_PATCH_MANIFEST_INVALID");

    const badSource = await singleOverlayFixture("", {
      sourceFiles: [{logicalKey: ".retrom/patches/chs/sjs.pk2", sizeBytes: 22, sha256: "0".repeat(64)}],
    });
    await expect(hostLaunchOptions({
      platformId: "shiina", config: {content: {kind: "SHIINA_PROJECT"}},
      files: badSource.files, locators: badSource.locators,
    })).rejects.toThrow("RUNTIME_PATCH_MANIFEST_INVALID");

    const unlisted = await singleOverlayFixture();
    const extraPath = join(unlisted.dir, ".retrom/patches/chs/extra.txt");
    const extraBytes = new TextEncoder().encode("sneaky");
    await writeFile(extraPath, extraBytes);
    unlisted.files.push({logicalKey: ".retrom/patches/chs/extra.txt", name: "extra.txt", sha256: hashBytes(extraBytes), sizeBytes: extraBytes.length});
    unlisted.locators[".retrom/patches/chs/extra.txt"] = {path: extraPath, offset: 0, sizeBytes: extraBytes.length};
    await expect(hostLaunchOptions({
      platformId: "shiina", config: {content: {kind: "SHIINA_PROJECT"}},
      files: unlisted.files, locators: unlisted.locators,
    })).rejects.toThrow("RUNTIME_PATCH_MANIFEST_INVALID");

    const valid = await singleOverlayFixture();
    await expect(prepareHostInput({
      directory: shiinaDir,
      config: {content: {kind: "SHIINA_PROJECT"}, cores: {openshiina: {options: {textEncoding: "auto", overlayRoot: ".retrom/launches"}}}},
      files: valid.files, locators: valid.locators, fingerprints: shiinaFingerprints,
    }).then(input => prepareRuntime(input))).rejects.toThrow("RUNTIME_OPTIONS_INVALID");
  });
});
