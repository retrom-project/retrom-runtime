import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtemp, mkdir, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {loadProviderDownloadPins} from "./provider-download-pins.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const source = {repository: "https://github.com/example/core", tag: "retrom-core-1.0-r1", commit: "a".repeat(40)};
const url = name => `${source.repository}/releases/download/${source.tag}/${name}`;

async function fixture(run) {
  const repositoryRoot = await mkdtemp(join(tmpdir(), "provider-download-pins-"));
  const bytes = Buffer.from("core"), expected = {sizeBytes: bytes.length, sha256: sha256(bytes)};
  const metadata = Buffer.from(JSON.stringify({schemaVersion: 1, ...source, assets: [
    {filename: "core.wasm", sizeBytes: bytes.length, observedSha256: expected.sha256},
  ]}));
  const reference = {id: "native-example", version: source.tag, descriptor: {format: "retrom-release-assets-v1",
    source: {kind: "github-release", ...source, asset: "rpg-runtime-release.json"},
    sizeBytes: metadata.length, sha256: sha256(metadata)}};
  await mkdir(join(repositoryRoot, "components/metadata"), {recursive: true});
  const metadataFile = join(repositoryRoot, "components/metadata", `${sha256(metadata)}.json`);
  await writeFile(metadataFile, metadata);
  await writeFile(join(repositoryRoot, "components/refs.json"), JSON.stringify({schemaVersion: 1, components: [reference]}));
  const sources = {upstreamReleases: [{id: "example", ...source, metadataUrl: url("rpg-runtime-release.json"), assets: [{filename: "core.wasm", url: url("core.wasm")}]}]};
  try {await run({repositoryRoot, sources, reference, expected, metadataFile});}
  finally {await rm(repositoryRoot, {recursive: true, force: true});}
}

test("native cache pins come from authenticated core JSON without reading the component lock", async () => fixture(async f => {
  const pins = await loadProviderDownloadPins(f);
  assert.deepEqual(pins.get(url("core.wasm")), f.expected);
  assert.deepEqual(pins.get(url("rpg-runtime-release.json")), {
    sizeBytes: f.reference.descriptor.sizeBytes, sha256: f.reference.descriptor.sha256,
  });
}));

test("explicit new source pins work before the new core metadata is captured", async () => fixture(async f => {
  const next = {sha256: "b".repeat(64), sizeBytes: 123};
  f.sources.upstreamReleases[0].tag = "retrom-core-1.0-r2";
  f.sources.upstreamReleases[0].metadataUrl = "https://github.com/example/core/releases/download/retrom-core-1.0-r2/report.json";
  f.sources.upstreamReleases[0].assets = [{filename: "new.wasm", url: "https://github.com/example/core/releases/download/retrom-core-1.0-r2/new.wasm", ...next}];
  const pins = await loadProviderDownloadPins(f);
  assert.deepEqual(pins.get(f.sources.upstreamReleases[0].assets[0].url), next);
  assert.equal(pins.has(url("core.wasm")), false);
}));

test("bootstrap metadata can pin the new release before its snapshots or file lock exist", async () => fixture(async f => {
  const release = f.sources.upstreamReleases[0], tag = "retrom-core-1.0-r2";
  const prefix = `${source.repository}/releases/download/${tag}`;
  Object.assign(release, {tag, metadataUrl: `${prefix}/rpg-runtime-release.json`, assets: [{filename: "core.wasm", url: `${prefix}/core.wasm`} ]});
  const expected = {sizeBytes: 9, sha256: "b".repeat(64)};
  const metadata = Buffer.from(JSON.stringify({schemaVersion: 1, ...source, tag, assets: [
    {filename: "core.wasm", observedSha256: expected.sha256, sizeBytes: expected.sizeBytes},
  ]}));
  const pins = await loadProviderDownloadPins({...f, metadataBySource: new Map([[release.metadataUrl, metadata]])});
  assert.deepEqual(pins.get(`${prefix}/core.wasm`), expected);
  assert.deepEqual(pins.get(release.metadataUrl), {sizeBytes: metadata.length, sha256: sha256(metadata)});
}));

test("supplied bootstrap metadata must still match the current immutable source identity", async () => fixture(async f => {
  const metadata = Buffer.from(JSON.stringify({schemaVersion: 1, ...source, commit: "b".repeat(40), assets: []}));
  await assert.rejects(loadProviderDownloadPins({...f, metadataBySource: new Map([[url("rpg-runtime-release.json"), metadata]])}),
    /COMPONENT_METADATA_IDENTITY/u);
}));

test("corrupt original core metadata cannot supply download cache pins", async () => fixture(async f => {
  await writeFile(f.metadataFile, "tampered");
  await assert.rejects(loadProviderDownloadPins(f), /COMPONENT_METADATA_MISMATCH/u);
}));

test("declared asset pins and authenticated metadata may not disagree", async () => fixture(async f => {
  Object.assign(f.sources.upstreamReleases[0].assets[0], {sha256: "b".repeat(64), sizeBytes: f.expected.sizeBytes});
  await assert.rejects(loadProviderDownloadPins(f), /PROVIDER_DOWNLOAD_PIN_CONFLICT/u);
}));
