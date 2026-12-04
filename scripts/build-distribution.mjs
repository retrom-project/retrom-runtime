import {execFileSync} from "node:child_process";
import {lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile} from "node:fs/promises";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {buildContentAssets} from "./content-io/build-assets.mjs";
import {buildDistributionProvider} from "./distribution-provider.mjs";
import {validateComponentIndex, validateDistributionManifest, canonicalJson, jsonBytes, sha256} from "./component-index.mjs";
import {sourceTreeSha256} from "./provider-release.mjs";
import {buildRuntimeHostTool} from "./runtime-host-tool.mjs";
import {buildVersion} from "./release-version.mjs";
import {assertFormalCoreSources, assertNoDevelopmentSources} from "./release-source-policy.mjs";
import {checkDistribution} from "./check-distribution.mjs";
import {loadComponentReferenceBuild} from "./component-references.mjs";
import {loadComponentProfiles} from "./component-profiles.mjs";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const repository = "https://github.com/retrom-project/retrom-runtime";

export async function distributionInputs(root = repositoryRoot) {
  const [sources, {emulatorJsSourceCatalog: catalog}, {retromRuntimeProviderDefinition: native},
    {emulatorJsProviderDefinition: emulatorjs}, {projectProviderManifest}, {validateProviderManifest}] = await Promise.all([
    readFile(join(root, "provider-sources.json"), "utf8").then(JSON.parse),
    import(pathToFileURL(join(root, "dist/providers/emulatorjs/source-catalog.js"))),
    import(pathToFileURL(join(root, "dist/providers/retrom-runtime/catalog.js"))),
    import(pathToFileURL(join(root, "dist/providers/emulatorjs/catalog.js"))),
    import(pathToFileURL(join(root, "dist/provider/manifest.js"))),
    import(pathToFileURL(join(root, "dist/provider/contract.js"))),
  ]);
  return {sources, catalog, definitions: [emulatorjs, native], projectProviderManifest, validateProviderManifest,
    digests: {providerSourcesSha256: sha256(canonicalJson(sources)), emulatorJsSourceCatalogSha256: sha256(canonicalJson(catalog))}};
}

/** Tag publishing uses only checked-in file facts, its own sources and installed npm dependencies. */
export async function buildDistribution({root = repositoryRoot, outputRoot = join(root, "release/distribution"),
  version = buildVersion(), release = null} = {}) {
  if (process.env.RETROM_RUNTIME_DEV_RELEASE_OVERRIDES || process.env.RETROM_EMULATORJS_PROVIDER_INPUT_ROOT) {
    throw new Error("DISTRIBUTION_LOCAL_INPUT_FORBIDDEN");
  }
  const capturedSource = sourceTreeSha256(root);
  const inputs = await distributionInputs(root);
  const index = validateComponentIndex(JSON.parse(await readFile(join(root, "components/lock.json"), "utf8")));
  if (canonicalJson(index.inputs) !== canonicalJson(inputs.digests)) {throw new Error("COMPONENT_INDEX_STALE");}
  assertNoDevelopmentSources(inputs.sources, inputs.catalog);
  if (release) {assertFormalCoreSources(inputs.sources, inputs.catalog, release.tag);}
  const referenceBuild = await loadComponentReferenceBuild({repositoryRoot: root, index,
    sources: inputs.sources, catalog: inputs.catalog});
  await mkdir(dirname(outputRoot), {recursive: true});
  const temporaryRoot = await mkdtemp(join(dirname(outputRoot), ".distribution-"));
  try {
    const contentRoot = join(temporaryRoot, "content-io");
    const contentAssets = (await buildContentAssets(contentRoot)).files;
    const results = [];
    for (const definition of inputs.definitions) {
      const manifest = inputs.projectProviderManifest({...definition, providerVersion: version});
      inputs.validateProviderManifest(manifest);
      const externalFiles = index.providers.find(provider => provider.providerId === definition.providerId).files;
      const ownFiles = await collectOwnedFiles(root, definition, inputs.sources, contentRoot, contentAssets);
      ownFiles.set("component-profiles.json", await loadComponentProfiles({repositoryRoot: root, providerId: definition.providerId}));
      results.push(await buildDistributionProvider({definition: {...definition, providerVersion: version}, manifest,
        externalFiles, ownFiles, entryPoint: join(root, "src/providers", definition.providerId, "module.ts"),
        sourceTreeSha256: capturedSource, ...(definition.providerId === "emulatorjs" ? {sourceCatalog: inputs.catalog} : {})}));
    }
    const toolRoot = join(temporaryRoot, "tool");
    const tool = await buildRuntimeHostTool({repositoryRoot: root, outputRoot: toolRoot, version, sourceTreeSha256: capturedSource});
    const toolArtifact = {id: "runtime-host-tool", source: {kind: "runtime", asset: tool.archivePath.split("/").at(-1)},
      format: "tar.gz", sizeBytes: tool.sizeBytes, sha256: tool.sha256};
    const providers = results.map(result => {
      const identity = {...result.provider};
      delete identity.files;
      return {...identity, package: result.artifact,
        components: referenceBuild.profilesByProvider[identity.providerId].components.map(component => component.id)};
    });
    const descriptor = validateDistributionManifest({schemaVersion: 3, repository, sourceTreeSha256: capturedSource, release,
      tool: toolArtifact, components: referenceBuild.references, providers});
    const publishRoot = join(temporaryRoot, "publish");
    await mkdir(publishRoot);
    await writeFile(join(publishRoot, toolArtifact.source.asset), await readFile(tool.archivePath));
    for (const result of results) {await writeFile(join(publishRoot, result.artifact.source.asset), result.archiveBytes);}
    await writeFile(join(publishRoot, "runtime-inputs.json"), jsonBytes(descriptor));
    await checkDistribution({outputRoot: publishRoot});
    if (sourceTreeSha256(root) !== capturedSource) {throw new Error("RUNTIME_SOURCE_CHANGED");}
    await rm(outputRoot, {force: true, recursive: true});
    await rename(publishRoot, outputRoot);
    return descriptor;
  } finally {await rm(temporaryRoot, {force: true, recursive: true});}
}

async function collectOwnedFiles(root, definition, sources, contentRoot, contentAssets) {
  const paths = new Set(definition.targets.flatMap(target => target.assetPaths));
  const result = new Map();
  for (const asset of sources.localAssets) {
    const path = asset.output.replace(/^runtime\//u, "assets/");
    if (paths.has(path)) {result.set(path, await regularBytes(join(root, asset.source)));}
  }
  for (const asset of contentAssets) {
    if (paths.has(asset.path)) {result.set(asset.path, await regularBytes(join(contentRoot, asset.path.split("/").at(-1))));}
  }
  const documents = ["LICENSE", "THIRD_PARTY_NOTICES.md",
    ...(definition.providerId === "emulatorjs" ? ["EMULATORJS_THIRD_PARTY_NOTICES.md"] : [])];
  for (const name of documents) {result.set(`licenses/retrom-runtime/${name}`, await regularBytes(join(root, name)));}
  return result;
}
async function regularBytes(path) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) {throw new Error("DISTRIBUTION_OWN_FILE_INVALID");}
  return readFile(path);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.env.RETROM_PROVIDER_BUILD_MODE ?? "candidate";
  if (!["candidate", "release"].includes(mode)) {throw new Error("PROVIDER_BUILD_MODE_REQUIRED");}
  const version = buildVersion();
  let release = null;
  if (mode === "release") {
    const commit = execFileSync("git", ["rev-parse", "HEAD"], {cwd: repositoryRoot, encoding: "utf8"}).trim();
    if (process.env.GITHUB_REF_TYPE !== "tag" || process.env.GITHUB_REF_NAME !== `v${version}` ||
      process.env.GITHUB_SHA !== commit) {throw new Error("PROVIDER_FORMAL_RELEASE_IDENTITY_INVALID");}
    release = {repository, tag: `v${version}`, commit};
  }
  const manifest = await buildDistribution({version, release});
  console.log(`distribution: 4 deploy assets; ${manifest.components.length} core descriptors referenced; no third-party downloads`);
}
