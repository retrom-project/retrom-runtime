import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtemp, mkdir, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import {test} from "node:test";
import {buildProviderBundle} from "./provider-bundle.mjs";
import {buildEmulatorJsComponentInventory} from "./emulatorjs-component-index.mjs";

const digest = value => createHash("sha256").update(value).digest("hex");
const identity = {repository: "https://github.com/retrom-project/EmulatorJS", tag: "retrom-core-4.2.3-r1", commit: "a".repeat(40)};
const archive = name => ({name, sha256: "b".repeat(64), sizeBytes: 100,
  url: `${identity.repository}/releases/download/${identity.tag}/${name}`});

async function fixture(run) {
  const repositoryRoot = await mkdtemp(join(tmpdir(), "emulatorjs-index-"));
  const inputRoot = join(repositoryRoot, "input"), bundleRoot = join(repositoryRoot, "bundle");
  const catalog = {schemaVersion: 1, releases: [], components: [], forks: [], overrides: []};
  const files = new Map();
  async function publish(member, value, finalPath = `assets/4.2.3/${member}`) {
    const bytes = Buffer.from(value), path = join(inputRoot, "4.2.3", member);
    await mkdir(dirname(path), {recursive: true}); await writeFile(path, bytes);
    if (finalPath !== null) {files.set(finalPath, path);}
    return {path: member, sha256: digest(bytes), sizeBytes: bytes.length};
  }
  async function bundle() {
    await buildProviderBundle({bundleRoot, clientModuleBytes: Buffer.from("export {}"),
      manifest: {schemaVersion: 1, providerId: "emulatorjs", clientModulePath: "client.mjs",
        targets: [{assetPaths: [...files.keys()].filter(path => path.startsWith("assets/"))}]}, provenance: {},
      assetSources: new Map([...files].filter(([path]) => path.startsWith("assets/"))),
      licenseSources: new Map([...files].filter(([path]) => !path.startsWith("assets/")))});
  }
  try {await run({repositoryRoot, inputRoot, bundleRoot, catalog, publish, bundle, files});}
  finally {await rm(repositoryRoot, {force: true, recursive: true});}
}

test("EmulatorJS inventory maps selected frontend/core members and complete licenses without adding unused members", async () => fixture(async f => {
  const loader = await f.publish("data/loader.js", "loader");
  const frontLicense = await f.publish("LICENSE", "frontend license", "licenses/emulatorjs/4.2.3/LICENSE");
  const core = await f.publish("data/cores/freeintv-wasm.data", "core");
  const coreLicense = await f.publish("licenses/cores/freeintv/license.txt", "core license", "licenses/emulatorjs/4.2.3/licenses/cores/freeintv/license.txt");
  const report = await f.publish("data/cores/reports/freeintv.json", "report", null);
  await f.publish("component-profiles.json", JSON.stringify({schemaVersion: 1, providerId: "emulatorjs", components: []}), "component-profiles.json");
  f.catalog.releases.push({...identity, id: "4.2.3", archive: archive("emulatorjs.7z"), licenseRoots: ["LICENSE"], members: [loader, frontLicense]});
  f.catalog.components.push({...identity, id: "emulatorjs-core-freeintv", releaseId: "4.2.3",
    archive: archive("emulatorjs-core-freeintv.7z"), licenseRoots: ["licenses/cores/freeintv"], members: [core, coreLicense, report]});
  await f.bundle();
  const inventory = await buildEmulatorJsComponentInventory(f);
  assert.equal(inventory.artifacts.length, 2);
  assert.ok(inventory.artifacts.every(artifact => artifact.format === "7z"));
  assert.equal(inventory.files.length, 4);
  assert.ok(inventory.files.every(file => file.member && file.artifactId));
  assert.ok(!inventory.files.some(file => file.path.includes("reports")));
  assert.equal(inventory.files.find(file => file.path.endsWith("data/loader.js")).sha256, loader.sha256);
  assert.ok(inventory.ownPaths.includes("client.mjs"));
  assert.ok(inventory.ownPaths.includes("component-profiles.json"));
}));

test("EmulatorJS inventory rejects changed archive member bytes in an internally valid bundle", async () => fixture(async f => {
  const loader = await f.publish("data/loader.js", "loader");
  f.catalog.releases.push({...identity, id: "4.2.3", archive: archive("emulatorjs.7z"), licenseRoots: [],
    members: [{...loader, sha256: "b".repeat(64)}]});
  await f.bundle();
  await assert.rejects(buildEmulatorJsComponentInventory(f), /EMULATORJS_COMPONENT_SOURCE_MISMATCH/u);
}));

test("EmulatorJS inventory requires every license member of an installed component", async () => fixture(async f => {
  const core = await f.publish("data/cores/freeintv-wasm.data", "core");
  const license = await f.publish("licenses/cores/freeintv/license.txt", "license", null);
  f.catalog.components.push({...identity, id: "emulatorjs-core-freeintv", releaseId: "4.2.3",
    archive: archive("emulatorjs-core-freeintv.7z"), licenseRoots: ["licenses/cores/freeintv"], members: [core, license]});
  await f.bundle();
  await assert.rejects(buildEmulatorJsComponentInventory(f), /EMULATORJS_COMPONENT_LICENSE_MISSING/u);
}));

test("EmulatorJS inventory rejects final assets outside the locked sources", async () => fixture(async f => {
  await f.publish("data/unlisted.js", "unlisted"); await f.bundle();
  await assert.rejects(buildEmulatorJsComponentInventory(f), /EMULATORJS_COMPONENT_FILE_UNMAPPED/u);
}));

async function addFork(f) {
  const fork = {repository: "https://github.com/retrom-project/81-libretro", tag: "retrom-core-g86decf3ee61e-r1",
    commit: "c".repeat(40), adapterAbi: "emulatorjs-state-v1", runtimeCore: "81", assets: []};
  const core = await f.publish("data/cores/81-wasm.data", "fork core");
  const license = await f.publish("licenses/forks/81/LICENSE", "fork license", "licenses/emulatorjs/4.2.3/licenses/forks/81/LICENSE");
  const source = await f.publish("licenses/forks/81/source.tar.gz", "fork source", "licenses/emulatorjs/4.2.3/licenses/forks/81/source.tar.gz");
  const selected = [["81-wasm.data", core], ["LICENSE", license], ["source.tar.gz", source]];
  const metadata = {schemaVersion: 1, repository: fork.repository, tag: fork.tag, commit: fork.commit, adapterAbi: fork.adapterAbi,
    assets: selected.map(([filename, file]) => ({filename, observedSha256: file.sha256, sizeBytes: file.sizeBytes}))};
  const report = await f.publish("data/cores/reports/81.json", JSON.stringify(metadata), null);
  for (const [filename, file] of [...selected, ["rpg-runtime-release.json", report]]) {
    fork.assets.push({filename, sha256: file.sha256, sizeBytes: file.sizeBytes,
      url: `${fork.repository}/releases/download/${fork.tag}/${filename}`});
  }
  f.catalog.forks.push(fork);
  return fork;
}

test("EmulatorJS inventory pins raw fork core/license/source files and checks unused release metadata", async () => fixture(async f => {
  const fork = await addFork(f); await f.bundle();
  const inventory = await buildEmulatorJsComponentInventory(f);
  assert.equal(inventory.artifacts.length, 3);
  assert.ok(inventory.artifacts.every(artifact => artifact.format === "raw"));
  assert.ok(inventory.artifacts.every(artifact => artifact.source.repository === fork.repository));
  assert.ok(inventory.files.every(file => file.member === null));
  await writeFile(join(f.inputRoot, "4.2.3/data/cores/reports/81.json"), "corrupted metadata");
  await assert.rejects(buildEmulatorJsComponentInventory(f), /EMULATORJS_COMPONENT_SOURCE_MISMATCH/u);
}));

test("EmulatorJS inventory requires the full fork license/source closure", async () => fixture(async f => {
  await addFork(f);
  f.files.delete("licenses/emulatorjs/4.2.3/licenses/forks/81/source.tar.gz");
  await f.bundle();
  await assert.rejects(buildEmulatorJsComponentInventory(f), /EMULATORJS_COMPONENT_LICENSE_MISSING/u);
}));

test("EmulatorJS inventory assigns an explicitly replaced core to its maintained fork", async () => fixture(async f => {
  const fork = await addFork(f);
  f.catalog.components.push({...identity, id: "emulatorjs-core-81", releaseId: "4.2.3",
    archive: archive("emulatorjs-core-81.7z"), licenseRoots: [],
    members: [{path: "data/cores/81-wasm.data", sizeBytes: 1, sha256: "b".repeat(64)}]});
  await f.bundle();
  const inventory = await buildEmulatorJsComponentInventory(f);
  const file = inventory.files.find(file => file.path.endsWith("81-wasm.data"));
  assert.equal(file.member, null);
  assert.equal(inventory.artifacts.find(artifact => artifact.id === file.artifactId).source.repository, fork.repository);
}));
