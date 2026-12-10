import {afterEach, expect, it} from "vitest";
import {mkdir, mkdtemp, rm, writeFile} from "node:fs/promises";
import {dirname, join} from "node:path";
import {tmpdir} from "node:os";
import {configureRuntime} from "../src/runtime/configure.js";
import {hashBytes} from "../src/runtime/identity.js";
import {prepareRuntime} from "../src/runtime/prepare.js";
import {configureHostInput, prepareHostInput} from "../scripts/runtime-host-input.mjs";
import {hostLaunchOptions} from "../scripts/runtime-kirikiri-patches.mjs";
import type {RuntimeConfiguration, RuntimeContentFile} from "../src/runtime/types.js";

const roots: string[] = [];
afterEach(async () => {while (roots.length) {await rm(roots.pop()!, {recursive: true, force: true});}});
const directory = {platformId: "catsystem2", defaultCoreId: "catsystem2_web", allowedCoreIds: ["catsystem2_web"]};
const fingerprints = {"retrom-runtime/catsystem2": "e".repeat(64)};

async function fixture(prefix = "", patches: Record<string, Record<string, unknown>> = {chs: {textEncoding: "gbk"}}, fontName = "font.otf",
  extraResources: Record<string, string> = {}) {
  const root = await mkdtemp(join(tmpdir(), "retrom-catsystem2-patches-"));
  roots.push(root);
  const files: RuntimeContentFile[] = [], locators: Record<string, {path: string; offset: number; sizeBytes: number}> = {};
  const add = async (logicalKey: string, text: string) => {
    const bytes = new TextEncoder().encode(text), path = join(root, logicalKey);
    await mkdir(dirname(path), {recursive: true}); await writeFile(path, bytes);
    files.push({logicalKey, name: logicalKey.split("/").at(-1)!, sizeBytes: bytes.length, sha256: hashBytes(bytes)});
    locators[logicalKey] = {path, offset: 0, sizeBytes: bytes.length};
  };
  await add(`${prefix}engine.exe`, "base PE data");
  await add(`${prefix}config.int`, "base KIF");
  for (const [id, fields] of Object.entries(patches)) {
    const overlayRoot = `${prefix}.retrom/patches/${id}`;
    await add(`${overlayRoot}/engine.exe`, "localized PE data");
    await add(`${overlayRoot}/scene.int`, "translated KIF");
    await add(`${overlayRoot}/${fontName}`, "overlay font");
    for (const [path, bytes] of Object.entries(extraResources)) {await add(`${overlayRoot}/${path}`, bytes);}
    const facts = files.filter(file => file.logicalKey.startsWith(`${overlayRoot}/`)).map(({logicalKey, sizeBytes, sha256}) => ({logicalKey, sizeBytes, sha256}));
    await add(`${prefix}.retrom/launches/${id}.json`, JSON.stringify({kind: "CATSYSTEM2_RESOURCE_PATCH", version: 1,
      overlayRoot, label: `Translation ${id}`, fontPath: `${overlayRoot}/${fontName}`, resources: facts, ...fields}));
  }
  return {files, locators, add};
}

async function configure(f: Awaited<ReturnType<typeof fixture>>) {
  return configureRuntime(await configureHostInput({platformId: "catsystem2", coreIds: ["catsystem2_web"], files: f.files, locators: f.locators}));
}

it("keeps ordinary CatSystem2 projects unchanged and does not discover reserved executables as base games", async () => {
  const f = await fixture("", {});
  const configured = await configure(f);
  expect(configured).toEqual({content: {kind: "CATSYSTEM2_PROJECT"}});
  expect(await hostLaunchOptions({platformId: "catsystem2", config: configured, files: f.files, locators: f.locators}))
    .toEqual({items: [], selectedId: ""});
  expect(() => configureRuntime({platformId: "catsystem2", coreIds: ["catsystem2_web"], files: [
    {logicalKey: ".retrom/patches/chs/engine.exe", name: "engine.exe", sizeBytes: 3, sha256: "a".repeat(64)},
  ]})).toThrow("RUNTIME_CATSYSTEM2_PROJECT_INVALID");
});

it("uses the shared original/patch selector, preserves a base engine option, and excludes all inactive metadata from content I/O", async () => {
  const f = await fixture("game/");
  const configured = await configure(f);
  expect(configured).toEqual({content: {kind: "CATSYSTEM2_PROJECT"}, cores: {catsystem2_web: {options: {
    textEncoding: "gbk", overlayRoot: ".retrom/patches/chs", overlayFontPath: ".retrom/patches/chs/font.otf",
  }}}});
  configured.cores!.catsystem2_web!.options!.enginePath = "engine.exe";
  const choices = await hostLaunchOptions({platformId: "catsystem2", config: configured, files: f.files, locators: f.locators});
  expect(choices.selectedId).toBe("game/.retrom/patches/chs");
  expect(choices.items.map(item => item.id)).toEqual(["original", "game/.retrom/patches/chs"]);
  expect(choices.items[0]!.configuration.cores?.catsystem2_web?.options).toEqual({textEncoding: "auto", enginePath: "engine.exe"});
  expect(choices.items[1]!.configuration).toEqual(configured);
  for (const [index, choice] of choices.items.entries()) {
    const prepared = prepareRuntime(await prepareHostInput({directory, config: choice.configuration, files: f.files, locators: f.locators, fingerprints}));
    expect(prepared.resources[0]!.files).toEqual(f.files.filter(file => file.logicalKey.startsWith("game/") &&
      (!file.logicalKey.includes("/.retrom/") || index === 1 && file.logicalKey.startsWith("game/.retrom/patches/chs/"))).map(file => file.logicalKey));
    expect(prepared.resources[0]!.paths?.["game/engine.exe"]).toBe("engine.exe");
    expect(prepared.resources[0]!.files.some(path => path.includes("/.retrom/launches/"))).toBe(false);
  }
  const active = prepareRuntime(await prepareHostInput({directory, config: configured, files: f.files, locators: f.locators, fingerprints}));
  const savedContext = {coreId: "catsystem2_web", providerId: "retrom-runtime", targetId: "catsystem2",
    coreFingerprint: fingerprints["retrom-runtime/catsystem2"], checkpointFormat: active.checkpoint!.writeFormat,
    romHash: active.romHash,
    content: {kind: "CATSYSTEM2_PROJECT"}, runtimeOptions: {enginePath: "engine.exe", textEncoding: "auto"}};
  const restored = prepareRuntime(await prepareHostInput({directory, config: configured, files: f.files, locators: f.locators, fingerprints, savedContext}));
  expect(restored.targetOptions).toEqual(savedContext.runtimeOptions);
  expect(restored.resources[0]!.files).toEqual(["game/engine.exe", "game/config.int"]);
});

it("requires explicit selection for multiple verified patches and rejects foreign encodings and orphan resources", async () => {
  const multiple = await fixture("", {chs: {textEncoding: "gbk"}, cht: {textEncoding: "big5"}});
  await expect(configure(multiple)).rejects.toThrow("RUNTIME_LAUNCH_REQUIRED");
  const badEncoding = await fixture("", {chs: {textEncoding: "latin1"}});
  await expect(configure(badEncoding)).rejects.toThrow("RUNTIME_PATCH_MANIFEST_INVALID");
  const orphan = await fixture(); await orphan.add(".retrom/patches/chs/unlisted.int", "not declared");
  await expect(configure(orphan)).rejects.toThrow("RUNTIME_PATCH_MANIFEST_INVALID");
  const missing = await fixture("", {}); await missing.add(".retrom/patches/orphan/scene.int", "without manifest");
  await expect(configure(missing)).rejects.toThrow("RUNTIME_PATCH_MANIFEST_INVALID");
  const unverified = await fixture();
  await expect(hostLaunchOptions({platformId: "catsystem2", config: {content: {kind: "CATSYSTEM2_PROJECT"},
    cores: {catsystem2_web: {options: {overlayRoot: ".retrom/patches/absent"}}}},
  files: unverified.files, locators: unverified.locators})).rejects.toThrow("RUNTIME_PATCH_MANIFEST_INVALID");
});

it.each(["font.ttf", "font.otf", "font.TTF", "font.OtF"])("accepts a listed CatSystem2 patch font named %s", async fontName => {
  const f = await fixture("", {chs: {}}, fontName);
  const config = await configure(f);
  const prepared = prepareRuntime(await prepareHostInput({directory, config, files: f.files, locators: f.locators, fingerprints}));
  expect(prepared.targetOptions.overlayFontPath).toBe(`.retrom/patches/chs/${fontName}`);
});

it.each(["font.bin", "font.woff2"])("rejects an unsupported listed CatSystem2 patch font named %s", async fontName => {
  const f = await fixture("", {chs: {}}, fontName);
  await expect(configure(f)).rejects.toThrow("RUNTIME_PATCH_MANIFEST_INVALID");
});

it("rejects a manual CatSystem2 font option that selects a listed non-font resource", async () => {
  const f = await fixture();
  const config = await configure(f);
  config.cores!.catsystem2_web!.options!.overlayFontPath = ".retrom/patches/chs/scene.int";
  await expect(prepareHostInput({directory, config, files: f.files, locators: f.locators, fingerprints})
    .then(prepareRuntime)).rejects.toThrow("RUNTIME_OPTIONS_INVALID");
});

it("binds a complete text codepage to its verified patch and removes it from the Original scheme", async () => {
  const textCodepagePath = ".retrom/patches/chs/metadata/text-codepage.bin";
  const f = await fixture("game/", {chs: {textEncoding: "big5", textCodepagePath: `game/${textCodepagePath}`}},
    "font.otf", {"metadata/text-codepage.bin": "\0".repeat(131072)});
  const config = await configure(f);
  expect(config.cores?.catsystem2_web?.options?.textCodepagePath).toBe(textCodepagePath);
  const choices = await hostLaunchOptions({platformId: "catsystem2", config, files: f.files, locators: f.locators});
  for (const [index, choice] of choices.items.entries()) {
    const prepared = prepareRuntime(await prepareHostInput({directory, config: choice.configuration, files: f.files, locators: f.locators, fingerprints}));
    expect(prepared.targetOptions.textCodepagePath).toBe(index === 1 ? textCodepagePath : undefined);
    expect(prepared.resources[0]!.files.includes(`game/${textCodepagePath}`)).toBe(index === 1);
  }
});

it("preserves an explicitly selected UTF8 scene source encoding through configure and preparation", async () => {
  const f = await fixture("", {chs: {textEncoding: "utf8"}});
  const config = await configure(f);
  expect(config.cores?.catsystem2_web?.options?.textEncoding).toBe("utf8");
  expect(prepareRuntime(await prepareHostInput({directory, config, files: f.files, locators: f.locators, fingerprints}))
    .targetOptions.textEncoding).toBe("utf8");
});

it.each(["engine.exe", ".retrom/patches/other/metadata/text-codepage.bin", ".retrom/patches/chs/missing.bin",
  ".retrom/patches/chs/scene.int"])("rejects a text codepage outside a complete listed patch resource: %s", async textCodepagePath => {
  const f = await fixture("", {chs: {textCodepagePath}});
  await expect(configure(f)).rejects.toThrow("RUNTIME_PATCH_MANIFEST_INVALID");
});

it.each([0, 131070, 131074])("rejects a listed text codepage whose size is %s bytes", async size => {
  const f = await fixture("", {chs: {textCodepagePath: ".retrom/patches/chs/metadata/text-codepage.bin"}},
    "font.otf", {"metadata/text-codepage.bin": "\0".repeat(size)});
  await expect(configure(f)).rejects.toThrow("RUNTIME_PATCH_MANIFEST_INVALID");
});

it("rejects manual text codepage options without a selected complete patch resource", async () => {
  const f = await fixture();
  for (const textCodepagePath of ["engine.exe", ".retrom/patches/chs/missing.bin", ".retrom/patches/chs/scene.int"]) {
    const config = await configure(f);
    config.cores!.catsystem2_web!.options!.textCodepagePath = textCodepagePath;
    await expect(prepareHostInput({directory, config, files: f.files, locators: f.locators, fingerprints})
      .then(prepareRuntime)).rejects.toThrow("RUNTIME_OPTIONS_INVALID");
  }
});

it.each(["../engine.exe", ".retrom/patches/chs/engine.exe", "absent.exe", "config.int"])(
  "rejects an enginePath outside the original project executable: %s", async enginePath => {
    const f = await fixture();
    const config: RuntimeConfiguration = {content: {kind: "CATSYSTEM2_PROJECT"}, cores: {catsystem2_web: {options: {enginePath}}}};
    await expect(prepareHostInput({directory, config, files: f.files, locators: f.locators, fingerprints})
      .then(prepareRuntime)).rejects.toThrow("RUNTIME_OPTIONS_INVALID");
  });
