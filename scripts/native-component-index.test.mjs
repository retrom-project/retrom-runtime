import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtemp, mkdir, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import {test} from "node:test";
import {buildProviderBundle} from "./provider-bundle.mjs";
import {buildNativeComponentInventory} from "./native-component-index.mjs";

const digest = value => createHash("sha256").update(value).digest("hex");
const identity = {repository: "https://github.com/retrom-project/example", tag: "retrom-core-1.0.0-r1", commit: "a".repeat(40)};

async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), "native-index-"));
  const repositoryRoot = join(root, "repo"), stageRoot = join(root, "stage"), bundleRoot = join(root, "bundle");
  const sources = {upstreamReleases: [], localAssets: []}, files = new Map();
  async function publish(path, value, installed = true) {
    const bytes = Buffer.from(value), destination = join(stageRoot, path);
    await mkdir(dirname(destination), {recursive: true}); await writeFile(destination, bytes);
    if (installed) {files.set(path.startsWith("runtime/") ? path.replace(/^runtime\//u, "assets/") : path, destination);}
    return bytes;
  }
  async function bundle() {
    await mkdir(repositoryRoot, {recursive: true});
    await writeFile(join(repositoryRoot, "provider-sources.json"), JSON.stringify(sources));
    await buildProviderBundle({bundleRoot, clientModuleBytes: Buffer.from("export {}"),
      manifest: {schemaVersion: 1, providerId: "retrom-runtime", clientModulePath: "client.mjs",
        targets: [{assetPaths: [...files.keys()].filter(path => path.startsWith("assets/"))}]},
      provenance: {}, assetSources: new Map([...files].filter(([path]) => path.startsWith("assets/"))),
      licenseSources: new Map([...files].filter(([path]) => !path.startsWith("assets/")))});
  }
  try {await run({repositoryRoot, stageRoot, bundleRoot, sources, publish, bundle});}
  finally {await rm(root, {force: true, recursive: true});}
}

test("native inventory pins exact raw assets, permits own local overrides, and omits unused sources", async () => fixture(async f => {
  const bytes = await f.publish("runtime/example/core.wasm", "wasm");
  await f.publish("runtime/tyranoscript/bridge.js", "own bridge");
  await f.publish("component-profiles.json", JSON.stringify({schemaVersion: 1, providerId: "retrom-runtime", components: []}));
  f.sources.upstreamReleases.push({id: "example", ...identity, assets: [
    {filename: "core.wasm", output: "runtime/example/core.wasm", sha256: digest(bytes), sizeBytes: bytes.length},
    {filename: "unused.wasm", output: "runtime/example/unused.wasm", sha256: "b".repeat(64), sizeBytes: 1},
  ]}, {id: "tyranoscript", ...identity, assets: [{filename: "bridge.js", output: "runtime/tyranoscript/bridge.js", sha256: "b".repeat(64), sizeBytes: 1}]});
  f.sources.localAssets.push({source: "assets/runtime/tyranoscript/bridge.js", output: "runtime/tyranoscript/bridge.js"});
  await f.bundle();
  const inventory = await buildNativeComponentInventory(f);
  assert.equal(inventory.artifacts.length, 1);
  assert.deepEqual(inventory.artifacts[0].source, {kind: "github-release", ...identity, asset: "core.wasm"});
  assert.equal(inventory.artifacts[0].format, "raw");
  assert.deepEqual(inventory.files.map(file => [file.path, file.member, file.sha256]), [["assets/example/core.wasm", null, digest(bytes)]]);
  assert.ok(inventory.ownPaths.includes("assets/tyranoscript/bridge.js"));
  assert.ok(inventory.ownPaths.includes("component-profiles.json"));
}));

test("native inventory rejects a source digest mismatch even when the bundle is internally valid", async () => fixture(async f => {
  await f.publish("runtime/example/core.wasm", "wasm");
  f.sources.upstreamReleases.push({id: "example", ...identity,
    assets: [{filename: "core.wasm", output: "runtime/example/core.wasm", sha256: "b".repeat(64), sizeBytes: 4}]});
  await f.bundle();
  await assert.rejects(buildNativeComponentInventory(f), /NATIVE_COMPONENT_SOURCE_MISMATCH/u);
}));

test("native inventory rejects an unowned final file", async () => fixture(async f => {
  await f.publish("runtime/unlisted/engine.js", "unknown"); await f.bundle();
  await assert.rejects(buildNativeComponentInventory(f), /NATIVE_COMPONENT_FILE_UNMAPPED/u);
}));

test("native inventory records existing site tar members without a runtime transformation", async () => fixture(async f => {
  const archive = await f.publish("runtime/jsbeeb/jsbeeb-site.tar.gz", "archive", false);
  // The archive itself is not installed; only its selected site member is in the Provider.
  await rm(join(f.stageRoot, "runtime/jsbeeb/jsbeeb-site.tar.gz"));
  const site = await f.publish("runtime/jsbeeb/site/engine.js", "site");
  const siteFiles = join(f.repositoryRoot, "src/jsbeeb/site-assets.json");
  await mkdir(dirname(siteFiles), {recursive: true}); await writeFile(siteFiles, '["engine.js"]');
  f.sources.upstreamReleases.push({id: "jsbeeb", ...identity, assets: [{filename: "jsbeeb-site.tar.gz",
    output: "runtime/jsbeeb/jsbeeb-site.tar.gz", sha256: digest(archive), sizeBytes: archive.length}]});
  await f.bundle();
  const inventory = await buildNativeComponentInventory(f);
  assert.equal(inventory.artifacts[0].format, "tar.gz");
  assert.deepEqual(inventory.files.map(file => [file.path, file.member, file.sha256]), [["assets/jsbeeb/site/engine.js", "engine.js", digest(site)]]);
  assert.ok((await readFile(join(f.bundleRoot, "integrity.json"))).length);
}));

test("native inventory deduplicates a ZIP shared by multiple selected core members", async () => fixture(async f => {
  const a = await f.publish("runtime/mame/a.wasm", "a");
  const b = await f.publish("runtime/mame/b.wasm", "b");
  f.sources.upstreamReleases.push({id: "mame", ...identity,
    archive: {filename: "core.zip", sizeBytes: 10, sha256: "b".repeat(64)},
    assets: [
      {filename: "a.wasm", output: "runtime/mame/a.wasm", sizeBytes: a.length, sha256: digest(a)},
      {filename: "b.wasm", output: "runtime/mame/b.wasm", sizeBytes: b.length, sha256: digest(b)},
    ]});
  await f.bundle();
  const inventory = await buildNativeComponentInventory(f);
  assert.equal(inventory.artifacts.length, 1);
  assert.equal(inventory.artifacts[0].source.asset, "core.zip");
  assert.equal(inventory.artifacts[0].format, "zip");
  assert.equal(new Set(inventory.files.map(file => file.artifactId)).size, 1);
  assert.deepEqual(inventory.files.map(file => file.member), ["a.wasm", "b.wasm"]);
}));

test("native inventory selects original distribution browser and support members explicitly", async () => fixture(async f => {
  await f.publish("runtime/example/main.mjs", "browser");
  await f.publish("licenses/example/distribution/COPYING", "license");
  await f.publish("licenses/example/distribution/build.json", "build");
  const layout = join(f.repositoryRoot, "src/example/distribution.json");
  await mkdir(dirname(layout), {recursive: true});
  await writeFile(layout, JSON.stringify({browser: ["main.mjs"], support: ["COPYING"]}));
  f.sources.upstreamReleases.push({id: "example", ...identity,
    distribution: {filename: "example.tar.gz", layout: "src/example/distribution.json", manifest: "build.json"},
    assets: [{filename: "example.tar.gz", output: "runtime/example/example.tar.gz", sizeBytes: 20, sha256: "b".repeat(64)}]});
  await f.bundle();
  const inventory = await buildNativeComponentInventory(f);
  assert.equal(inventory.artifacts.length, 1);
  assert.equal(inventory.artifacts[0].format, "tar.gz");
  assert.equal(inventory.artifacts[0].source.asset, "example.tar.gz");
  assert.deepEqual(inventory.files.map(file => file.member), ["main.mjs", "COPYING", "build.json"]);
}));
