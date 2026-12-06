// @vitest-environment node
import {mkdtemp, mkdir, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {afterEach, expect, it} from "vitest";
import distribution from "../src/catsystem2/distribution.json" with {type: "json"};
import sources from "../provider-sources.json" with {type: "json"};
import {catsystem2Target} from "../src/providers/retrom-runtime/catsystem2-declaration.js";
import {retromRuntimeProviderDefinition} from "../src/providers/retrom-runtime/catalog.js";
import {projectProviderManifest} from "../src/provider/manifest.js";
import {validateProviderManifest} from "../src/provider/contract.js";
import {stageCoreDevelopmentInput} from "../scripts/core-development-input.mjs";
import {originalCoreDevelopmentSource} from "../scripts/original-core-release.mjs";
import {deterministicTarGz} from "../scripts/provider-bundle.mjs";
import {sha256} from "../scripts/provider-sources.mjs";
import {additionalPFBProviderCoreAssets, readPFBProviderCoreFiles} from "../scripts/pfb-provider-cores.mjs";

const roots: string[] = [];
const encodedBitmap = "src/native/bitmap-encoded.mjs";
const source = sources.upstreamReleases.find(input => input.id === "catsystem2_web");
const developmentSource = source ? originalCoreDevelopmentSource(source) : undefined;
const repositoryRoot = pathToFileURL(`${process.cwd()}/`);
afterEach(async () => {await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})));});

it("declares the encoded bitmap dependency in both derived CatSystem2 target asset sets", () => {
  const asset = `assets/catsystem2_web/${encodedBitmap}`;
  expect(distribution.browser).toContain(encodedBitmap);
  const coreAssets = distribution.browser.map(path => `assets/catsystem2_web/${path}`);
  expect(catsystem2Target.assetPaths.filter(path => path.startsWith("assets/catsystem2_web/"))).toEqual(coreAssets);
  expect(catsystem2Target.coreAssetPaths).toEqual(coreAssets);
  expect(catsystem2Target.assetPaths).toContain(asset);
  expect(catsystem2Target.coreAssetPaths).toContain(asset);
});

it("declares overlay mounting and bounded PE instruction parsing in the runtime distribution", () => {
  for (const path of ["src/resource-overlays.mjs", "src/native/pe-instructions.mjs"]) {
    expect(distribution.browser).toContain(path);
    expect(catsystem2Target.assetPaths).toContain(`assets/catsystem2_web/${path}`);
    expect(catsystem2Target.coreAssetPaths).toContain(`assets/catsystem2_web/${path}`);
  }
});

it("projects CatSystem2 patch options into a manifest accepted by the strict Provider validator", () => {
  const manifest = projectProviderManifest(retromRuntimeProviderDefinition);
  expect(validateProviderManifest(manifest)).toBe(manifest);
  const target = manifest.targets.find(target => target.id === "catsystem2")!;
  expect(target.targetOptionsSchema.properties.textEncoding).toEqual({type: "string", enum: ["auto", "big5", "cp932", "gbk", "utf8"]});
});

async function fixture(change?: "missing" | "extra" | "digest") {
  if (!source) {throw new Error("CATSYSTEM2_SOURCE_MISSING");}
  const root = await mkdtemp(join(tmpdir(), "catsystem2-distribution-"));
  roots.push(root);
  const input = join(root, "candidate"), stage = pathToFileURL(`${join(root, "staged")}/`);
  await mkdir(input);
  const files: [string, Buffer][] = [...new Set([...distribution.browser, ...distribution.support, encodedBitmap])]
    .filter(path => change !== "missing" || path !== encodedBitmap)
    .map(path => [path, Buffer.from(`owned fixture for ${path}\n`)]);
  if (change === "extra") {files.push(["src/native/undeclared.mjs", Buffer.from("export const extra=1;\n")]);}
  const records = files.map(([path, bytes]) => ({path, size: bytes.length, sha256: sha256(bytes)}));
  if (change === "digest") {
    const record = records.find(record => record.path === encodedBitmap);
    if (!record) {throw new Error("ENCODED_BITMAP_NOT_DECLARED");}
    record.sha256 = "0".repeat(64);
  }
  files.push(["build.json", Buffer.from(JSON.stringify({format: source.adapterAbi, files: records}))]);
  const archive = deterministicTarGz(files.sort(([left], [right]) => Buffer.from(left).compare(Buffer.from(right))));
  const license = Buffer.from("owned CatSystem2 license fixture\n");
  const contents = new Map([["catsystem2-web.tar.gz", archive], ["catsystem2-web-LICENSE.txt", license]]);
  const candidateFiles = [];
  for (const asset of source.assets) {
    const bytes = contents.get(asset.filename);
    if (!bytes) {throw new Error("CATSYSTEM2_ASSET_UNEXPECTED");}
    await writeFile(join(input, asset.filename), bytes);
    candidateFiles.push({filename: asset.filename, sizeBytes: bytes.length, sha256: sha256(bytes)});
  }
  await writeFile(join(input, "retrom-core-candidate.json"), JSON.stringify({schemaVersion: 1,
    kind: "RETROM_CORE_CANDIDATE_V1", coreId: source.id, repository: source.repository,
    adapterAbi: source.adapterAbi, branch: "feat/bitmap-dependency", commit: "a".repeat(40),
    dirty: false, sourceTreeSha256: "b".repeat(64), files: candidateFiles}));
  return {root, input, stage};
}

it("stages the complete declared CatSystem2 distribution through the strict candidate loader", async () => {
  const f = await fixture();
  const staged = await stageCoreDevelopmentInput(developmentSource, f.input, f.stage, repositoryRoot);
  expect(staged).toHaveLength(distribution.browser.length + distribution.support.length + 2);
  expect(staged).toContain(`runtime/catsystem2_web/${encodedBitmap}`);
  expect(await readFile(new URL(`runtime/catsystem2_web/${encodedBitmap}`, f.stage), "utf8"))
    .toBe(`owned fixture for ${encodedBitmap}\n`);
});

it.each(["missing", "extra", "digest"] as const)("rejects a coherent CatSystem2 candidate with a %s distribution member", async problem => {
  const f = await fixture(problem);
  await expect(stageCoreDevelopmentInput(developmentSource, f.input, f.stage, repositoryRoot)).rejects.toThrow("CORE_DISTRIBUTION_INVALID");
  await expect(readFile(new URL("licenses/catsystem2_web/catsystem2-web-LICENSE.txt", f.stage))).rejects.toThrow();
});

it.each(["existing", "new"] as const)("permits a declared new core path for an %s target without admitting undeclared paths", async targetKind => {
  const f = await fixture();
  await writeFile(join(f.root, "core-inputs.json"), JSON.stringify({schemaVersion: 1,
    cores: [{id: "catsystem2_web", directory: f.input}]}));
  const oldIndex = Object.fromEntries(distribution.browser.filter(path => path !== encodedBitmap)
    .map(path => [`assets/catsystem2_web/${path}`, {sha256: "c".repeat(64), sizeBytes: 1}]));
  const target = {...catsystem2Target, id: targetKind === "existing" ? "catsystem2" : "new-target"};
  const allowed = additionalPFBProviderCoreAssets([target], oldIndex);
  const asset = `assets/catsystem2_web/${encodedBitmap}`;
  expect(allowed.has(asset)).toBe(true);
  expect(allowed.has("assets/catsystem2_web/src/native/undeclared.mjs")).toBe(false);
  expect([...allowed].some(path => Object.hasOwn(oldIndex, path))).toBe(false);
  await expect(readPFBProviderCoreFiles(f.root, "retrom-runtime", join(f.root, "unpaired"), oldIndex))
    .rejects.toThrow("PFB_PROVIDER_CORE_INPUT_INVALID");
  const files = await readPFBProviderCoreFiles(f.root, "retrom-runtime", join(f.root, "paired"), oldIndex, allowed);
  expect(files.some(file => file.path === asset)).toBe(true);
  const completeIndex = Object.fromEntries(files.map(file => [file.path,
    {sha256: sha256(file.contents), sizeBytes: file.contents.length}]));
  expect(additionalPFBProviderCoreAssets([target], completeIndex).has(asset)).toBe(false);
  const originalPathFiles = await readPFBProviderCoreFiles(f.root, "retrom-runtime", join(f.root, "original-path"), completeIndex);
  expect(originalPathFiles.map(file => file.path)).toEqual(files.map(file => file.path));
  allowed.delete(asset);
  await expect(readPFBProviderCoreFiles(f.root, "retrom-runtime", join(f.root, "undeclared"), oldIndex, allowed))
    .rejects.toThrow("PFB_PROVIDER_CORE_INPUT_INVALID");
});
