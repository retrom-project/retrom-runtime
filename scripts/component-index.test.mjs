import assert from "node:assert/strict";
import test from "node:test";

import {artifactUrl, canonicalJson, jsonBytes, providerIntegrity, sha256,
  validateComponentIndex, validateDistributionManifest} from "./component-index.mjs";

const repository = "https://github.com/retrom-project/retrom-runtime";
const digest = "a".repeat(64), commit = "b".repeat(40);
const clone = value => JSON.parse(JSON.stringify(value));
const source = asset => ({kind: "github-release", repository, tag: "v1.2.3", commit, asset});
const external = {id: "external", source: source("core.wasm"), format: "raw", sizeBytes: 3, sha256: sha256("abc")};
const externalFile = {path: "assets/core.wasm", artifactId: "external", member: null,
  sha256: external.sha256, sizeBytes: 3, mediaType: "application/wasm"};

function indexFixture() {
  return {schemaVersion: 1, inputs: {providerSourcesSha256: digest, emulatorJsSourceCatalogSha256: digest},
    artifacts: [clone(external)], providers: ["emulatorjs", "retrom-runtime"].map(providerId =>
      ({providerId, files: [clone(externalFile)]}))};
}

function manifestFixture() {
  const artifacts = [clone(external),
    {id: "tool", source: {kind: "runtime", asset: "host-tool.tar.gz"}, format: "tar.gz", sizeBytes: 100, sha256: digest}];
  const providers = ["emulatorjs", "retrom-runtime"].map(providerId => {
    const id = `${providerId}-own`;
    artifacts.push({id, source: {kind: "runtime", asset: `${id}.tar.gz`}, format: "tar.gz", sizeBytes: 100, sha256: digest});
    const files = [clone(externalFile)];
    for (const [path, contents, mediaType] of [
      ["client.mjs", "export {};", "text/javascript; charset=utf-8"],
      ["provider.json", "{}", "application/json; charset=utf-8"],
      ["provenance.json", "{}", "application/json; charset=utf-8"],
      ["runtime-fingerprints.json", "{}", "application/json; charset=utf-8"],
    ]) {
      files.push({path, artifactId: id, member: path, sizeBytes: Buffer.byteLength(contents), sha256: sha256(contents), mediaType});
    }
    const integrity = jsonBytes(providerIntegrity(files));
    files.push({path: "integrity.json", artifactId: id, member: "integrity.json", sizeBytes: integrity.length,
      sha256: sha256(integrity), mediaType: "application/json; charset=utf-8"});
    return {providerId, providerVersion: "1.2.3", bundleSha256: sha256(integrity),
      manifestSha256: files.find(file => file.path === "provider.json").sha256,
      moduleSha256: files.find(file => file.path === "client.mjs").sha256,
      fileCount: files.length, unpackedSizeBytes: files.reduce((total, file) => total + file.sizeBytes, 0), files};
  });
  return {schemaVersion: 2, repository, sourceTreeSha256: digest,
    release: {repository, tag: "v1.2.3", commit}, tool: {artifactId: "tool"}, artifacts, providers};
}

test("component index closes both Providers over one fixed external artifact", () => {
  const value = indexFixture();
  assert.equal(validateComponentIndex(value), value);
  assert.equal(artifactUrl(value.artifacts[0]), `${repository}/releases/download/v1.2.3/core.wasm`);
});

test("exact npm package source resolves scoped package without floating versions", () => {
  const value = indexFixture();
  value.artifacts[0].source = {kind: "npm", package: "@scope/core", version: "1.2.3-rc.1",
    integrity: `sha512-${Buffer.alloc(64, 1).toString("base64")}`};
  value.artifacts[0].format = "tar.gz";
  for (const provider of value.providers) {provider.files[0].member = "package/dist/core.wasm";}
  assert.equal(validateComponentIndex(value), value);
  assert.equal(artifactUrl(value.artifacts[0]), "https://registry.npmjs.org/@scope/core/-/core-1.2.3-rc.1.tgz");
  value.artifacts[0].source.version = "^1.2.3";
  assert.throws(() => validateComponentIndex(value), /COMPONENT_INDEX_INVALID/u);
});

test("index rejects duplicate IDs, duplicate immutable locations and unused artifacts", () => {
  for (const mutate of [
    value => value.artifacts.push(clone(value.artifacts[0])),
    value => value.artifacts.push({...clone(value.artifacts[0]), id: "duplicate-location"}),
    value => value.artifacts.push({...clone(value.artifacts[0]), id: "unused", source: source("unused.wasm")}),
  ]) {
    const value = indexFixture(); mutate(value);
    assert.throws(() => validateComponentIndex(value), /COMPONENT_INDEX_INVALID/u);
  }
});

test("index rejects incomplete provider set and duplicate install paths", () => {
  const missing = indexFixture(); missing.providers.pop();
  assert.throws(() => validateComponentIndex(missing), /COMPONENT_INDEX_INVALID/u);
  const duplicate = indexFixture(); duplicate.providers[0].files.push({...externalFile});
  assert.throws(() => validateComponentIndex(duplicate), /COMPONENT_INDEX_INVALID/u);
});

test("a shared archive member cannot claim different final bytes in two destinations", () => {
  const value = indexFixture();
  value.artifacts[0].format = "zip";
  for (const provider of value.providers) {provider.files[0].member = "core.wasm";}
  assert.equal(validateComponentIndex(value), value);
  value.providers[1].files[0].sha256 = digest;
  assert.throws(() => validateComponentIndex(value), /COMPONENT_INDEX_INVALID/u);
});

test("index rejects unsafe paths and members, symlink-style and ambiguous fields", () => {
  for (const path of ["../core.wasm", "/core.wasm", "assets/../core.wasm", "assets\\core.wasm", "assets//core.wasm",
    "assets/core.wasm?x", "assets/core.wasm#x", "assets/core\0.wasm", "C:/core.wasm", "client.mjs"]) {
    const value = indexFixture(); value.providers[0].files[0].path = path;
    assert.throws(() => validateComponentIndex(value), /COMPONENT_INDEX_INVALID/u, path);
  }
  const member = indexFixture(); member.artifacts[0].format = "7z"; member.providers[0].files[0].member = "../core.wasm";
  assert.throws(() => validateComponentIndex(member), /COMPONENT_INDEX_INVALID/u);
  const extra = indexFixture(); extra.providers[0].files[0].symlink = "core.wasm";
  assert.throws(() => validateComponentIndex(extra), /COMPONENT_INDEX_INVALID/u);
});

test("raw mapping requires identical complete artifact bytes and null member", () => {
  for (const mutate of [
    value => value.providers[0].files[0].sha256 = digest,
    value => value.providers[0].files[0].sizeBytes += 1,
    value => value.providers[0].files[0].member = "core.wasm",
  ]) {
    const value = indexFixture(); mutate(value);
    assert.throws(() => validateComponentIndex(value), /COMPONENT_INDEX_INVALID/u);
  }
});

test("index rejects unpinned sources, changed input digests and missing references", () => {
  for (const mutate of [
    value => value.artifacts[0].source.tag = "latest",
    value => value.artifacts[0].source.tag = "master",
    value => value.artifacts[0].source.commit = "abc1234",
    value => value.artifacts[0].source.repository = "http://github.com/retrom-project/core",
    value => value.artifacts[0].source.asset = "../core.wasm",
    value => value.artifacts[0].source.url = "https://example.invalid/core",
    value => value.inputs.providerSourcesSha256 = "invalid",
    value => value.providers[0].files[0].artifactId = "missing",
    value => value.providers[0].files[0].mediaType = "text/plain",
  ]) {
    const value = indexFixture(); mutate(value);
    assert.throws(() => validateComponentIndex(value), /COMPONENT_INDEX_INVALID/u);
  }
});

test("distribution identity closes all final paths, including integrity.json", () => {
  const value = manifestFixture();
  assert.equal(validateDistributionManifest(value), value);
  value.release = null;
  assert.equal(validateDistributionManifest(value), value);
});

test("distribution rejects tampered file, self integrity, manifest and client identities", () => {
  for (const mutate of [
    value => value.providers[0].files.find(file => file.path === "provenance.json").sha256 = digest,
    value => value.providers[0].files.find(file => file.path === "integrity.json").sizeBytes += 1,
    value => value.providers[0].bundleSha256 = digest,
    value => value.providers[0].manifestSha256 = digest,
    value => value.providers[0].moduleSha256 = digest,
    value => value.providers[0].fileCount += 1,
    value => value.providers[0].unpackedSizeBytes += 1,
    value => value.providers[0].files.pop(),
    value => value.providers[0].providerVersion = "1.2.4",
    value => value.release.tag = "v1.2.3-dev",
    value => value.tool.artifactId = "missing",
  ]) {
    const value = manifestFixture(); mutate(value);
    assert.throws(() => validateDistributionManifest(value), /RUNTIME_DISTRIBUTION_INVALID/u);
  }
});

test("integrity serialization is independent of file table order and transport", () => {
  const value = manifestFixture();
  const provider = value.providers[0];
  const original = jsonBytes(providerIntegrity(provider.files));
  provider.files.reverse();
  value.artifacts[0].format = "zip";
  for (const record of value.providers) {
    record.files.find(file => file.artifactId === "external").member = "payload/core.wasm";
  }
  assert.deepEqual(jsonBytes(providerIntegrity(provider.files)), original);
  assert.equal(validateDistributionManifest(value), value);
});

test("own artifact URLs inherit a real release and cannot pretend a local candidate is published", () => {
  const value = manifestFixture();
  const own = value.artifacts.find(artifact => artifact.id === "tool");
  assert.equal(artifactUrl(own, value.release), `${repository}/releases/download/v1.2.3/host-tool.tar.gz`);
  assert.throws(() => artifactUrl(own), /COMPONENT_INDEX_INVALID/u);
  const index = indexFixture(); index.artifacts[0].source = own.source;
  assert.throws(() => validateComponentIndex(index), /COMPONENT_INDEX_INVALID/u);
});

test("each Provider owns exactly one distinct package with direct final-path members", () => {
  for (const mutate of [
    value => value.providers[0].files.find(file => file.path === "client.mjs").artifactId = "tool",
    value => {for (const file of value.providers[1].files) {
      if (file.artifactId === "retrom-runtime-own") {file.artifactId = "emulatorjs-own";}
    }},
    value => value.providers[0].files.find(file => file.path === "client.mjs").member = "payload/client.mjs",
    value => value.artifacts.push({id: "fourth-own", source: {kind: "runtime", asset: "extra.tar.gz"},
      format: "tar.gz", sizeBytes: 100, sha256: digest}),
  ]) {
    const value = manifestFixture(); mutate(value);
    assert.throws(() => validateDistributionManifest(value), /RUNTIME_DISTRIBUTION_INVALID/u);
  }
});

test("canonical JSON is stable and rejects non-JSON values", () => {
  assert.equal(canonicalJson({z: [true, null, 0], a: "one"}), '{"a":"one","z":[true,null,0]}');
  assert.equal(canonicalJson({a: "one", z: [true, null, 0]}), canonicalJson({z: [true, null, 0], a: "one"}));
  assert.throws(() => canonicalJson({undefined}), /COMPONENT_INDEX_INVALID/u);
  assert.throws(() => canonicalJson({number: Number.NaN}), /COMPONENT_INDEX_INVALID/u);
  assert.throws(() => canonicalJson({date: new Date()}), /COMPONENT_INDEX_INVALID/u);
  assert.throws(() => canonicalJson(Array(1)), /COMPONENT_INDEX_INVALID/u);
});
