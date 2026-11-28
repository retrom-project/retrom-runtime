// @vitest-environment node
import {mkdtemp, mkdir, readFile, readdir, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {afterEach, expect, it, vi} from "vitest";
import distribution from "../src/catsystem2/distribution.json" with {type: "json"};
import {deterministicTarGz} from "../scripts/provider-bundle.mjs";
import {sha256, validateProviderSources} from "../scripts/provider-sources.mjs";
import {parseDevReleaseOverrides} from "../scripts/dev-release-overrides.mjs";
import {assertFormalCoreSources} from "../scripts/release-source-policy.mjs";
import {stageOriginalCoreRelease, validOriginalCoreRelease, validateOriginalCoreMetadata} from "../scripts/original-core-release.mjs";
import * as sourceCatalog from "../scripts/provider-sources.mjs";
import {readPFBProviderCoreFiles} from "../scripts/pfb-provider-cores.mjs";

const roots: string[] = [];
afterEach(async () => {await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})));});

async function fixture(extra = false, layout = {browser: ["engine.mjs"], support: ["NOTICE"]}) {
  const root = await mkdtemp(join(tmpdir(), "original-core-release-"));
  roots.push(root);
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src/layout.json"), JSON.stringify(layout));
  const members: [string, Buffer][] = [...layout.browser, ...layout.support]
    .map(path => [path, Buffer.from(path === "engine.mjs" ? "export const owned = true;\n" : `Owned original fixture for ${path}\n`)]);
  const records = members.map(([path, bytes]) => ({path, size: bytes.length, sha256: sha256(bytes)}));
  members.push(["build.json", Buffer.from(JSON.stringify({format: "original-test-standalone", files: records}))]);
  if (extra) {members.push(["undeclared.mjs", Buffer.from("export const unexpected = true;\n")]);}
  const contents = new Map([["original-test.tar.gz", deterministicTarGz(members.sort(([a], [b]) => Buffer.from(a).compare(Buffer.from(b))))],
    ["original-test-LICENSE.txt", Buffer.from("Owned license fixture\n")]]);
  const repository = "https://github.com/retrom-project/original-test", tag = "v0.1.0-rc.1";
  const source = {id: "original_test", sourceKind: "original", repository, tag, commit: "a".repeat(40),
    adapterAbi: "original-test-standalone", metadataFilename: "original-test-release.json",
    metadataUrl: `${repository}/releases/download/${tag}/original-test-release.json`,
    distribution: {filename: "original-test.tar.gz", layout: "src/layout.json", manifest: "build.json", maxExpandedBytes: 1024 * 1024},
    assets: [...contents].map(([filename, bytes]) => ({filename,
      output: `${filename.endsWith(".tar.gz") ? "runtime" : "licenses"}/original_test/${filename}`,
      url: `${repository}/releases/download/${tag}/${filename}`, maxSizeBytes: 1024 * 1024,
      sizeBytes: bytes.length, sha256: sha256(bytes)}))};
  const metadata = {schemaVersion: 1, kind: "RETROM_CORE_RELEASE_V1", repository, tag,
    coreId: source.id, commit: source.commit, sourceTreeSha256: "b".repeat(64), adapterAbi: source.adapterAbi,
    version: "0.1.0-rc.1", prerelease: true, license: "MPL-2.0", sourceUrl: `${repository}/tree/${source.commit}`,
    files: source.assets.map(({filename, sizeBytes, sha256}) => ({filename, sizeBytes, sha256})),
    reproducibility: {completeBuilds: 2, wholeArchiveAndLicenseIdentical: true, tarListingSha256: "c".repeat(64)}};
  const stage = pathToFileURL(`${join(root, "stage")}/`), repositoryRoot = pathToFileURL(`${root}/`);
  const download = async (url: string) => {
    const bytes = contents.get(url.slice(url.lastIndexOf("/") + 1));
    if (!bytes) {throw new Error("UNDECLARED_DOWNLOAD");}
    return bytes;
  };
  return {root, source, metadata, stage, repositoryRoot, download, contents};
}

function catalog(source: unknown) {
  return {schemaVersion: 1, publicApiVersion: 2, packageName: "@xxxsen/retrom-runtime", upstreamReleases: [source], localAssets: []};
}

it("admits a pinned original source without weakening the published fork tag contract", async () => {
  const f = await fixture();
  expect(() => validateProviderSources(catalog(f.source))).not.toThrow();
  const {sourceKind: _, ...unmarked} = f.source;
  void _;
  expect(() => validateProviderSources(catalog(unmarked))).toThrow("PROVIDER_SOURCES_INVALID");
  const fork = {...unmarked, tag: "retrom-core-g0123456789ab-r1",
    metadataUrl: `${f.source.repository}/releases/download/retrom-core-g0123456789ab-r1/rpg-runtime-release.json`};
  fork.assets = fork.assets.map(asset => ({...asset,
    url: `${fork.repository}/releases/download/${fork.tag}/${asset.filename}`}));
  expect(() => validateProviderSources(catalog(fork))).not.toThrow();
});

it("preserves formal override rejection and stable Runtime exclusion of RC core sources", async () => {
  const f = await fixture();
  expect(() => parseDevReleaseOverrides(JSON.stringify({original_test: f.root}), [f.source], true))
    .toThrow("DEV_RELEASE_OVERRIDES_FORBIDDEN");
  expect(() => assertFormalCoreSources(catalog(f.source), {}, "v1.0.0"))
    .toThrow("STABLE_RELEASE_RC_CORE_FORBIDDEN");
  expect(() => assertFormalCoreSources(catalog(f.source), {}, "v1.0.0-rc.1")).not.toThrow();
});

it.each(["v01.0.0", "v1.0.0-rc.0", "v1.0.0-beta.1", "v1.0.0\n", "main"])("rejects original tag %j", async tag => {
  const f = await fixture();
  expect(validOriginalCoreRelease({...f.source, tag,
    metadataUrl: `${f.source.repository}/releases/download/${tag}/${f.source.metadataFilename}`})).toBe(false);
});

it("requires a complete exact source and metadata identity before reading any asset", async () => {
  const f = await fixture();
  expect(validOriginalCoreRelease({...f.source, assets: [null]})).toBe(false);
  for (const field of ["id", "repository", "adapterAbi"]) {
    expect(validOriginalCoreRelease({...f.source, [field]: [f.source.id]})).toBe(false);
  }
  expect(validOriginalCoreRelease({...f.source, distribution: {...f.source.distribution, layout: ["src/layout.json"]}})).toBe(false);
  expect(validOriginalCoreRelease({...f.source, assets: f.source.assets.map(asset => ({...asset, output: [asset.output]}))})).toBe(false);
  expect(validOriginalCoreRelease({...f.source, metadataFilename: "../outside.json"})).toBe(false);
  expect(validOriginalCoreRelease({...f.source, assets: f.source.assets.map(asset => asset.output.startsWith("licenses/")
    ? {...asset, filename: "..", output: `licenses/${f.source.id}/..`, url: `${f.source.repository}/releases/download/${f.source.tag}/..`} : asset)})).toBe(false);
  expect(validOriginalCoreRelease({...f.source, assets: f.source.assets.map(asset => ({...asset, sha256: "bad"}))})).toBe(false);
  const invalid = [{...f.metadata, kind: "RETROM_CORE_CANDIDATE_V1"}, {...f.metadata, commit: "d".repeat(40)},
    {...f.metadata, tag: "v0.1.0"}, {...f.metadata, adapterAbi: "different"}, {...f.metadata, prerelease: false},
    {...f.metadata, extra: true}, {...f.metadata, sourceUrl: `${f.source.repository}/tree/main`},
    {...f.metadata, files: [...f.metadata.files, f.metadata.files[0]]},
    {...f.metadata, files: f.metadata.files.map(file => ({...file, sha256: "d".repeat(64)}))},
    {...f.metadata, reproducibility: {...f.metadata.reproducibility, completeBuilds: 1}}];
  for (const metadata of invalid) {
    expect(() => validateOriginalCoreMetadata(f.source, metadata)).toThrow("ORIGINAL_CORE_METADATA_INVALID");
  }
  await expect(stageOriginalCoreRelease(f.source, invalid[0], () => {throw new Error("MUST_NOT_DOWNLOAD");}, f.stage))
    .rejects.toThrow("ORIGINAL_CORE_METADATA_INVALID");
});

it("expands a published archive into the actual runtime and corresponding source records", async () => {
  const f = await fixture();
  const files = await stageOriginalCoreRelease(f.source, f.metadata, f.download, f.stage, f.repositoryRoot);
  expect(files.sort()).toEqual(["licenses/original_test/distribution/NOTICE", "licenses/original_test/distribution/build.json",
    "licenses/original_test/original-test-LICENSE.txt", "runtime/original_test/engine.mjs"]);
  expect(await readFile(new URL("runtime/original_test/engine.mjs", f.stage), "utf8")).toBe("export const owned = true;\n");
  await expect(readFile(new URL("runtime/original_test/original-test.tar.gz", f.stage))).rejects.toThrow();
});

it("rejects an undeclared distribution member without publishing the earlier verified members", async () => {
  const f = await fixture(true);
  await expect(stageOriginalCoreRelease(f.source, f.metadata, f.download, f.stage, f.repositoryRoot))
    .rejects.toThrow("CORE_DISTRIBUTION_INVALID");
  await expect(readdir(f.stage)).rejects.toThrow();
});

it("rejects a corrupt later license before publishing the verified browser distribution", async () => {
  const f = await fixture();
  f.contents.set("original-test-LICENSE.txt", Buffer.from("changed license"));
  await expect(stageOriginalCoreRelease(f.source, f.metadata, f.download, f.stage, f.repositoryRoot))
    .rejects.toThrow("ORIGINAL_CORE_ASSET_INVALID");
  await expect(readdir(f.stage)).rejects.toThrow();
});

it("loads a verified override of an original published source through the real PFB reader", async () => {
  const f = await fixture(false, distribution);
  f.source.distribution.layout = "src/catsystem2/distribution.json";
  vi.spyOn(sourceCatalog, "loadProviderSources").mockResolvedValue(catalog(f.source));
  const directory = join(f.root, "candidate");
  await mkdir(directory);
  for (const [name, bytes] of f.contents) {await writeFile(join(directory, name), bytes);}
  await writeFile(join(directory, "retrom-core-candidate.json"), JSON.stringify({schemaVersion: 1,
    kind: "RETROM_CORE_CANDIDATE_V1", coreId: f.source.id, repository: f.source.repository,
    branch: "feat/original-release", commit: f.source.commit, dirty: false,
    sourceTreeSha256: "b".repeat(64), adapterAbi: f.source.adapterAbi, files: f.metadata.files}));
  await writeFile(join(f.root, "core-inputs.json"), JSON.stringify({schemaVersion: 1,
    cores: [{id: f.source.id, directory}]}));
  const paths = [...distribution.browser.map(path => `assets/${f.source.id}/${path}`),
    ...[...distribution.support, "build.json"].map(path => `licenses/${f.source.id}/distribution/${path}`),
    `licenses/${f.source.id}/original-test-LICENSE.txt`];
  const index = Object.fromEntries(paths.map(path => [path, {sha256: "c".repeat(64), sizeBytes: 1}]));
  const read = (stage: string, files = index) => readPFBProviderCoreFiles(f.root, "retrom-runtime", join(f.root, stage), files);
  const result = await read("positive");
  expect(result.map(file => file.path).sort()).toEqual(paths.sort());
  expect(result.find(file => file.path === `assets/${f.source.id}/${distribution.browser[0]}`)?.contents.toString())
    .toBe(`Owned original fixture for ${distribution.browser[0]}\n`);
  const incomplete = {...index}; delete incomplete[`assets/${f.source.id}/${distribution.browser[0]}`];
  await expect(read("missing", incomplete)).rejects.toThrow("PFB_PROVIDER_CORE_INPUT_INVALID");
  await writeFile(join(directory, "original-test-LICENSE.txt"), "tampered");
  await expect(read("tampered")).rejects.toThrow("CORE_CANDIDATE_INVALID");
});
