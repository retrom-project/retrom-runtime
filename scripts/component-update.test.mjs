import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createServer} from "node:http";
import {mkdtemp, mkdir, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import test from "node:test";

import {buildProviderBundle, verifyProviderBundle} from "./provider-bundle.mjs";
import {canonicalJson, jsonBytes, sha256} from "./component-index.mjs";
import {buildComponentReferences, loadComponentReferenceBuild} from "./component-references.mjs";
import {sourceTreeSha256} from "./provider-release.mjs";
import {buildDistribution} from "./build-distribution.mjs";
import {assertComponentUpdateEnvironment, captureComponentIndex, readComponentBootstrapMetadata, updateComponentDependencies} from "./component-update.mjs";

const nativeRepository = "https://github.com/retrom-project/test-native";
const ejsIdentity = {repository: "https://github.com/retrom-project/EmulatorJS", tag: "retrom-core-4.2.3-r1", commit: "e".repeat(40)};
const location = s => `${s.repository}/releases/download/${s.tag}/${s.asset}`;
const pin = (filename, value) => ({filename, sizeBytes: Buffer.byteLength(value), sha256: sha256(value)});

async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), "component-pin-update-"));
  const remote = new Map(), requests = [];
  const server = createServer((request, response) => {
    requests.push(request.url);
    const bytes = remote.get(request.url);
    if (!bytes) {response.writeHead(404).end(); return;}
    response.writeHead(200, {"Content-Length": bytes.length}).end(bytes);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    execFileSync("git", ["init", "-q", root]);
    await writeFile(join(root, ".gitignore"), ".cache/\nrelease/\ndist/\n");
    await writeFile(join(root, "package.json"), '{"type":"module"}\n');
    const core = Buffer.from("unchanged EmulatorJS core"), license = Buffer.from("license");
    const members = [{path: "data/core.data", sizeBytes: core.length, sha256: sha256(core)},
      {path: "LICENSE", sizeBytes: license.length, sha256: sha256(license)}];
    const archive = {...pin("emulatorjs.7z", "existing archive"), name: "emulatorjs.7z"};
    archive.url = location({...ejsIdentity, asset: archive.name});
    const catalog = {schemaVersion: 1, forks: [], components: [], overrides: [], developmentCores: [], developmentForks: [],
      releases: [{...ejsIdentity, id: "4.2.3", archive, members, licenseRoots: ["LICENSE"]}]};
    const modules = {
      "providers/emulatorjs/source-catalog.js": `export const emulatorJsSourceCatalog=${JSON.stringify(catalog)};`,
      "providers/emulatorjs/catalog.js": 'export const emulatorJsProviderDefinition={providerId:"emulatorjs",targets:[]};',
      "providers/retrom-runtime/catalog.js": 'export const retromRuntimeProviderDefinition={providerId:"retrom-runtime",targets:[]};',
      "provider/manifest.js": 'export const projectProviderManifest=value=>value;',
      "provider/contract.js": 'export const validateProviderManifest=()=>{};',
    };
    for (const [path, bytes] of Object.entries(modules)) {
      await mkdir(dirname(join(root, "dist", path)), {recursive: true}); await writeFile(join(root, "dist", path), bytes);
    }
    const ejsMetadata = jsonBytes({schemaVersion: 1, id: "emulatorjs-frontend", archive: {...archive, format: "7z"}, files: members, provenance: {}});
    const sources = {upstreamReleases: [], localAssets: []};
    async function revision(n) {
      const bytes = Buffer.from(`native core revision ${n}`), tag = `retrom-core-test-r${n}`, commit = String(n).repeat(40);
      const asset = {...pin("core.wasm", bytes), output: "runtime/example/core.wasm"};
      const release = {id: "example", repository: nativeRepository, tag, commit, adapterAbi: "test-v1", assets: [asset]};
      release.metadataUrl = location({...release, asset: "release.json"});
      const metadata = jsonBytes({schemaVersion: 1, repository: nativeRepository, tag, commit, files: [pin("core.wasm", bytes)]});
      remote.set(`/${tag}/release.json`, metadata); remote.set(`/${tag}/core.wasm`, bytes);
      sources.upstreamReleases = [release];
      await writeFile(join(root, "provider-sources.json"), jsonBytes(sources));
      await writeFile(join(root, "emulatorjs-catalog.json"), jsonBytes(catalog));
      return {release, bytes, metadata};
    }
    const inputs = async () => ({sources, catalog, digests: {providerSourcesSha256: sha256(canonicalJson(sources)),
      emulatorJsSourceCatalogSha256: sha256(canonicalJson(catalog))}});
    const download = async source => {
      const response = await fetch(`${base}/${source.tag}/${source.asset}`);
      assert.equal(response.status, 200);
      return Buffer.from(await response.arrayBuffer());
    };
    async function bundles({outputRoot, stageRoot, inputRoot, profiles, sourceTree}) {
      const providers = [], roots = {};
      for (const providerId of ["emulatorjs", "retrom-runtime"]) {
        const native = providerId === "retrom-runtime";
        const path = native ? "assets/example/core.wasm" : "assets/4.2.3/data/core.data";
        const licenseSources = new Map();
        if (!native) {licenseSources.set("licenses/emulatorjs/4.2.3/LICENSE", join(inputRoot, "4.2.3/LICENSE"));}
        if (profiles) {
          const file = join(outputRoot, `${providerId}-profiles.json`);
          await mkdir(dirname(file), {recursive: true}); await writeFile(file, jsonBytes(profiles[providerId]));
          licenseSources.set("component-profiles.json", file);
        }
        const bundleDirectory = `${providerId}/bundle`, bundleRoot = join(outputRoot, bundleDirectory);
        await buildProviderBundle({bundleRoot, clientModuleBytes: Buffer.from("export {};"),
          manifest: {schemaVersion: 1, providerId, providerVersion: "0.0.0-dev", clientModulePath: "client.mjs", targets: [{assetPaths: [path]}]},
          assetSources: new Map([[path, native ? join(stageRoot, "runtime/example/core.wasm") : join(inputRoot, "4.2.3/data/core.data")]]),
          licenseSources, provenance: {runtimeSourceTreeSha256: sourceTree}});
        roots[providerId] = bundleRoot; providers.push({providerId, bundleDirectory});
      }
      return {roots, metadata: {providers, sourceTreeSha256: sourceTree}, outputRoot};
    }
    async function materialize({temporaryRoot, metadataBySource}) {
      const stageRoot = join(temporaryRoot, "stage"), inputRoot = join(temporaryRoot, "emulator-input");
      const release = sources.upstreamReleases[0];
      const metadata = JSON.parse(metadataBySource.get(release.metadataUrl));
      assert.equal(metadata.commit, release.commit);
      await mkdir(join(stageRoot, "runtime/example"), {recursive: true});
      await writeFile(join(stageRoot, "runtime/example/core.wasm"), await download({...release, asset: "core.wasm"}));
      await mkdir(join(inputRoot, "4.2.3/data"), {recursive: true});
      await writeFile(join(inputRoot, "4.2.3/data/core.data"), core); await writeFile(join(inputRoot, "4.2.3/LICENSE"), license);
      const built = await bundles({outputRoot: join(temporaryRoot, "bootstrap"), stageRoot, inputRoot, sourceTree: sourceTreeSha256(root)});
      return {...built, stageRoot, inputRoot};
    }
    await revision(1);
    const initialRoot = join(root, ".cache/initial");
    const metadataBySource = new Map([[sources.upstreamReleases[0].metadataUrl, remote.get("/retrom-core-test-r1/release.json")],
      [location({...ejsIdentity, asset: "retrom-frontend-release.json"}), ejsMetadata]]);
    const materialized = await materialize({temporaryRoot: initialRoot, metadataBySource});
    const index = await captureComponentIndex({repositoryRoot: root, inputs: await inputs(), ...materialized});
    const referenceBuild = buildComponentReferences({index, sources, catalog, metadataBySource});
    await mkdir(join(root, "components/metadata"), {recursive: true});
    await writeFile(join(root, "components/lock.json"), jsonBytes(index));
    await writeFile(join(root, "components/refs.json"), jsonBytes({schemaVersion: 1, components: referenceBuild.references}));
    for (const r of referenceBuild.references) {
      await writeFile(join(root, "components/metadata", `${r.descriptor.sha256}.json`), metadataBySource.get(location(r.descriptor.source)));
    }
    await mkdir(join(root, "release/stage"), {recursive: true});
    await writeFile(join(root, "release/stage/old-stage"), "valid old stage");
    await bundles({outputRoot: join(root, "release/providers"), stageRoot: materialized.stageRoot,
      inputRoot: materialized.inputRoot, profiles: referenceBuild.profilesByProvider, sourceTree: sourceTreeSha256(root)});
    await mkdir(join(root, "release/distribution"), {recursive: true});
    await writeFile(join(root, "release/distribution/old-distribution"), "valid old distribution");
    requests.length = 0;
    const operations = {inputs, download, materialize,
      rebuild: async ({stageRoot, inputRoot, outputRoot, sourceTree}) => {
        const {profilesByProvider} = await loadComponentReferenceBuild({repositoryRoot: root, sources, catalog,
          index: JSON.parse(await readFile(join(root, "components/lock.json")))});
        return bundles({outputRoot, stageRoot, inputRoot, profiles: profilesByProvider, sourceTree});
      },
      buildDistribution: async ({outputRoot}) => {
        await mkdir(outputRoot, {recursive: true});
        const manifest = {sourceTreeSha256: sourceTreeSha256(root)};
        await writeFile(join(outputRoot, "runtime-inputs.json"), jsonBytes(manifest));
        return manifest;
      },
      checkDistribution: async ({materializedRoots}) => {
        for (const path of Object.values(materializedRoots)) {await verifyProviderBundle(path);}
      }};
    await run({root, sources, catalog, index, revision, inputs, operations, requests, bundles});
  } finally {await new Promise(resolve => server.close(resolve)); await rm(root, {recursive: true, force: true});}
}

test("a changed core pin fails ordinary offline build but explicit update refreshes facts and final source identity", async () => fixture(async f => {
  const updated = await f.revision(2);
  await assert.rejects(buildDistribution({root: f.root}), /COMPONENT_INDEX_STALE/u);
  await assert.rejects(loadComponentReferenceBuild({repositoryRoot: f.root, index: f.index, sources: f.sources, catalog: f.catalog}), /COMPONENT_INDEX_STALE/u);
  const result = await updateComponentDependencies({repositoryRoot: f.root, operations: f.operations});
  const index = JSON.parse(await readFile(join(f.root, "components/lock.json")));
  assert.equal(index.artifacts.find(a => a.source.repository === nativeRepository).sha256, sha256(updated.bytes));
  await loadComponentReferenceBuild({repositoryRoot: f.root, index, sources: f.sources, catalog: f.catalog});
  assert.deepEqual(f.requests, ["/retrom-core-test-r2/release.json", "/retrom-core-test-r2/core.wasm"]);
  assert.equal(result.sourceTreeSha256, sourceTreeSha256(f.root));
  const manifest = JSON.parse(await readFile(join(f.root, "release/distribution/runtime-inputs.json")));
  assert.equal(manifest.sourceTreeSha256, result.sourceTreeSha256);
  for (const providerId of ["emulatorjs", "retrom-runtime"]) {
    const provenance = JSON.parse(await readFile(join(f.root, "release/providers", providerId, "bundle/provenance.json")));
    assert.equal(provenance.runtimeSourceTreeSha256, result.sourceTreeSha256);
    assert.ok((await readFile(join(f.root, "release/providers", providerId, "bundle/component-profiles.json"))).length);
  }
}));

test("a valid bootstrap Bundle without profiles cannot be published as the final Provider", async () => fixture(async f => {
  const before = await readFile(join(f.root, "components/lock.json"));
  await f.revision(2);
  const operations = {...f.operations, rebuild: args => f.bundles(args)};
  await assert.rejects(updateComponentDependencies({repositoryRoot: f.root, operations}), /ENOENT|COMPONENT_UPDATE_PROFILE_MISMATCH/u);
  assert.deepEqual(await readFile(join(f.root, "components/lock.json")), before);
  assert.equal(await readFile(join(f.root, "release/stage/old-stage"), "utf8"), "valid old stage");
}));

test("bootstrap IPC authenticates the captured JSON and cannot run in a tag/candidate/release build", async () => {
  for (const environment of [{GITHUB_REF_TYPE: "tag"}, {RETROM_PROVIDER_BUILD_MODE: "release"},
    {RETROM_PFB_CANDIDATE_BUILD: "1"}, {RETROM_RUNTIME_DEV_RELEASE_OVERRIDES: "{}"},
    {RETROM_EMULATORJS_PROVIDER_INPUT_ROOT: "/some/candidate"}]) {
    assert.throws(() => assertComponentUpdateEnvironment(environment), /COMPONENT_UPDATE_MODE_FORBIDDEN/u);
  }
  const root = await mkdtemp(join(tmpdir(), "component-bootstrap-"));
  try {
    const transaction = join(root, ".cache/component-update-test"), metadata = Buffer.from('{"schemaVersion":1}\n');
    const digest = sha256(metadata), url = "https://github.com/retrom-project/example/releases/download/v1/release.json";
    await mkdir(join(transaction, "metadata"), {recursive: true});
    await writeFile(join(transaction, "metadata", `${digest}.json`), metadata);
    await writeFile(join(transaction, "metadata.json"), jsonBytes([{url, sizeBytes: metadata.length, sha256: digest}]));
    assert.deepEqual((await readComponentBootstrapMetadata(join(transaction, "bootstrap"), root)).get(url), metadata);
    await writeFile(join(transaction, "metadata", `${digest}.json`), Buffer.alloc(metadata.length, 32));
    await assert.rejects(readComponentBootstrapMetadata(join(transaction, "bootstrap"), root), /COMPONENT_UPDATE_BOOTSTRAP_INVALID/u);
    await assert.rejects(readComponentBootstrapMetadata(join(root, "release"), root), /COMPONENT_UPDATE_BOOTSTRAP_INVALID/u);
  } finally {await rm(root, {recursive: true, force: true});}
});

test("final validation failure restores the old component facts and all valid outputs", async () => fixture(async f => {
  const before = await Promise.all(["components/lock.json", "components/refs.json", "release/providers/retrom-runtime/bundle/integrity.json"]
    .map(path => readFile(join(f.root, path))));
  await f.revision(2);
  const operations = {...f.operations, checkDistribution: async () => {throw new Error("fixture final gate failed");}};
  await assert.rejects(updateComponentDependencies({repositoryRoot: f.root, operations}), /fixture final gate failed/u);
  const after = await Promise.all(["components/lock.json", "components/refs.json", "release/providers/retrom-runtime/bundle/integrity.json"]
    .map(path => readFile(join(f.root, path))));
  assert.deepEqual(after, before);
  assert.equal(await readFile(join(f.root, "release/stage/old-stage"), "utf8"), "valid old stage");
  assert.equal(await readFile(join(f.root, "release/distribution/old-distribution"), "utf8"), "valid old distribution");
  await assert.rejects(loadComponentReferenceBuild({repositoryRoot: f.root, index: f.index, sources: f.sources, catalog: f.catalog}), /COMPONENT_INDEX_STALE/u);
}));

test("a late output publication failure rolls back facts and already swapped Provider/stage outputs", async () => fixture(async f => {
  const before = await Promise.all(["components/lock.json", "components/refs.json", "release/providers/retrom-runtime/bundle/integrity.json"]
    .map(path => readFile(join(f.root, path))));
  await f.revision(2);
  const operations = {...f.operations, checkDistribution: async input => {
    await f.operations.checkDistribution(input);
    await rm(input.outputRoot, {recursive: true});
  }};
  await assert.rejects(updateComponentDependencies({repositoryRoot: f.root, operations}), /ENOENT/u);
  const after = await Promise.all(["components/lock.json", "components/refs.json", "release/providers/retrom-runtime/bundle/integrity.json"]
    .map(path => readFile(join(f.root, path))));
  assert.deepEqual(after, before);
  assert.equal(await readFile(join(f.root, "release/stage/old-stage"), "utf8"), "valid old stage");
  assert.equal(await readFile(join(f.root, "release/distribution/old-distribution"), "utf8"), "valid old distribution");
}));

test("the supported update CLI compiles the current TS catalogs before starting the update process", async () => {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url)));
  assert.equal(pkg.scripts["components:update"], "npm run build && node scripts/components.mjs update");
});
