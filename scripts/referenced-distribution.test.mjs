import assert from "node:assert/strict";
import test from "node:test";
import {validateDistributionManifest} from "./component-index.mjs";

const digest = "a".repeat(64);

function artifact(id, asset) {
  return {id, source: {kind: "runtime", asset}, format: "tar.gz", sizeBytes: 100, sha256: digest};
}

function referencedManifest() {
  const version = "0.140.0";
  return {schemaVersion: 3, repository: "https://github.com/retrom-project/retrom-runtime",
    sourceTreeSha256: digest, release: {repository: "https://github.com/retrom-project/retrom-runtime",
      tag: `v${version}`, commit: "a".repeat(40)},
    tool: artifact("runtime-host-tool", `retrom-runtime-host-tool-${version}.tar.gz`),
    components: [{id: "example-core", version: "retrom-core-1.0-r1", descriptor: {
      source: {kind: "github-release", repository: "https://github.com/example/core",
        tag: "retrom-core-1.0-r1", commit: "b".repeat(40), asset: "core-release.json"},
      format: "emulatorjs-component-v1", sizeBytes: 100, sha256: digest}}],
    providers: ["emulatorjs", "retrom-runtime"].map(providerId => ({providerId, providerVersion: version,
      bundleSha256: digest, manifestSha256: digest, moduleSha256: digest, fileCount: 10,
      unpackedSizeBytes: 1000, package: artifact(`runtime-${providerId}`, `${providerId}-own-${version}.tar.gz`),
      components: ["example-core"]}))};
}

test("a release can pin independent core descriptors without a final-file table", () => {
  const manifest = referencedManifest();
  assert.equal(validateDistributionManifest(manifest), manifest);
  assert.equal(manifest.components[0].version, "retrom-core-1.0-r1");
  manifest.components[0].descriptor.format = "retrom-release-assets-v2";
  assert.equal(validateDistributionManifest(manifest), manifest);
});

test("the compact wire rejects expanded core transport and member tables", () => {
  for (const mutate of [value => {value.artifacts = [];}, value => {value.providers[0].files = [];},
    value => {value.components[0].files = [];}, value => {value.components[0].descriptor.members = [];}]) {
    const manifest = referencedManifest();
    mutate(manifest);
    assert.throws(() => validateDistributionManifest(manifest), /RUNTIME_DISTRIBUTION_INVALID/u);
  }
});

test("every component reference has one immutable identity and an actual consumer", () => {
  for (const mutate of [value => {value.components.push(globalThis.structuredClone(value.components[0]));},
    value => {value.providers[0].components.push("missing");},
    value => {value.providers[0].components.push("example-core");},
    value => {value.providers.forEach(provider => {provider.components = [];});},
    value => {value.components[0].descriptor.source.tag = "latest";},
    value => {value.components[0].descriptor.sha256 = "bad";},
    value => {value.components[0].descriptor.format = "guessed-format-v1";},
    value => {value.components[0].version = "retrom-core-1.0-r2";}]) {
    const manifest = referencedManifest();
    mutate(manifest);
    assert.throws(() => validateDistributionManifest(manifest), /RUNTIME_DISTRIBUTION_INVALID/u);
  }
});

test("host tool and both own packages remain separate authenticated downloads", () => {
  for (const mutate of [value => {value.providers[0].package = value.tool;},
    value => {value.providers[1].package = value.providers[0].package;},
    value => {value.providers[0].providerVersion = "0.139.0";},
    value => {value.tool.sha256 = "bad";}]) {
    const manifest = referencedManifest();
    mutate(manifest);
    assert.throws(() => validateDistributionManifest(manifest), /RUNTIME_DISTRIBUTION_INVALID/u);
  }
});
