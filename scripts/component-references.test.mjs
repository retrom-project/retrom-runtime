import assert from "node:assert/strict";
import {mkdtemp, mkdir, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import test from "node:test";

import {canonicalJson, jsonBytes, sha256} from "./component-index.mjs";
import {providerMediaType} from "./provider-bundle.mjs";
import {buildComponentReferences, captureComponentMetadata, loadComponentMetadata, loadComponentReferenceBuild, normalizeComponentDescriptor,
  resolveProfileFile, validateComponentProfiles} from "./component-references.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const identity = {repository: "https://github.com/retrom-project/test-core", tag: "retrom-core-test-r1", commit: "b".repeat(40)};
const clone = value => JSON.parse(JSON.stringify(value));
const source = asset => ({kind: "github-release", ...identity, asset});
const url = s => `${s.repository}/releases/download/${s.tag}/${s.asset}`;
const pin = (filename, bytes) => ({filename, sizeBytes: Buffer.byteLength(bytes), sha256: sha256(bytes)});

function fixture() {
  const native = pin("core.wasm", "wasm"), archive = pin("emulatorjs-core-test.7z", "compressed");
  const metadata = jsonBytes({schemaVersion: 1, ...identity, files: [native]});
  const members = ["data/core.data", "licenses/test/LICENSE", "licenses/test/build.json"].map(path =>
    ({path, sizeBytes: path.length, sha256: sha256(path)}));
  const ejsMetadata = jsonBytes({schemaVersion: 1, id: "emulatorjs-core-test",
    archive: {name: archive.filename, format: "7z", sizeBytes: archive.sizeBytes, sha256: archive.sha256}, files: members, provenance: {}});
  const catalog = {schemaVersion: 1, forks: [], releases: [], components: [{...identity, id: "emulatorjs-core-test",
    releaseId: "4.2.3", archive: {...archive, name: archive.filename, url: url(source(archive.filename))}, members}],
    overrides: [], developmentCores: [], developmentForks: []};
  const sources = {upstreamReleases: [{id: "test", ...identity, metadataUrl: url(source("release.json"))}]};
  const artifacts = [{id: "native", source: source(native.filename), format: "raw", sizeBytes: native.sizeBytes, sha256: native.sha256},
    {id: "ejs", source: source(archive.filename), format: "7z", sizeBytes: archive.sizeBytes, sha256: archive.sha256}];
  const files = members.map(m => {
    const path = `${m.path.startsWith("licenses/") ? "licenses/emulatorjs" : "assets"}/4.2.3/${m.path}`;
    return {...m, path, member: m.path, artifactId: "ejs", mediaType: providerMediaType(path)};
  });
  const index = {schemaVersion: 1, inputs: {providerSourcesSha256: sha256(canonicalJson(sources)),
    emulatorJsSourceCatalogSha256: sha256(canonicalJson(catalog))}, artifacts, providers: [
    {providerId: "emulatorjs", files}, {providerId: "retrom-runtime", files: [{path: "assets/test/core.wasm",
      artifactId: "native", member: null, sha256: native.sha256, sizeBytes: native.sizeBytes, mediaType: "application/wasm"}]}]};
  const metadataBySource = new Map([[url(source("release.json")), metadata],
    [url(source("retrom-core-test-release.json")), ejsMetadata]]);
  return {index, sources, catalog, metadataBySource};
}

test("references retain original descriptor byte identity and omit the core inventory", () => {
  const f = fixture(), result = buildComponentReferences(f);
  assert.equal(result.references.length, 2);
  const native = result.references.find(r => r.id === "native-test");
  assert.equal(native.version, identity.tag);
  assert.equal(native.descriptor.format, "retrom-release-files-v1");
  assert.equal(native.descriptor.sha256, sha256(f.metadataBySource.get(url(source("release.json")))));
  assert.deepEqual(Object.keys(native).sort(), ["descriptor", "id", "version"]);
  assert.deepEqual(result.profilesByProvider["retrom-runtime"].components[0].assets,
    [{asset: "core.wasm", format: "raw", path: "assets/test/core.wasm"}]);
  assert.ok(!JSON.stringify(result.profilesByProvider).includes("sha256"));
});

test("archive prefix compression is reversible and leaves an exact core selection", () => {
  const f = fixture(), result = buildComponentReferences(f);
  const profile = result.profilesByProvider.emulatorjs;
  assert.equal(validateComponentProfiles(profile), profile);
  const mounts = profile.components[0].assets[0].mounts;
  assert.ok(mounts.some(m => m.pathPrefix === "licenses/emulatorjs/4.2.3"));
  for (const file of f.index.providers[0].files) {
    assert.deepEqual(resolveProfileFile(profile, file.path), {componentId: "emulatorjs-core-test",
      asset: "emulatorjs-core-test.7z", format: "7z", member: file.member});
  }
  assert.equal(resolveProfileFile(profile, "client.mjs"), null);
});

test("components sharing a release retain independent core and license selections", () => {
  const f = fixture(), first = f.catalog.components[0];
  const second = clone(first);
  second.id = "emulatorjs-core-second";
  second.archive.name = "emulatorjs-core-second.7z";
  second.archive.url = url(source(second.archive.name));
  second.members = first.members.map(m => ({...m, path: m.path.replace("core.data", "second.data").replace("licenses/test/", "licenses/second/")}));
  f.catalog.components.push(second);
  f.index.artifacts.push({...f.index.artifacts[1], id: "second", source: source(second.archive.name)});
  const secondFiles = second.members.map(m => {
    const path = `${m.path.startsWith("licenses/") ? "licenses/emulatorjs" : "assets"}/4.2.3/${m.path}`;
    return {...m, path, member: m.path, artifactId: "second", mediaType: providerMediaType(path)};
  });
  f.index.providers[0].files.push(...secondFiles);
  f.metadataBySource.set(url(source("retrom-core-second-release.json")), jsonBytes({schemaVersion: 1, id: second.id,
    archive: {name: second.archive.name, format: "7z", sha256: second.archive.sha256, sizeBytes: second.archive.sizeBytes}, files: second.members, provenance: {}}));
  f.index.inputs.emulatorJsSourceCatalogSha256 = sha256(canonicalJson(f.catalog));
  const result = buildComponentReferences(f), profile = result.profilesByProvider.emulatorjs;
  assert.equal(profile.components.length, 2);
  for (const file of secondFiles) {assert.equal(resolveProfileFile(profile, file.path).componentId, second.id);}
  for (const file of f.index.providers[0].files.filter(f => f.artifactId === "ejs")) {
    assert.equal(resolveProfileFile(profile, file.path).componentId, first.id);
  }
});

test("historical archive descriptors keep transport facts separate from incomplete member facts", () => {
  const data = pin("runtime.zip", "zip"), internal = pin("core.wasm", "wasm");
  const value = {schemaVersion: 2, ...identity, artifact: {...data, observedSha256: data.sha256, format: "zip", rootDirectory: "runtime"},
    assets: [{filename: internal.filename, sizeBytes: internal.sizeBytes, observedSha256: internal.sha256}]};
  const reference = {id: "native-test", version: identity.tag,
    descriptor: {source: source("release.json"), format: "retrom-release-assets-v2", sizeBytes: 1, sha256: "a".repeat(64)}};
  const assets = normalizeComponentDescriptor(reference, value);
  assert.equal(assets.size, 2, "only archive and descriptor itself are transport candidates");
  assert.ok(!assets.has(internal.filename));
  assert.equal(assets.get(data.filename).members.get("runtime/core.wasm").sha256, internal.sha256);
  assert.ok(!assets.get(data.filename).completeMembers, "Provider integrity authenticates unlisted archive members");
});

test("files descriptors include independently published source assets without assuming extraction", () => {
  const runtime = pin("core.wasm", "wasm"), sourceFile = pin("source.tar.gz", "source"), buildInput = pin("build.zip", "inputs");
  const archive = {...pin("runtime.zip", "zip"), format: "zip", files: [runtime.filename]};
  const reference = {id: "native-test", version: identity.tag,
    descriptor: {source: source("release.json"), format: "retrom-release-files-v1", sizeBytes: 1, sha256: "a".repeat(64)}};
  const assets = normalizeComponentDescriptor(reference, {schemaVersion: 1, ...identity, files: [runtime],
    sourceFiles: [buildInput], sourceArchive: sourceFile, archive});
  assert.equal(assets.size, 5);
  assert.equal(assets.get(sourceFile.filename).format, undefined);
  assert.equal(assets.get(archive.filename).format, "zip");
  assert.equal(assets.get(archive.filename).members.get(runtime.filename).sha256, runtime.sha256);
  assert.throws(() => normalizeComponentDescriptor(reference, {schemaVersion: 1, ...identity, files: [runtime],
    sourceFiles: [{...runtime, sha256: "a".repeat(64)}]}), /COMPONENT_METADATA_ASSET_COLLISION/u);
});

test("source or archive digest drift cannot enter compact references", () => {
  for (const change of [
    f => {f.index.artifacts[0].sha256 = "a".repeat(64);},
    f => {f.index.artifacts[1].sizeBytes += 1;},
    f => {f.metadataBySource.delete(url(source("release.json")));},
    f => {const key = url(source("release.json")); const m = JSON.parse(f.metadataBySource.get(key)); m.commit = "c".repeat(40); f.metadataBySource.set(key, jsonBytes(m));},
    f => {f.sources.upstreamReleases[0].commit = "c".repeat(40);},
    f => {f.index.providers[0].files[0].sha256 = "a".repeat(64);},
  ]) {
    const f = fixture(); change(f);
    assert.throws(() => buildComponentReferences(f), /COMPONENT_/u);
  }
});

const sampleProfile = () => ({schemaVersion: 1, providerId: "emulatorjs", components: [{id: "test", assets: [
  {asset: "core.zip", format: "zip", mounts: [{memberPrefix: "runtime", pathPrefix: "assets/test"}]},
  {asset: "LICENSE", format: "raw", path: "licenses/test/LICENSE"},
]}]});

test("inverse selection handles a directory mount and raw rename without filename guessing", () => {
  const p = sampleProfile();
  assert.deepEqual(resolveProfileFile(p, "assets/test/deep/core.wasm"),
    {componentId: "test", asset: "core.zip", format: "zip", member: "runtime/deep/core.wasm"});
  assert.deepEqual(resolveProfileFile(p, "licenses/test/LICENSE"),
    {componentId: "test", asset: "LICENSE", format: "raw", member: null});
  assert.equal(resolveProfileFile(p, "assets/test2/core.wasm"), null);
});

test("profile rejects overlapping selections, byte facts and unsafe member/path rules", () => {
  for (const change of [
    p => {p.components[0].assets[0].mounts.push({member: "other", path: "assets/test/core"});},
    p => {p.components.push({id: "other", assets: [{asset: "core", format: "raw", path: "assets/test/core"}]});},
    p => {p.components[0].assets[0].sha256 = "a".repeat(64);},
    p => {p.components[0].assets[0].mounts[0].memberPrefix = "../";},
    p => {p.components[0].assets[0].mounts[0].pathPrefix = "assets/test/";},
    p => {p.components[0].assets[1].path = "assets/../secret";},
    p => {p.components[0].assets[0].mounts[0].memberPrefix = "C:/";},
    p => {p.components[0].assets[0].mounts.push(null);},
  ]) {
    const p = sampleProfile(); change(p);
    assert.throws(() => validateComponentProfiles(p), /COMPONENT_PROFILE_INVALID/u);
    assert.throws(() => resolveProfileFile(p, "assets/test/core"), /COMPONENT_PROFILE_INVALID/u);
  }
});

test("offline snapshots authenticate exact raw JSON instead of reserialized JSON", async () => {
  const dir = await mkdtemp(join(tmpdir(), "component-reference-"));
  try {
    const f = fixture(), {references} = buildComponentReferences(f);
    await mkdir(join(dir, "components/metadata"), {recursive: true});
    for (const ref of references) {
      await writeFile(join(dir, "components/metadata", `${ref.descriptor.sha256}.json`), f.metadataBySource.get(url(ref.descriptor.source)));
    }
    const bytes = await loadComponentMetadata({repositoryRoot: dir, references});
    assert.equal(bytes.size, references.length);
    await writeFile(join(dir, "components/metadata", `${references[0].descriptor.sha256}.json`), "{}\n");
    await assert.rejects(loadComponentMetadata({repositoryRoot: dir, references}), /COMPONENT_METADATA_MISMATCH/u);
  } finally {await rm(dir, {recursive: true, force: true});}
});

test("explicit updates reuse unchanged immutable descriptions and fetch only a changed component", async () => {
  const dir = await mkdtemp(join(tmpdir(), "component-update-"));
  try {
    const f = fixture(), {references} = buildComponentReferences(f);
    await mkdir(join(dir, "components/metadata"), {recursive: true});
    await writeFile(join(dir, "components/refs.json"), jsonBytes({schemaVersion: 1, components: references}));
    for (const reference of references) {
      await writeFile(join(dir, "components/metadata", `${reference.descriptor.sha256}.json`),
        f.metadataBySource.get(url(reference.descriptor.source)));
    }
    const called = [], download = async source => {called.push(source); return Buffer.from("new metadata");};
    await captureComponentMetadata({repositoryRoot: dir, sources: f.sources, catalog: f.catalog, download});
    assert.deepEqual(called, []);
    const updated = f.sources.upstreamReleases[0];
    updated.tag = "retrom-core-test-r2";
    updated.metadataUrl = url({...source("release.json"), tag: updated.tag});
    const result = await captureComponentMetadata({repositoryRoot: dir, sources: f.sources, catalog: f.catalog, download});
    assert.equal(called.length, 1);
    assert.equal(called[0].tag, updated.tag);
    assert.equal(result.size, 2);
  } finally {await rm(dir, {recursive: true, force: true});}
});

test("real released descriptors cover every indexed byte and keep all EmulatorJS components independent", async () => {
  const liveSources = JSON.parse(await readFile(join(root, "provider-sources.json"), "utf8"));
  const hasDevelopmentInputs = (liveSources.developmentInputs ?? []).length > 0;
  if (hasDevelopmentInputs) {
    await assert.rejects(loadComponentReferenceBuild({repositoryRoot: root}), /COMPONENT_INDEX_STALE/u);
  }
  const {references, profilesByProvider} = await loadComponentReferenceBuild(
    hasDevelopmentInputs ? {repositoryRoot: root, sources: {...liveSources, developmentInputs: []}} : {repositoryRoot: root},
  );
  assert.equal(references.length, 113);
  assert.equal(references.filter(r => r.descriptor.format === "emulatorjs-component-v1").length, 36);
  const index = JSON.parse(await readFile(join(root, "components/lock.json")));
  for (const provider of index.providers) {
    const profile = profilesByProvider[provider.providerId];
    for (const file of provider.files) {
      const resolved = resolveProfileFile(profile, file.path);
      const artifact = index.artifacts.find(a => a.id === file.artifactId);
      assert.equal(resolved.asset, artifact.source.asset);
      assert.equal(resolved.member, file.member);
    }
  }
  const scummvm = profilesByProvider["retrom-runtime"].components.find(c => c.id === "native-scummvm");
  assert.ok(scummvm.assets[0].mounts.length < 10, "324 ScummVM files should need only a few mounts");
  const j2me = references.find(r => r.id === "native-j2me");
  assert.equal(j2me.descriptor.format, "retrom-release-assets-v2");
  const vice = profilesByProvider.emulatorjs.components.filter(c => c.id.startsWith("emulatorjs-fork-vice_x"));
  assert.equal(vice.length, 3);
  assert.ok(vice.every(v => v.assets.some(a => a.asset === "COPYING")));
  assert.deepEqual(clone(references), JSON.parse(await readFile(join(root, "components/refs.json"))).components);
});
