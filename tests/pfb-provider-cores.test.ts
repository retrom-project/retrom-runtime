// @vitest-environment node
import {createHash} from "node:crypto";
import {mkdtemp, mkdir, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach, expect, it, vi} from "vitest";
import {readPFBProviderCoreFiles} from "../scripts/pfb-provider-cores.mjs";
import {buildPFBProviderDev} from "../scripts/pfb-provider-dev.mjs";
import {emulatorJsProviderDefinition} from "../src/providers/emulatorjs/catalog.js";
import {loadProviderSources} from "../scripts/provider-sources.mjs";
import {deterministicTarGz} from "../scripts/provider-bundle.mjs";
import layout from "../src/catsystem2/distribution.json" with {type: "json"};
import wolfLayout from "../src/wolf/distribution.json" with {type: "json"};

const roots: string[] = [];
afterEach(async () => {await Promise.all(roots.splice(0).map((root) => rm(root, {recursive: true, force: true})));});
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const corePath = "assets/4.2.3/data/cores/cap32-wasm.data";

it("adds a verified ESM tree only for explicitly declared assets during a full candidate rebuild", async () => {
  const {root, directory, descriptor} = await kirikiriFixture("catsystem2_web");
  const files: [string, Uint8Array][] = [...layout.browser, ...layout.support].map(path => [path, Buffer.from(path)]);
  const manifest = {format: descriptor.adapterAbi, files: files.map(([path, bytes]) => ({path, size: bytes.length, sha256: digest(path)}))};
  files.push(["build.json", Buffer.from(JSON.stringify(manifest))]);
  const bytes = deterministicTarGz(files.sort(([left], [right]) => Buffer.from(left).compare(Buffer.from(right))));
  const name = "catsystem2-web.tar.gz";
  await writeFile(join(directory, name), bytes);
  Object.assign(descriptor.files.find(file => file.filename === name)!,
    {sizeBytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex")});
  await writeFile(join(directory, "retrom-core-candidate.json"), JSON.stringify(descriptor));
  const allPaths = layout.browser.map(path => `assets/catsystem2_web/${path}`);
  const readFiles = (stage: string, allowed?: ReadonlySet<string>) => readPFBProviderCoreFiles(root, "retrom-runtime", join(root, stage), {}, allowed);
  await expect(readFiles("loose")).rejects.toThrow("PFB_PROVIDER_CORE_INPUT_INVALID");
  await expect(readFiles("undeclared", new Set(allPaths.slice(1)))).rejects.toThrow("PFB_PROVIDER_CORE_INPUT_INVALID");
  const staged = await readFiles("rebuild", new Set(allPaths));
  expect(staged.filter(file => file.path.startsWith("assets/")).map(file => file.path)).toEqual(allPaths);
  expect(staged.some(file => file.path === "licenses/catsystem2_web/distribution/vendor/freetype-2.7.1-source.tar.gz")).toBe(true);
});

it("loads a declared KiriKiri candidate and rejects incomplete or tampered overrides", async () => {
  const {root, directory, index, descriptor} = await kirikiriFixture();
  const files = await readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "staging"), index);
  expect(files.map(file => file.path).sort()).toEqual(Object.keys(index).sort());
  expect(files.find(file => file.path === "assets/kirikiri/index.wasm")?.contents.toString()).toBe("owned index.wasm fixture");
  const incomplete = {...index};
  delete incomplete["assets/kirikiri/vlfs.js"];
  await expect(readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "incomplete"), incomplete))
    .rejects.toThrow("PFB_PROVIDER_CORE_INPUT_INVALID");
  await writeFile(join(directory, "retrom-core-candidate.json"), JSON.stringify({...descriptor, adapterAbi: "wrong-abi"}));
  await expect(readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "abi"), index)).rejects.toThrow("CORE_CANDIDATE_INVALID");
  await writeFile(join(directory, "retrom-core-candidate.json"), JSON.stringify(descriptor));
  await writeFile(join(directory, "LICENSE"), "tampered license");
  await expect(readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "tampered"), index)).rejects.toThrow("CORE_CANDIDATE_INVALID");
});

it("publishes KiriKiri bytes, binary MIME types and the matching client asset index atomically", async () => {
  const {root, directory, index} = await kirikiriFixture();
  const bundle = "d".repeat(64), installedRoot = join(root, "installed");
  const installation = join(installedRoot, "retrom-runtime", bundle);
  await mkdir(installation, {recursive: true});
  await writeFile(join(installation, "provider.json"), JSON.stringify({providerId: "retrom-runtime",
    targets: [{id: "kirikiri", assetPaths: Object.keys(index).filter(path => path.startsWith("assets/"))}]}));
  await writeFile(join(installation, "integrity.json"), JSON.stringify({files: Object.entries(index).map(([path, value]) => ({path, ...value}))}));
  const activePath = join(root, "active.json"), entryPoint = join(root, "entry.ts");
  await writeFile(activePath, JSON.stringify({providers: [{providerId: "retrom-runtime", bundleSha256: bundle,
    installationPath: `retrom-runtime/${bundle}`, targets: [{id: "kirikiri", checkpoint: null}]}]}));
  await writeFile(entryPoint, "export const assets=__RETROM_PROVIDER_ASSET_INDEX__;\n");
  const input = {activePath, entryPoint, installedRoot, providerId: "retrom-runtime" as const, localAssets: [], outputRoot: root};
  await buildPFBProviderDev(input);
  const published = await readFile(join(root, "dev-provider.json"), "utf8");
  const payload = JSON.parse(published);
  const wasm = payload.files.find((file: {path: string}) => file.path === "assets/kirikiri/index.wasm");
  expect(wasm.mediaType).toBe("application/wasm");
  expect(payload.files.find((file: {path: string}) => file.path === "assets/kirikiri/assets.zip").mediaType).toBe("application/zip");
  const client = payload.files.find((file: {path: string}) => file.path === "client.mjs");
  const {assets} = await import(`data:text/javascript;base64,${(await readFile(join(root, "files", client.sha256))).toString("base64")}`);
  expect(assets[wasm.path]).toEqual({sha256: digest("owned index.wasm fixture"), sizeBytes: Buffer.byteLength("owned index.wasm fixture")});
  await writeFile(join(directory, "index.wasm"), "incomplete build");
  await expect(buildPFBProviderDev(input)).rejects.toThrow("CORE_CANDIDATE_INVALID");
  expect(await readFile(join(root, "dev-provider.json"), "utf8")).toBe(published);
});

it("validates the complete MAME candidate without publishing its offline DAT", async () => {
  const {root, directory, index} = await kirikiriFixture("mame");
  delete index["assets/mame/mame-arcade.xml"];
  const files = await readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "staging"), index);
  expect(files.map(file => file.path).sort()).toEqual(Object.keys(index).sort());
  await writeFile(join(directory, "mame-arcade.xml"), "tampered DAT");
  await expect(readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "tampered"), index))
    .rejects.toThrow("CORE_CANDIDATE_INVALID");
});

it("validates Butterscotch metadata tools without publishing them as runtime assets", async () => {
  const {root, directory, index} = await kirikiriFixture("butterscotch");
  delete index["assets/butterscotch/butterscotch-meta.mjs"];
  delete index["assets/butterscotch/butterscotch-meta.wasm"];
  const files = await readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "staging"), index);
  expect(files.map(file => file.path).sort()).toEqual(Object.keys(index).sort());
  await writeFile(join(directory, "butterscotch-meta.wasm"), "tampered metadata tool");
  await expect(readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "tampered"), index))
    .rejects.toThrow("CORE_CANDIDATE_INVALID");
  delete index["assets/butterscotch/butterscotch.wasm"];
  await expect(readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "missing"), index))
    .rejects.toThrow("PFB_PROVIDER_CORE_INPUT_INVALID");
});

it("stages ONS in its declared assets/ons namespace and verifies the mandatory license", async () => {
  const {root, directory, index, descriptor} = await kirikiriFixture("onsyuri");
  const files = await readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "staging"), index);
  expect(files.map(file => file.path).sort()).toEqual(Object.keys(index).sort());
  expect(files.find(file => file.path === "assets/ons/onsyuri.wasm")?.contents.toString()).toBe("owned onsyuri.wasm fixture");
  expect(files.find(file => file.path === "assets/ons/cjk-font.otf")?.contents.toString()).toBe("owned cjk-font.otf fixture");
  expect(files.find(file => file.path === "licenses/onsyuri/FONT-OFL.txt")?.contents.toString()).toBe("owned FONT-OFL.txt fixture");
  await writeFile(join(directory, "COPYING"), "tampered");
  await expect(readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "tampered"), index)).rejects.toThrow("CORE_CANDIDATE_INVALID");

  // Full base rebuild admits newly declared extra ONS assets while loose mode rejects them.
  await writeFile(join(directory, "COPYING"), "owned COPYING fixture");
  await writeFile(join(directory, "extra-font.otf"), "owned extra font");
  await writeFile(join(directory, "NOTICE-EXTRA.txt"), "owned extra license");
  const extended = {
    ...descriptor,
    files: [
      ...descriptor.files,
      {filename: "extra-font.otf", sizeBytes: 16, sha256: digest("owned extra font")},
      {filename: "NOTICE-EXTRA.txt", sizeBytes: 19, sha256: digest("owned extra license")},
    ],
  };
  await writeFile(join(directory, "retrom-core-candidate.json"), JSON.stringify(extended));
  await expect(readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "loose-extra"), index)).rejects.toThrow("CORE_CANDIDATE_INVALID");
  const rebuilt = await readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "rebuild-extra"), index, new Set(["assets/ons/extra-font.otf"]));
  expect(rebuilt.find(file => file.path === "assets/ons/extra-font.otf")?.contents.toString()).toBe("owned extra font");
  expect(rebuilt.find(file => file.path === "licenses/onsyuri/NOTICE-EXTRA.txt")?.contents.toString()).toBe("owned extra license");
  // After importing the rebuilt base, subsequent loose dev overrides see those paths in baseFileIndex and succeed.
  const installedIndex = {
    ...index,
    "assets/ons/extra-font.otf": {sha256: digest("owned extra font"), sizeBytes: 16},
    "licenses/onsyuri/NOTICE-EXTRA.txt": {sha256: digest("owned extra license"), sizeBytes: 19},
  };
  const postImport = await readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "post-import"), installedIndex);
  expect(postImport.find(file => file.path === "assets/ons/extra-font.otf")?.contents.toString()).toBe("owned extra font");
});

it("accepts the declared EasyRPG release pair and still validates every byte", async () => {
  const {root, directory, index} = await kirikiriFixture("easyrpg");
  const files = await readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "staging"), index);
  expect(files.map(file => file.path).sort()).toEqual(Object.keys(index).sort());
  await writeFile(join(directory, "easyrpg-player.wasm"), "tampered core");
  await expect(readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "tampered"), index))
    .rejects.toThrow("CORE_CANDIDATE_INVALID");
});

it("stages the declared LÖVE candidate assets and licenses during a base rebuild and rejects tampered or loose inputs", async () => {
  const {root, directory, index, descriptor} = await kirikiriFixture("love");
  const assetPaths = Object.keys(index).filter(path => path.startsWith("assets/"));
  await expect(readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "loose"), {}))
    .rejects.toThrow("PFB_PROVIDER_CORE_INPUT_INVALID");
  const files = await readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "rebuild"), {}, new Set(assetPaths));
  expect(files.map(file => file.path).sort()).toEqual(Object.keys(index).sort());
  expect(files.find(file => file.path === "assets/love/love-bridge.mjs")?.contents.toString())
    .toBe("owned love-bridge.mjs fixture");
  await writeFile(join(directory, "retrom-core-candidate.json"), JSON.stringify({...descriptor, adapterAbi: "wrong-abi"}));
  await expect(readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "abi"), {}, new Set(assetPaths)))
    .rejects.toThrow("CORE_CANDIDATE_INVALID");
  await writeFile(join(directory, "retrom-core-candidate.json"), JSON.stringify(descriptor));
  await writeFile(join(directory, "love.wasm"), "tampered wasm");
  await expect(readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "tampered"), {}, new Set(assetPaths)))
    .rejects.toThrow("CORE_CANDIDATE_INVALID");
});

it("stages the declared wolf_web original distribution candidate only with explicit target assets and verifies every file", async () => {
  const {root, directory, descriptor} = await kirikiriFixture("wolf_web");
  const files: [string, Uint8Array][] = [...wolfLayout.browser, ...wolfLayout.support].map(path => [path, Buffer.from(path)]);
  const manifest = {format: descriptor.adapterAbi, files: files.map(([path, bytes]) => ({path, size: bytes.length, sha256: digest(path)}))};
  files.push(["build.json", Buffer.from(JSON.stringify(manifest))]);
  const bytes = deterministicTarGz(files.sort(([left], [right]) => Buffer.from(left).compare(Buffer.from(right))));
  const name = "wolf-web.tar.gz";
  await writeFile(join(directory, name), bytes);
  Object.assign(descriptor.files.find(file => file.filename === name)!,
    {sizeBytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex")});
  await writeFile(join(directory, "retrom-core-candidate.json"), JSON.stringify(descriptor));
  const allPaths = wolfLayout.browser.map(path => `assets/wolf_web/${path}`);
  const readFiles = (stage: string, allowed?: ReadonlySet<string>) => readPFBProviderCoreFiles(root, "retrom-runtime", join(root, stage), {}, allowed);
  await expect(readFiles("loose")).rejects.toThrow("PFB_PROVIDER_CORE_INPUT_INVALID");
  await expect(readFiles("undeclared", new Set(allPaths.slice(1)))).rejects.toThrow("PFB_PROVIDER_CORE_INPUT_INVALID");
  const staged = await readFiles("rebuild", new Set(allPaths));
  expect(staged.filter(file => file.path.startsWith("assets/")).map(file => file.path)).toEqual(allPaths);
  expect(staged.some(file => file.path === "assets/wolf_web/soundfont.sf2")).toBe(true);
  expect(staged.some(file => file.path === "assets/wolf_web/wolf-ogv.wasm")).toBe(true);
  expect(staged.some(file => file.path === "licenses/wolf_web/distribution/SOUNDFONT-GPL-2.0.txt")).toBe(true);
  expect(staged.some(file => file.path === "licenses/wolf_web/distribution/wolf-source.tar.gz")).toBe(true);
  await writeFile(join(directory, "wolf-web-LICENSE.txt"), "tampered license");
  await expect(readFiles("tampered", new Set(allPaths))).rejects.toThrow("CORE_CANDIDATE_INVALID");
});

it("stages the declared OpenShiina PFB candidate only with explicit target assets and verifies every file", async () => {
  const {root, directory, index} = await kirikiriFixture("openshiina");
  const assetPaths = new Set(Object.keys(index).filter(path => path.startsWith("assets/")));
  await expect(readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "loose"), {}))
    .rejects.toThrow("PFB_PROVIDER_CORE_INPUT_INVALID");
  const files = await readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "rebuild"), {}, assetPaths);
  expect(files.map(file => file.path).sort()).toEqual(Object.keys(index).sort());
  expect(files.find(file => file.path === "assets/openshiina/openshiina.wasm")?.contents.toString())
    .toBe("owned openshiina.wasm fixture");
  await writeFile(join(directory, "openshiina.wasm"), "tampered wasm");
  await expect(readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "tampered"), {}, assetPaths))
    .rejects.toThrow("CORE_CANDIDATE_INVALID");
});

it("stages the declared OpenNeXAS PFB candidate only with explicit target assets and verifies every file", async () => {
  const {root, directory, index} = await kirikiriFixture("opennexas");
  const assetPaths = new Set(Object.keys(index).filter(path => path.startsWith("assets/")));
  await expect(readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "loose"), {}))
    .rejects.toThrow("PFB_PROVIDER_CORE_INPUT_INVALID");
  const files = await readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "rebuild"), {}, assetPaths);
  expect(files.map(file => file.path).sort()).toEqual(Object.keys(index).sort());
  expect(files.find(file => file.path === "assets/opennexas/opennexas.wasm")?.contents.toString())
    .toBe("owned opennexas.wasm fixture");
  await writeFile(join(directory, "opennexas.wasm"), "tampered wasm");
  await expect(readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "tampered"), {}, assetPaths))
    .rejects.toThrow("CORE_CANDIDATE_INVALID");
});

it("stages both love and love12 candidates together during a base rebuild and rejects tampered or loose love12 inputs", async () => {
  const love11 = await kirikiriFixture("love");
  const love12 = await kirikiriFixture("love12");
  const love12Assets = Object.keys(love12.index).filter(path => path.startsWith("assets/"));
  await expect(readPFBProviderCoreFiles(love12.root, "retrom-runtime", join(love12.root, "loose"), {}))
    .rejects.toThrow("PFB_PROVIDER_CORE_INPUT_INVALID");
  const combinedRoot = await mkdtemp(join(tmpdir(), "pfb-love-dual-"));
  roots.push(combinedRoot);
  await writeFile(join(combinedRoot, "core-inputs.json"), JSON.stringify({
    schemaVersion: 1,
    cores: [{id: "love", directory: love11.directory}, {id: "love12", directory: love12.directory}],
  }));
  const staged = await readPFBProviderCoreFiles(
    combinedRoot,
    "retrom-runtime",
    join(combinedRoot, "staging"),
    love11.index,
    new Set(love12Assets),
  );
  const expectedPaths = [...Object.keys(love11.index), ...Object.keys(love12.index)].sort();
  expect(staged.map(file => file.path).sort()).toEqual(expectedPaths);
  expect(staged.find(file => file.path === "assets/love/love-bridge.mjs")?.contents.toString())
    .toBe("owned love-bridge.mjs fixture");
  expect(staged.find(file => file.path === "assets/love12/love-bridge.mjs")?.contents.toString())
    .toBe("owned love-bridge.mjs fixture");
  expect(staged.find(file => file.path === "licenses/love12/love12-source.tar.gz")?.contents.toString())
    .toBe("owned love12-source.tar.gz fixture");
  await writeFile(join(love12.directory, "retrom-core-candidate.json"), JSON.stringify({...love12.descriptor, adapterAbi: "wrong-abi"}));
  await expect(readPFBProviderCoreFiles(love12.root, "retrom-runtime", join(love12.root, "abi"), {}, new Set(love12Assets)))
    .rejects.toThrow("CORE_CANDIDATE_INVALID");
  await writeFile(join(love12.directory, "retrom-core-candidate.json"), JSON.stringify(love12.descriptor));
  await writeFile(join(love12.directory, "love.wasm"), "tampered love12 wasm");
  await expect(readPFBProviderCoreFiles(love12.root, "retrom-runtime", join(love12.root, "tampered"), {}, new Set(love12Assets)))
    .rejects.toThrow("CORE_CANDIDATE_INVALID");
});

async function kirikiriFixture(coreId = "kirikiri2") {
  const root = await mkdtemp(join(tmpdir(), "pfb-kirikiri-input-"));
  roots.push(root);
  const directory = join(root, "candidate");
  await mkdir(directory);
  type Source = {
    id: string; repository: string; adapterAbi: string; assets: {filename: string; output: string}[];
  };
  const sources = await loadProviderSources(new URL("../", import.meta.url)) as {
    upstreamReleases: Source[]; developmentInputs: Source[];
  };
  const source = [...sources.upstreamReleases, ...sources.developmentInputs].find(source => source.id === coreId);
  if (!source) {throw new Error("KIRIKIRI_SOURCE_MISSING");}
  const files = [];
  const index: Record<string, {sha256: string; sizeBytes: number}> = {};
  for (const asset of source.assets) {
    const bytes = `owned ${asset.filename} fixture`;
    await writeFile(join(directory, asset.filename), bytes);
    files.push({filename: asset.filename, sizeBytes: Buffer.byteLength(bytes), sha256: digest(bytes)});
    index[asset.output.replace(/^runtime\//u, "assets/")] = {sha256: "c".repeat(64), sizeBytes: 10};
  }
  const descriptor = {schemaVersion: 1, kind: "RETROM_CORE_CANDIDATE_V1", coreId: source.id,
    repository: source.repository, branch: "fix/web-audio", commit: "a".repeat(40),
    sourceTreeSha256: "b".repeat(64), dirty: true, adapterAbi: source.adapterAbi, files};
  await writeFile(join(directory, "retrom-core-candidate.json"), JSON.stringify(descriptor));
  await writeFile(join(root, "core-inputs.json"), JSON.stringify({schemaVersion: 1, cores: [{id: source.id, directory}]}));
  return {root, directory, index, descriptor};
}

it.each(["cap32", "gam4980", "dosbox_pure"] as const)("binds %s candidate bytes without changing public targets", async (core) => {
  const {root, index, corePath} = await fixture(core);
  const targetId = core === "dosbox_pure" ? "dosbox-pure" : core;
  const bundle = "d".repeat(64), installedRoot = join(root, "installed");
  const installation = join(installedRoot, "emulatorjs", bundle);
  await mkdir(installation, {recursive: true});
  await writeFile(join(installation, "provider.json"), JSON.stringify({providerId: "emulatorjs",targets:[{id:targetId,assetPaths:[corePath]}]}));
  await writeFile(join(installation, "integrity.json"), JSON.stringify({files: [{path: corePath, ...index[corePath]}]}));
  const activePath = join(root, "active.json"), entryPoint = join(root, "entry.ts");
  await writeFile(activePath, JSON.stringify({providers: [{providerId: "emulatorjs", bundleSha256: bundle,
    installationPath: `emulatorjs/${bundle}`, targets: [{id: targetId, checkpoint: null}]}]}));
  const catalogPath = new URL("../src/providers/emulatorjs/catalog.ts", import.meta.url).pathname;
  await writeFile(entryPoint, `export {emulatorJsProviderDefinition as definition} from ${JSON.stringify(catalogPath)};`);
  await buildPFBProviderDev({activePath, entryPoint, installedRoot, providerId: "emulatorjs", localAssets: [], outputRoot: root});
  const payload = JSON.parse(await readFile(join(root, "dev-provider.json"), "utf8"));
  const client = payload.files.find((file: {path: string}) => file.path === "client.mjs");
  const {definition} = await import(`data:text/javascript;base64,${(await readFile(join(root, "files", client.sha256))).toString("base64")}`);
  expect(definition.targets).toHaveLength(emulatorJsProviderDefinition.targets.length);
  for (const original of emulatorJsProviderDefinition.targets) {
    const selected = definition.targets.find((target: {id: string}) => target.id === original.id);
    if (original.implementation.runtimeCore !== core) {expect(selected).toEqual(original); continue;}
    expect(selected.implementation).toMatchObject({coreSha256: digest("owned core fixture"), coreSizeBytes: 18});
    expect({...selected, implementation: original.implementation}).toEqual(original);
  }
  expect(payload.files.find((file: {path: string}) => file.path === corePath).mediaType).toBe("application/octet-stream");
});

it("verifies all fork candidate files and embeds only runtime bytes and provenance", async () => {
  const {root, directory, index} = await fixture();
  const files = await readPFBProviderCoreFiles(root, "emulatorjs", join(root, "staging"), index);
  expect(files.map((file) => file.path).sort()).toEqual([
    corePath, "assets/4.2.3/data/cores/reports/cap32.json",
  ]);
  expect(files.find((file) => file.path === corePath)?.contents.toString()).toBe("owned core fixture");
  await writeFile(join(directory, "COPYING"), "tampered license");
  await expect(readPFBProviderCoreFiles(root, "emulatorjs", join(root, "tampered-license"), index))
    .rejects.toThrow("EMULATORJS_DEVELOPMENT_FORK_INVALID");
  await writeFile(join(directory, "COPYING"), "owned license fixture");
  await writeFile(join(directory, "cap32-wasm.data"), "tampered core data");
  await expect(readPFBProviderCoreFiles(root, "emulatorjs", join(root, "tampered"), index))
    .rejects.toThrow("EMULATORJS_DEVELOPMENT_FORK_INVALID");
});

it("rejects an undeclared core, a missing base asset, a foreign provider and mismatched metadata", async () => {
  const {root, directory, index, descriptor} = await fixture();
  await expect(readPFBProviderCoreFiles(root, "retrom-runtime", join(root, "staging"), index))
    .rejects.toThrow("PFB_PROVIDER_CORE_INPUT_INVALID");
  await expect(readPFBProviderCoreFiles(root, "emulatorjs", join(root, "staging"), {}))
    .rejects.toThrow("PFB_PROVIDER_CORE_INPUT_INVALID");
  await writeFile(join(directory, "retrom-core-candidate.json"), JSON.stringify({...descriptor, repository: "https://invalid.test/core"}));
  await expect(readPFBProviderCoreFiles(root, "emulatorjs", join(root, "staging"), index))
    .rejects.toThrow("EMULATORJS_DEVELOPMENT_FORK_INVALID");
  await writeFile(join(root, "core-inputs.json"), JSON.stringify({schemaVersion: 1, cores: [{id: "undeclared", directory}]}));
  await expect(readPFBProviderCoreFiles(root, "emulatorjs", join(root, "staging"), index)).rejects.toThrow();
});

async function fixture(core: "cap32" | "gam4980" | "dosbox_pure" = "cap32") {
  const dos = core === "dosbox_pure";
  const filename = `${core}${dos ? "-thread" : ""}-wasm.data`;
  const corePath = `assets/${dos ? "4.2.3" : "4.2.3"}/data/cores/${filename}`;
  const license = dos ? "LICENSE.md" : core === "gam4980" ? "LICENSE" : "COPYING";
  const repository = dos ? "dosbox-pure" : core === "gam4980" ? "gam4980" : "libretro-cap32";
  const root = await mkdtemp(join(tmpdir(), "pfb-core-input-"));
  roots.push(root);
  const directory = join(root, "candidate");
  await mkdir(directory);
  expect(await readPFBProviderCoreFiles(root, "emulatorjs", join(root, "empty"), {})).toEqual([]);
  const contents = {[license]: "owned license fixture", [filename]: "owned core fixture", "source.tar.gz": "owned source fixture"};
  const files = Object.entries(contents).map(([filename, value]) => ({filename, sizeBytes: Buffer.byteLength(value), sha256: digest(value)}));
  await Promise.all(Object.entries(contents).map(([name, value]) => writeFile(join(directory, name), value)));
  const descriptor = {schemaVersion: 1, kind: "RETROM_CORE_CANDIDATE_V1", coreId: core,
    repository: `https://github.com/retrom-project/${repository}`, branch: "fix/plus-snapshot", commit: "a".repeat(40),
    sourceTreeSha256: "b".repeat(64), dirty: true, adapterAbi: dos ? "emulatorjs-content-io-v1" : "emulatorjs-state-v1", files};
  await writeFile(join(directory, "retrom-core-candidate.json"), JSON.stringify(descriptor));
  await writeFile(join(root, "core-inputs.json"), JSON.stringify({schemaVersion: 1, cores: [{id: core, directory}]}));
  return {root, directory, descriptor, corePath, index: {[corePath]: {sha256: "c".repeat(64), sizeBytes: 10}}};
}

vi.mock("../scripts/runtime-fingerprints.mjs", () => ({fingerprintProvider: async (definition: {targets: {id: string}[]}) =>
  Object.fromEntries(definition.targets.map(target => [target.id, {fingerprint: "a".repeat(64), inputs: []}]))}));
