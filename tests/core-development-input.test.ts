import {mkdtemp, mkdir, readFile, writeFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {afterEach, expect, it} from "vitest";
import {stageCoreDevelopmentInput, validCoreDevelopmentInput} from "../scripts/core-development-input.mjs";
import {sha256} from "../scripts/provider-sources.mjs";
import {deterministicTarGz} from "../scripts/provider-bundle.mjs";
const roots: string[] = [];
afterEach(async () => {await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})));});
const source = {id: "px68k", repository: "https://github.com/retrom-project/px68k-libretro",
  upstreamCommit: "a".repeat(40), adapterAbi: "px68k-host-v1", assets: [
    {filename: "core.wasm", output: "runtime/px68k/core.wasm", maxSizeBytes: 32},
    {filename: "LICENSES.txt", output: "licenses/px68k/LICENSES.txt", maxSizeBytes: 32},
  ]};
it("requires bounded assets and retained licenses without invented release tags", () => {
  expect(validCoreDevelopmentInput(source)).toBe(true);
  expect(validCoreDevelopmentInput({...source, tag: "candidate"})).toBe(false);
  expect(validCoreDevelopmentInput({...source, assets: source.assets.slice(0, 1)})).toBe(false);
  expect(validCoreDevelopmentInput({...source, assets: [source.assets[0], {...source.assets[1], output: "licenses/px68k/../LICENSES.txt"}]})).toBe(false);
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "px68k-source-")); roots.push(root);
  const input = join(root, "input"), stage = pathToFileURL(join(root, "stage") + "/");
  await mkdir(input);
  const bytes = Buffer.from("fixture");
  for (const asset of source.assets) {await writeFile(join(input, asset.filename), bytes);}
  const descriptor = {schemaVersion: 1, kind: "RETROM_CORE_CANDIDATE_V1", coreId: "px68k", repository: source.repository,
    branch: "feat/px68k", commit: "b".repeat(40), dirty: true, sourceTreeSha256: "c".repeat(64), adapterAbi: source.adapterAbi,
    files: source.assets.map(asset => ({filename: asset.filename, sizeBytes: bytes.length, sha256: sha256(bytes)}))};
  await writeFile(join(input, "retrom-core-candidate.json"), JSON.stringify(descriptor));
  return {input, stage, descriptor};
}
it("stages only descriptor-verified bytes", async () => {
  const f = await fixture();
  expect(await stageCoreDevelopmentInput(source, f.input, f.stage)).toEqual(source.assets.map(asset => asset.output));
});
it.each(["digest", "extra", "abi"])("rejects %s mismatches before a candidate can be packaged", async problem => {
  const f = await fixture();
  if (problem === "digest") {await writeFile(join(f.input, "core.wasm"), "corrupt");}
  if (problem === "extra") {await writeFile(join(f.input, "undeclared"), "extra");}
  if (problem === "abi") {
    await writeFile(join(f.input, "retrom-core-candidate.json"), JSON.stringify({...f.descriptor, adapterAbi: "wrong"}));
  }
  await expect(stageCoreDevelopmentInput(source, f.input, f.stage)).rejects.toThrow("CORE_CANDIDATE_INVALID");
});

it("admits a bounded family package while rejecting a thirteenth asset and duplicate identities", () => {
  const assets = [...source.assets, ...Array.from({length: 10}, (_, i) => ({
    filename: `family-${i}.wasm`, output: `runtime/px68k/family-${i}.wasm`, maxSizeBytes: 32,
  }))];
  expect(validCoreDevelopmentInput({...source, assets})).toBe(true);
  expect(validCoreDevelopmentInput({...source, assets: [...assets, {...assets[2], filename: "extra.wasm", output: "runtime/px68k/extra.wasm"}]})).toBe(false);
  expect(validCoreDevelopmentInput({...source, assets: [source.assets[0], source.assets[1], source.assets[0]]})).toBe(false);
});

async function distributionFixture(change?: "digest" | "extra" | "missing") {
  const {input, stage, descriptor} = await fixture();
  const files: [string, Buffer][] = [
    ["fonts/abc.ttf", Buffer.from("font")], ["source/core.mjs", Buffer.from("import './util.mjs'")],
    ["source/util.mjs", Buffer.from("export default 1")], ["LICENSE", Buffer.from("fixture")],
    ["vendor/source.tar.gz", Buffer.from("corresponding source")],
  ];
  const manifest = files.map(([path, bytes]) => ({path, size: bytes.length, sha256: sha256(bytes)}));
  if (change === "digest") {manifest[0].sha256 = "0".repeat(64);}
  if (change === "extra") {files.push(["extra.mjs", Buffer.from("unexpected file")]);}
  if (change === "missing") {files.pop();}
  files.push(["build.json", Buffer.from(JSON.stringify({format: source.adapterAbi, files: manifest}))]);
  const archive = deterministicTarGz(files.sort(([left], [right]) => Buffer.from(left).compare(Buffer.from(right))));
  const layout = {browser: ["fonts/abc.ttf", "source/core.mjs", "source/util.mjs"],
    support: ["LICENSE", "vendor/source.tar.gz"]};
  const repositoryRoot = new URL("../", stage);
  await mkdir(new URL("src/", repositoryRoot));
  await writeFile(new URL("src/browser-layout.json", repositoryRoot), JSON.stringify(layout));
  await rm(join(input, "core.wasm"));
  await writeFile(join(input, "distribution.tar.gz"), archive);
  await writeFile(join(input, "retrom-core-candidate.json"), JSON.stringify({...descriptor,
    files: [descriptor.files[1], {filename: "distribution.tar.gz", sizeBytes: archive.length, sha256: sha256(archive)}],
  }));
  return {input, stage, repositoryRoot, source: {id: source.id, repository: source.repository,
    adapterAbi: source.adapterAbi, assets: [source.assets[1], {filename: "distribution.tar.gz",
      output: "runtime/px68k/distribution.tar.gz", maxSizeBytes: 65536}],
    distribution: {filename: "distribution.tar.gz", layout: "src/browser-layout.json", manifest: "build.json", maxExpandedBytes: 65536},
  }};
}

it("stages an unpublished ESM distribution with preserved relative paths and license files", async () => {
  const f = await distributionFixture();
  expect(validCoreDevelopmentInput(f.source)).toBe(true);
  const staged = await stageCoreDevelopmentInput(f.source, f.input, f.stage, f.repositoryRoot);
  expect(staged).toEqual([
    "licenses/px68k/LICENSES.txt", "runtime/px68k/fonts/abc.ttf", "runtime/px68k/source/core.mjs",
    "runtime/px68k/source/util.mjs", "licenses/px68k/distribution/LICENSE",
    "licenses/px68k/distribution/vendor/source.tar.gz", "licenses/px68k/distribution/build.json",
  ]);
  expect(await readFile(new URL("runtime/px68k/source/core.mjs", f.stage), "utf8")).toBe("import './util.mjs'");
  await expect(readFile(new URL("runtime/px68k/distribution.tar.gz", f.stage))).rejects.toThrow();
});

it.each(["digest", "extra", "missing"] as const)("rejects a distribution with a %s member before staging any bytes", async problem => {
  const f = await distributionFixture(problem);
  await expect(stageCoreDevelopmentInput(f.source, f.input, f.stage, f.repositoryRoot)).rejects.toThrow("CORE_DISTRIBUTION_INVALID");
  await expect(readFile(new URL("licenses/px68k/LICENSES.txt", f.stage))).rejects.toThrow();
});
