import {originalCoreDevelopmentSource, stageOriginalCoreRelease} from "./original-core-release.mjs";
import {buildVersion} from "./release-version.mjs";
import {assertFormalCoreSources} from "./release-source-policy.mjs";
import {validEmulatorJsDevelopmentSource} from "./emulatorjs-development-forks.mjs";
import {currentInput, materializeEmulatorJsProviderInput} from "./emulatorjs-provider-input.mjs";
import {asOpenBORCandidateSource, stageOpenBORCandidate} from "./openbor-candidate.mjs";
import {stagePinnedCoreIfNeeded} from "./pinned-core-release.mjs";
import {stageCoreDevelopmentInput} from "./core-development-input.mjs";
import {stageMameCandidate} from "./mame-candidate.mjs";
import {expandJsbeebSite} from "./jsbeeb-site.mjs";
import {expandApple2Site} from "./apple2js-site.mjs";
import {expandSamCoupeSite} from "./samcoupe-site.mjs";
import {stageWebMSXRelease} from "./webmsx-release.mjs";
import {asWebMSXCandidateSource, stageWebMSXCandidate} from "./webmsx-candidate.mjs";
import {assertScummvmCandidateMode} from "./scummvm-release.mjs";
import {stageScummvmCandidate} from "./scummvm-candidate-stage.mjs";
import {asRuffleCandidateSource, stageRuffleCandidate} from "./ruffle-candidate.mjs";
import {asScummvmCandidateSource, unpackScummvmRelease} from "./scummvm-published-release.mjs";
import { unpackJ2meRelease } from "./j2me-release.mjs";
import { spawnSync } from "node:child_process";
import { access, mkdir, readFile, cp, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import { parseDevReleaseOverrides } from "./dev-release-overrides.mjs";
import { loadProviderSources, sha256 } from "./provider-sources.mjs";
import { buildCurrentProviderBuild, pinCurrentProviderRelease } from "./provider-release.mjs";
import {sourceTreeSha256} from "./provider-release.mjs";
import {buildRuntimeHostTool} from "./runtime-host-tool.mjs";
import {writeRuntimeInputs} from "./runtime-inputs.mjs";
import {assertONSCheckpointCore} from "./ons-core-abi.mjs";
import {readComponentBootstrapMetadata} from "./component-update.mjs";
import {createCachedProviderDownload} from "./provider-download-cache.mjs";
import {loadProviderDownloadPins} from "./provider-download-pins.mjs";

const root = new URL("../", import.meta.url);
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== "--components-bootstrap")) {throw new Error("PROVIDER_BUILD_ARGUMENT_INVALID");}
const componentBootstrapRoot = args.length ? args[1] : null;
const componentMetadata = componentBootstrapRoot
  ? await readComponentBootstrapMetadata(componentBootstrapRoot, fileURLToPath(root)) : null;
const capturedSource = sourceTreeSha256(fileURLToPath(root));
const requestedBuildMode = process.env.RETROM_PROVIDER_BUILD_MODE ?? "candidate";
const candidateBuild = process.env.RETROM_PFB_CANDIDATE_BUILD === "1" || requestedBuildMode === "candidate";
const formalBuild = requestedBuildMode === "release";
const providerOnly = process.env.RETROM_PROVIDER_BUILD_ONLY === "1";
if (candidateBuild === formalBuild) {throw new Error("PROVIDER_BUILD_MODE_REQUIRED");}
await rejectRetiredCandidateDeclaration(root);
const sources = await loadProviderSources(root);
const downloadCounts = {hit: 0, download: 0};
const cachedDownload = createCachedProviderDownload({cacheRoot: join(fileURLToPath(root), ".cache/provider-downloads/native"),
  readOnlyRoots: process.env.RETROM_PROVIDER_DOWNLOAD_CAS_ROOT ? [process.env.RETROM_PROVIDER_DOWNLOAD_CAS_ROOT] : [],
  pins: await loadProviderDownloadPins({repositoryRoot: fileURLToPath(root), sources, metadataBySource: componentMetadata ?? undefined}),
  download: networkDownload, onEvent: event => {downloadCounts[event.kind]++;}});
const {emulatorJsSourceCatalog} = await import("../dist/providers/emulatorjs/source-catalog.js");
const developmentInputs = sources.developmentInputs ?? [];
assertScummvmCandidateMode(developmentInputs, process.env.RETROM_PFB_CANDIDATE_BUILD === "1", formalBuild);
const devReleaseOverrides = parseDevReleaseOverrides(
  process.env.RETROM_RUNTIME_DEV_RELEASE_OVERRIDES,
  [...sources.upstreamReleases, ...developmentInputs, ...emulatorJsSourceCatalog.developmentCores ?? [],
    ...[...emulatorJsSourceCatalog.forks ?? [], ...emulatorJsSourceCatalog.developmentForks ?? []].map((fork) => ({id: fork.runtimeCore}))],
  formalBuild,
);
const candidateReleaseOutputs = new Map();
const commit = releaseCommit();
const version = buildVersion();
if (formalBuild) {
  assertFormalReleaseEnvironment(commit, version);
  assertFormalCoreSources(sources, emulatorJsSourceCatalog, process.env.GITHUB_REF_NAME);
}
const stage = componentBootstrapRoot ? pathToFileURL(`${join(componentBootstrapRoot, "stage")}/`) : new URL("../release/stage/", import.meta.url);
const output = componentBootstrapRoot ? pathToFileURL(`${componentBootstrapRoot}/`) : new URL("../release/", import.meta.url);
await rm(stage, { recursive: true, force: true });
await rm(new URL("retrom-runtime-release.json", output), {force: true});
await mkdir(stage, { recursive: true });
await cp(new URL("../dist", import.meta.url), new URL("library", stage), { recursive: true });
for (const document of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) {
  await publish(await readFile(new URL(`../${document}`, import.meta.url)), new URL(document, stage));
}
for (const release of sources.upstreamReleases) {
  const devRoot = devReleaseOverrides.get(release.id);
  if (release.sourceKind === "original") {
    if (devRoot) {
      if (process.env.RETROM_PFB_CANDIDATE_BUILD !== "1") {throw new Error("UNPUBLISHED_CORE_INPUT");}
      candidateReleaseOutputs.set(release.id,
        await stageCoreDevelopmentInput(originalCoreDevelopmentSource(release), devRoot, stage, root));
    } else {
      const metadata = JSON.parse(new TextDecoder().decode(await download(release.metadataUrl, 65536)));
      candidateReleaseOutputs.set(release.id,
        await stageOriginalCoreRelease(release, metadata, download, stage, root));
    }
    continue;
  }
  if (release.id === "mame" && devRoot) {
    if (process.env.RETROM_PFB_CANDIDATE_BUILD !== "1") {throw new Error("UNPUBLISHED_CORE_INPUT");}
    candidateReleaseOutputs.set(release.id, await stageMameCandidate(release, devRoot, stage));
    continue;
  }
  if (release.id === "openbor" && devRoot) {
    assertScummvmCandidateMode([release], process.env.RETROM_PFB_CANDIDATE_BUILD === "1", formalBuild);
    await stageOpenBORCandidate(asOpenBORCandidateSource(release), devRoot, stage);
    continue;
  }
  if (release.id === "webmsx" && devRoot) {
    assertScummvmCandidateMode([release], process.env.RETROM_PFB_CANDIDATE_BUILD === "1", formalBuild);
    await stageWebMSXCandidate(asWebMSXCandidateSource(release), devRoot, stage);
    continue;
  }
  if (release.id === "ruffle" && devRoot) {
    assertScummvmCandidateMode([release], process.env.RETROM_PFB_CANDIDATE_BUILD === "1", formalBuild);
    await stageRuffleCandidate(asRuffleCandidateSource(release), devRoot, stage);
    continue;
  }
  if (release.id === "scummvm" && devRoot) {
    assertScummvmCandidateMode([release], process.env.RETROM_PFB_CANDIDATE_BUILD === "1", formalBuild);
    await stageScummvmCandidate(asScummvmCandidateSource(release), devRoot, root, stage);
    continue;
  }
  if (["np2kai", "px68k", "gbe_plus"].includes(release.id) && devRoot) {
    assertScummvmCandidateMode([release], process.env.RETROM_PFB_CANDIDATE_BUILD === "1", formalBuild);
    await stageCoreDevelopmentInput({id: release.id, repository: release.repository,
      upstreamCommit: release.upstreamCommit, adapterAbi: release.adapterAbi,
      assets: release.assets.map(({filename, output, maxSizeBytes}) => ({filename, output, maxSizeBytes}))}, devRoot, stage);
    continue;
  }
  let archiveAssets;
  if (!devRoot) {
    const metadata = await download(release.metadataUrl, 65536);
    const descriptor = JSON.parse(new TextDecoder().decode(metadata));
    if (await stagePinnedCoreIfNeeded(release, descriptor, download, stage)) {
      continue;
    }
    if (release.id === "webmsx") {
      await stageWebMSXRelease(release, descriptor, download, stage);
      continue;
    }
    if (release.archive) {
      const bytes = await download(`${release.repository}/releases/download/${release.tag}/${release.archive.filename}`,
        release.archive.sizeBytes);
      archiveAssets = release.id === "scummvm"
        ? unpackScummvmRelease(release, descriptor, bytes, JSON.parse(await readFile(new URL(release.archive.layout, root), "utf8")))
        : unpackJ2meRelease(release, descriptor, bytes);
    } else {validateUpstreamMetadata(release, descriptor);}
  }
  for (const asset of release.assets) {
    const contents = devRoot
      ? await readDevAsset(join(devRoot, asset.filename), asset.maxSizeBytes)
      : archiveAssets?.get(asset.filename) ?? await download(asset.url, asset.maxSizeBytes);
    await publish(contents, new URL(asset.output, stage));
  }
}
for (const asset of sources.localAssets) {
  await publish(await readFile(new URL(asset.source, root)), new URL(asset.output, stage));
}
const developmentOutputs = [];
for (const input of developmentInputs) {
  if (validEmulatorJsDevelopmentSource(input)) {continue;}
  developmentOutputs.push(...await (input.id === "openbor"
    ? stageOpenBORCandidate(input, devReleaseOverrides.get(input.id), stage) : input.id === "webmsx"
    ? stageWebMSXCandidate(input, devReleaseOverrides.get(input.id), stage)
    : input.id === "ruffle"
    ? stageRuffleCandidate(input, devReleaseOverrides.get(input.id), stage)
    : input.id === "scummvm"
    ? stageScummvmCandidate(input, devReleaseOverrides.get(input.id), root, stage)
    : stageCoreDevelopmentInput(input, devReleaseOverrides.get(input.id), stage)));
}
if ([...sources.upstreamReleases, ...developmentInputs].some((source) => source.id === "jsbeeb")) {
  await expandJsbeebSite(fileURLToPath(stage));
}
if ([...sources.upstreamReleases, ...developmentInputs].some((source) => source.id === "apple2js")) {
  await expandApple2Site(fileURLToPath(stage));
}
if ([...sources.upstreamReleases, ...developmentInputs].some((source) => source.id === "samcoupeweb")) {
  await expandSamCoupeSite(fileURLToPath(stage));
}
if (developmentInputs.some(validEmulatorJsDevelopmentSource)) {await materializeEmulatorJsProviderInput(await currentInput());}
assertONSCheckpointCore(await readFile(new URL("runtime/ons/onsyuri.js", stage)),
  await readFile(new URL("runtime/ons/onsyuri.wasm", stage)));
if (componentBootstrapRoot) {
  const provider = await buildCurrentProviderBuild({stageRoot: fileURLToPath(stage),
    outputRoot: join(componentBootstrapRoot, "providers"), sourceTreeSha256: capturedSource, componentUpdateBootstrap: true});
  await verifyBuiltProvider(provider);
  if (sourceTreeSha256(fileURLToPath(root)) !== capturedSource) {throw new Error("RUNTIME_SOURCE_CHANGED");}
  console.log("component-update-bootstrap: verified temporary Providers; no deploy descriptor emitted");
} else {
  const records = await collectRecords(sources, stage, developmentOutputs, candidateReleaseOutputs);
  const hostTool = await buildRuntimeHostTool({repositoryRoot: fileURLToPath(root), outputRoot: fileURLToPath(output),
    version, sourceTreeSha256: capturedSource});
  records.push({path: basename(hostTool.archivePath), filename: basename(hostTool.archivePath),
    sizeBytes: hostTool.sizeBytes, sha256: hostTool.sha256});
  const provider = await buildCurrentProviderBuild({
    stageRoot: fileURLToPath(stage),
    sourceTreeSha256: capturedSource,
  });
  await verifyBuiltProvider(provider);
  if (sourceTreeSha256(fileURLToPath(root)) !== capturedSource) {throw new Error("RUNTIME_SOURCE_CHANGED");}
  await writeRuntimeInputs({outputRoot: fileURLToPath(output), sourceTreeSha256: provider.metadata.sourceTreeSha256,
    release: formalBuild ? {repository: "https://github.com/retrom-project/retrom-runtime", tag: `v${version}`, commit} : null,
    tool: hostTool, providers: Object.values(provider.providers)});
  if (formalBuild) {
    assertFormalReleaseEnvironment(commit, version);
    const metadata = {
      schemaVersion: 1,
      repository: "https://github.com/retrom-project/retrom-runtime",
      tag: `v${version}`,
      commit,
      version: version,
      publicApiVersion: sources.publicApiVersion,
      files: records,
    };
    await writeFile(new URL("retrom-runtime-release.json", output), `${JSON.stringify(metadata, null, 2)}\n`);
    await pinCurrentProviderRelease({release: {
      commit, repository: "https://github.com/retrom-project/retrom-runtime", tag: `v${version}`,
    }});
  }

  if (!providerOnly) {
    console.log("release: provider chunks ready");
  }
}
console.log(`provider-download-cache: ${downloadCounts.hit} hits, ${downloadCounts.download} downloads`);

function assertFormalReleaseEnvironment(commit, version) {
  if (process.env.GITHUB_REF_TYPE !== "tag" || process.env.GITHUB_REF_NAME !== `v${version}` ||
    process.env.GITHUB_SHA !== commit) {throw new Error("PROVIDER_FORMAL_RELEASE_IDENTITY_INVALID");}
}

async function verifyBuiltProvider(provider) {
  const retrom = provider.metadata.providers.find((entry) => entry.providerId === "retrom-runtime");
  const emulatorjs = provider.metadata.providers.find((entry) => entry.providerId === "emulatorjs");
  if (retrom?.providerVersion !== version ||
    emulatorjs?.providerVersion !== version) {
    throw new Error("PROVIDER_RELEASE_INVALID");
  }
}

function releaseCommit() {
  const configured = process.env.GITHUB_SHA ?? process.env.RPG_RUNTIME_RELEASE_COMMIT;
  if (configured && /^[0-9a-f]{40}$/u.test(configured)) {return configured;}
  const result = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
  const value = result.stdout?.trim();
  if (result.status !== 0 || !/^[0-9a-f]{40}$/u.test(value)) {throw new Error("RELEASE_COMMIT_UNAVAILABLE");}
  return value;
}

async function download(url, maximum) {
  if (componentMetadata?.has(url)) {
    const contents = componentMetadata.get(url);
    if (!contents.length || contents.length > maximum) {throw new Error(`DOWNLOAD_SIZE_INVALID:${url}`);}
    return contents;
  }
  if (componentMetadata && sources.upstreamReleases.some(release => release.metadataUrl === url)) {
    throw new Error("COMPONENT_UPDATE_BOOTSTRAP_METADATA_MISSING");
  }
  return cachedDownload(url, maximum);
}

async function networkDownload(url, maximum) {
  const response = await fetch(url, { redirect: "follow", headers: { "User-Agent": "retrom-runtime-release" } });
  if (!response.ok || !response.url.startsWith("https://")) {throw new Error(`DOWNLOAD_FAILED:${url}`);}
  const contents = new Uint8Array(await response.arrayBuffer());
  if (!contents.length || contents.length > maximum) {throw new Error(`DOWNLOAD_SIZE_INVALID:${url}`);}
  return contents;
}

async function readDevAsset(path, maximum) {
  const contents = await readFile(path);
  if (!contents.length || contents.length > maximum) {throw new Error(`DEV_ASSET_SIZE_INVALID:${path}`);}
  return contents;
}

function validateUpstreamMetadata(release, metadata) {
  if (metadata?.repository !== release.repository || metadata.tag !== release.tag ||
    metadata.commit !== release.commit || metadata.adapterAbi !== release.adapterAbi) {
    throw new Error(`UPSTREAM_METADATA_INVALID:${release.id}`);
  }
}

async function publish(contents, target) {
  await mkdir(new URL(".", target), { recursive: true });
  await writeFile(target, contents);
}

async function collectRecords(value, directory, developmentOutputs, candidateReleaseOutputs) {
  const paths = ["LICENSE", "THIRD_PARTY_NOTICES.md", "library/index.js", "library/index.d.ts",
    ...value.localAssets.map((asset) => asset.output), ...developmentOutputs,
    ...value.upstreamReleases.flatMap((release) => candidateReleaseOutputs.get(release.id) ?? release.assets.map((asset) => asset.output))].sort();
  return Promise.all(paths.map(async (path) => {
    const contents = await readFile(new URL(path, directory));
    return { path, filename: basename(path), sizeBytes: contents.length, sha256: sha256(contents) };
  }));
}

async function rejectRetiredCandidateDeclaration(base) {
  try {
    await access(new URL("candidate/runtime-candidate.json", base));
  } catch (error) {
    if (error?.code === "ENOENT") {return;}
    throw error;
  }
  throw new Error("PROVIDER_TARGET_DECLARATION_REQUIRED");
}
