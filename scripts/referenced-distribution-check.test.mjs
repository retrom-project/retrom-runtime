import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {mkdtemp, mkdir, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {promisify} from "node:util";
import test from "node:test";
import {buildDistributionProvider} from "./distribution-provider.mjs";
import {checkDistribution} from "./check-distribution.mjs";
import {jsonBytes, sha256, validateDistributionManifest} from "./component-index.mjs";
import {deterministicTarGz} from "./provider-bundle.mjs";

const execute = promisify(execFile);

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "retrom-referenced-distribution-"));
  t.after(() => rm(root, {recursive: true, force: true}));
  const outputRoot = join(root, "publish");
  await mkdir(outputRoot);
  const version = "0.0.0-dev", sourceTreeSha256 = "a".repeat(64), core = Buffer.from("core bytes");
  const results = [];
  for (const providerId of ["emulatorjs", "retrom-runtime"]) {
    const profiles = {schemaVersion: 1, providerId, components: [{id: "example-core", assets: [
      {asset: "core.wasm", format: "raw", path: "assets/core.wasm"}]}]};
    const target = {id: "console", adapterId: "core", assetPaths: ["assets/core.wasm"], coreAssetPaths: ["assets/core.wasm"],
      implementation: {coreAssetPath: "assets/core.wasm", coreSha256: sha256(core), coreSizeBytes: core.length}};
    const definition = {providerId, adapters: [{id: "core", abi: "core-v1", kind: "NATIVE"}], targets: [target]};
    const manifest = {...definition, schemaVersion: 1, providerVersion: version, clientModulePath: "client.mjs"};
    const result = await buildDistributionProvider({definition, manifest, entryPoint: "/unused/module.ts", sourceTreeSha256,
      ownFiles: new Map([["component-profiles.json", jsonBytes(profiles)]]),
      externalFiles: [{path: "assets/core.wasm", artifactId: "foreign", member: null,
        sizeBytes: core.length, sha256: sha256(core), mediaType: "application/wasm"}],
      compileClient: input => writeFile(input.outfile, "export{}")});
    results.push(result);
    await writeFile(join(outputRoot, result.artifact.source.asset), result.archiveBytes);
  }
  const toolName = `retrom-runtime-host-tool-${version}`;
  await mkdir(join(root, toolName));
  await writeFile(join(root, toolName, "host-tool.json"), jsonBytes({schemaVersion: 1, version, sourceTreeSha256}));
  const asset = `${toolName}.tar.gz`;
  await execute("tar", ["-czf", join(outputRoot, asset), "-C", root, toolName]);
  const toolBytes = await readFile(join(outputRoot, asset));
  const providers = results.map(result => {
    const identity = {...result.provider}; delete identity.files;
    return {...identity, package: result.artifact, components: ["example-core"]};
  });
  const descriptor = validateDistributionManifest({schemaVersion: 3,
    repository: "https://github.com/retrom-project/retrom-runtime", release: null, sourceTreeSha256,
    tool: {id: "tool", source: {kind: "runtime", asset}, format: "tar.gz", sizeBytes: toolBytes.length, sha256: sha256(toolBytes)},
    components: [{id: "example-core", version: "retrom-core-1-r1", descriptor: {format: "retrom-release-assets-v1",
      source: {kind: "github-release", repository: "https://github.com/retrom-project/core",
        tag: "retrom-core-1-r1", commit: "b".repeat(40), asset: "rpg-runtime-release.json"},
      sizeBytes: 100, sha256: "c".repeat(64)}}], providers});
  await writeFile(join(outputRoot, "runtime-inputs.json"), jsonBytes(descriptor));
  return {root, outputRoot, descriptor, results, core};
}

test("the closed four-asset release checks offline without expanded core files", async t => {
  const input = await fixture(t);
  assert.equal((await checkDistribution(input)).length, 4);
  assert.equal(Object.hasOwn(input.descriptor, "artifacts"), false);
  assert.equal(input.descriptor.providers.some(provider => Object.hasOwn(provider, "files")), false);
});

test("rehashing an own package cannot drop its declared installation profile", async t => {
  const input = await fixture(t), result = input.results[0];
  const contents = new Map(result.ownFiles); contents.delete("component-profiles.json");
  const bytes = deterministicTarGz([...contents].sort(([a], [b]) => a.localeCompare(b)));
  const artifact = input.descriptor.providers[0].package;
  artifact.sizeBytes = bytes.length; artifact.sha256 = sha256(bytes);
  await writeFile(join(input.outputRoot, artifact.source.asset), bytes);
  await writeFile(join(input.outputRoot, "runtime-inputs.json"), jsonBytes(input.descriptor));
  await assert.rejects(checkDistribution(input), /PACKAGE_/u);
});

test("compact dependencies still verify the complete materialized installation", async t => {
  const input = await fixture(t), roots = {};
  for (const result of input.results) {
    const root = join(input.root, result.provider.providerId); roots[result.provider.providerId] = root;
    for (const [path, bytes] of [...result.ownFiles, ["assets/core.wasm", input.core]]) {
      await mkdir(join(root, path, ".."), {recursive: true});
      await writeFile(join(root, path), bytes);
    }
  }
  await checkDistribution({...input, materializedRoots: roots});
  await writeFile(join(roots.emulatorjs, "assets/core.wasm"), "changed core");
  await assert.rejects(checkDistribution({...input, materializedRoots: roots}));
});
