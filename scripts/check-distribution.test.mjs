import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdtemp, mkdir, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {buildDistributionProvider} from "./distribution-provider.mjs";
import {checkDistribution} from "./check-distribution.mjs";
import {jsonBytes, sha256, validateDistributionManifest} from "./component-index.mjs";
import {deterministicTarGz} from "./provider-bundle.mjs";

const execute = promisify(execFile);

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "retrom-distribution-test-"));
  t.after(() => rm(root, {recursive: true, force: true}));
  const outputRoot = join(root, "publish"); await mkdir(outputRoot);
  const core = Buffer.from("foreign-core"), version = "0.0.0-dev", sourceTreeSha256 = "a".repeat(64);
  const external = {id: "foreign", source: {kind: "github-release", repository: "https://github.com/retrom-project/core",
    tag: "retrom-core-1-r1", commit: "b".repeat(40), asset: "core.wasm"}, format: "raw", sizeBytes: core.length, sha256: sha256(core)};
  const results = [];
  for (const providerId of ["emulatorjs", "retrom-runtime"]) {
    const target = {id: "console", adapterId: "core", assetPaths: ["assets/core.wasm"], coreAssetPaths: ["assets/core.wasm"],
      implementation: {coreAssetPath: "assets/core.wasm", coreSha256: sha256(core), coreSizeBytes: core.length}};
    const definition = {providerId, adapters: [{id: "core", abi: "core-v1", kind: "NATIVE"}], targets: [target]};
    const manifest = {...definition, schemaVersion: 1, providerVersion: version, clientModulePath: "client.mjs"};
    const result = await buildDistributionProvider({definition, manifest, ownFiles: new Map(), entryPoint: "/unused/module.ts",
      sourceTreeSha256, externalFiles: [{path: "assets/core.wasm", artifactId: "foreign", member: null,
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
  const tool = {id: "tool", source: {kind: "runtime", asset}, format: "tar.gz", sizeBytes: toolBytes.length, sha256: sha256(toolBytes)};
  const descriptor = validateDistributionManifest({schemaVersion: 2, repository: "https://github.com/retrom-project/retrom-runtime",
    release: null, sourceTreeSha256, tool: {artifactId: "tool"}, artifacts: [external, tool, ...results.map(r => r.artifact)],
    providers: results.map(r => r.provider)});
  await writeFile(join(outputRoot, "runtime-inputs.json"), jsonBytes(descriptor));
  return {root, outputRoot, descriptor, results, core};
}

test("publisher rejects extra deploy assets and corrupted own transport", async t => {
  const input = await fixture(t);
  assert.equal((await checkDistribution(input)).length, 4);
  const path = join(input.outputRoot, "unexpected-core.zip");
  await writeFile(path, "third-party bytes");
  await assert.rejects(checkDistribution(input), /UPLOAD_CLOSURE/u);
  await rm(path);
  await writeFile(join(input.outputRoot, input.results[0].artifact.source.asset), "tampered");
  await assert.rejects(checkDistribution(input), /ARTIFACT_SIZE/u);
});

test("rehashed archive still cannot drop a declared own member", async t => {
  const input = await fixture(t), result = input.results[0];
  const contents = new Map(result.ownFiles); contents.delete("client.mjs");
  const bytes = deterministicTarGz([...contents].sort(([a], [b]) => a.localeCompare(b)));
  const artifact = input.descriptor.artifacts.find(a => a.id === result.artifact.id);
  artifact.sha256 = sha256(bytes); artifact.sizeBytes = bytes.length;
  await writeFile(join(input.outputRoot, artifact.source.asset), bytes);
  await writeFile(join(input.outputRoot, "runtime-inputs.json"), jsonBytes(input.descriptor));
  await assert.rejects(checkDistribution(input), /PACKAGE_CLOSURE/u);
});

test("complete materialized bundle must reproduce every indexed byte", async t => {
  const input = await fixture(t), roots = {};
  for (const result of input.results) {
    const root = join(input.root, result.provider.providerId); roots[result.provider.providerId] = root;
    for (const [path, bytes] of [...result.ownFiles, ["assets/core.wasm", input.core]]) {
      await mkdir(join(root, path, ".."), {recursive: true});
      await writeFile(join(root, path), bytes);
    }
  }
  await checkDistribution({...input, materializedRoots: roots});
  const providerRoot = roots.emulatorjs, bytes = Buffer.from("changed-core");
  await writeFile(join(providerRoot, "assets/core.wasm"), bytes);
  const integrity = JSON.parse(await readFile(join(providerRoot, "integrity.json")));
  Object.assign(integrity.files.find(f => f.path === "assets/core.wasm"), {sha256: sha256(bytes), sizeBytes: bytes.length});
  await writeFile(join(providerRoot, "integrity.json"), jsonBytes(integrity));
  await assert.rejects(checkDistribution({...input, materializedRoots: roots}), /MATERIALIZED_FILE/u);
});
