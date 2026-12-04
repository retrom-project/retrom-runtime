import assert from "node:assert/strict";
import {readFile, writeFile} from "node:fs/promises";
import {test} from "node:test";
import {buildDistributionProvider} from "./distribution-provider.mjs";
import {readDeterministicTarGz} from "./provider-bundle.mjs";
import {sha256} from "./component-index.mjs";

function fixture() {
  const external = Buffer.from("immutable-third-party-core");
  const externalFiles = [{path: "assets/core.wasm", artifactId: "external-core", member: null,
    sizeBytes: external.length, sha256: sha256(external), mediaType: "application/wasm"}];
  const definition = {providerId: "retrom-runtime", adapters: [{id: "core", abi: "core-v1", kind: "NATIVE"}],
    targets: [{id: "console", adapterId: "core", assetPaths: ["assets/core.wasm", "assets/bridge.js"],
      coreAssetPaths: ["assets/core.wasm"]}]};
  const manifest = {...definition, schemaVersion: 1, providerVersion: "0.0.0-dev", clientModulePath: "client.mjs"};
  return {definition, manifest, externalFiles, ownFiles: new Map([["assets/bridge.js", Buffer.from("own-bridge")]]),
    entryPoint: "/unused/module.ts", sourceTreeSha256: "a".repeat(64),
    compileClient: async input => writeFile(input.outfile, JSON.stringify(input.assetIndex))};
}

test("index-derived package contains only owned bytes, with the complete installed identity", async () => {
  const input = fixture(), result = await buildDistributionProvider(input);
  const entries = new Map(readDeterministicTarGz(result.archiveBytes));
  assert(!entries.has("assets/core.wasm"));
  assert.equal(entries.get("assets/bridge.js").toString(), "own-bridge");
  const core = result.provider.files.find(file => file.path === "assets/core.wasm");
  assert.equal(core.artifactId, "external-core");
  const integrity = entries.get("integrity.json");
  assert.equal(sha256(integrity), result.provider.bundleSha256);
  assert.equal(JSON.parse(integrity).files.find(file => file.path === core.path).sha256, core.sha256);
  const fingerprints = JSON.parse(entries.get("runtime-fingerprints.json"));
  assert.equal(fingerprints.targets.console.inputs[0].sha256, core.sha256);
  assert.deepEqual(result.archiveBytes, (await buildDistributionProvider(input)).archiveBytes);
});

test("missing, unexpected and runtime-owned overrides of external files fail closed", async () => {
  const missing = fixture(); missing.externalFiles = [];
  await assert.rejects(buildDistributionProvider(missing), /ASSET_CLOSURE/u);
  const extra = fixture(); extra.manifest = {...extra.manifest, targets: []};
  await assert.rejects(buildDistributionProvider(extra), /ASSET_CLOSURE/u);
  const overlap = fixture(); overlap.ownFiles.set("assets/core.wasm", Buffer.from("wrong"));
  await assert.rejects(buildDistributionProvider(overlap), /OWN_EXTERNAL_OVERLAP/u);
});

test("tag build must use the metadata-only publisher and exactly four deploy assets", async () => {
  const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url)));
  assert.equal(packageJson.scripts["release:build"], "npm run build && node scripts/build-distribution.mjs");
  const workflow = await readFile(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
  assert.match(workflow, /distribution:check/u);
  assert.doesNotMatch(workflow, /release\/\*-chunks|release\/\*-chunk|provider-release\.json/u);
});
