import {spawnSync} from "node:child_process";
import {lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile} from "node:fs/promises";
import {dirname, isAbsolute, join, resolve} from "node:path";

import {buildDistribution, distributionInputs} from "./build-distribution.mjs";
import {checkDistribution} from "./check-distribution.mjs";
import {canonicalJson, compareUtf8, jsonBytes, sha256, validateComponentIndex} from "./component-index.mjs";
import {buildComponentReferences, captureComponentMetadata, loadComponentReferenceBuild} from "./component-references.mjs";
import {buildEmulatorJsComponentInventory} from "./emulatorjs-component-index.mjs";
import {checkEmulatorJsProviderInput, currentInput, materializeEmulatorJsProviderInput} from "./emulatorjs-provider-input.mjs";
import {buildNativeComponentInventory} from "./native-component-index.mjs";
import {buildCurrentProviderBuild, checkCurrentProviderBuild, sourceTreeSha256} from "./provider-release.mjs";
import {assertNoDevelopmentSources} from "./release-source-policy.mjs";

/** Only explicit dependency maintenance may construct a temporary Provider without profiles. */
export function assertComponentUpdateEnvironment(environment = process.env) {
  if (environment.GITHUB_REF_TYPE === "tag" || environment.RETROM_PROVIDER_BUILD_MODE === "release" ||
    environment.RETROM_PFB_CANDIDATE_BUILD === "1" || environment.RETROM_RUNTIME_DEV_RELEASE_OVERRIDES ||
    environment.RETROM_EMULATORJS_PROVIDER_INPUT_ROOT) {throw new Error("COMPONENT_UPDATE_MODE_FORBIDDEN");}
}

/** Capture only from fully verified materialized Provider bytes, including all external licenses. */
export async function captureComponentIndex({repositoryRoot, inputs, stageRoot, inputRoot, roots}) {
  const native = await buildNativeComponentInventory({repositoryRoot, stageRoot, bundleRoot: roots["retrom-runtime"]});
  const emulatorjs = await buildEmulatorJsComponentInventory({repositoryRoot, inputRoot,
    bundleRoot: roots.emulatorjs, catalog: inputs.catalog});
  return validateComponentIndex({schemaVersion: 1, inputs: inputs.digests,
    artifacts: [...native.artifacts, ...emulatorjs.artifacts].sort((a, b) => compareUtf8(a.id, b.id)),
    providers: [{providerId: "emulatorjs", files: emulatorjs.files}, {providerId: "retrom-runtime", files: native.files}]});
}

/** Refresh facts transactionally; strict final builds use the newly activated facts and source identity. */
export async function updateComponentDependencies({repositoryRoot: root, operations = {}}) {
  assertComponentUpdateEnvironment();
  if (!isAbsolute(root)) {throw new Error("COMPONENT_UPDATE_ROOT_INVALID");}
  const io = {...defaultOperations(root), ...operations};
  const inputs = await io.inputs(root);
  assertNoDevelopmentSources(inputs.sources, inputs.catalog);
  const capturedSource = sourceTreeSha256(root);
  await mkdir(join(root, ".cache"), {recursive: true});
  const temporaryRoot = await mkdtemp(join(root, ".cache/component-update-"));
  const swaps = [];
  let retainRecovery = false;
  try {
    // Changed JSON is downloaded once. Both staging readers reuse this authenticated byte snapshot.
    const metadataBySource = await captureComponentMetadata({repositoryRoot: root, ...inputs, download: io.download});
    await writeBootstrapMetadata(temporaryRoot, metadataBySource);
    const materialized = await io.materialize({temporaryRoot, inputs, metadataBySource});
    if (sourceTreeSha256(root) !== capturedSource) {throw new Error("RUNTIME_SOURCE_CHANGED");}
    const index = await captureComponentIndex({repositoryRoot: root, inputs, ...materialized});
    const referenceBuild = buildComponentReferences({index, ...inputs, metadataBySource});
    await writeFacts(temporaryRoot, index, referenceBuild.references, metadataBySource);
    await loadComponentReferenceBuild({repositoryRoot: temporaryRoot, index, ...inputs});

    // All generated facts become visible together. Keep the old directory until every final gate passes.
    await swapDirectory(join(temporaryRoot, "components"), join(root, "components"), "components");
    const sourceTree = sourceTreeSha256(root);
    const outputRoot = join(temporaryRoot, "final-providers");
    const final = await io.rebuild({...materialized, outputRoot, sourceTree});
    const roots = providerRoots(final);
    const finalIndex = await captureComponentIndex({repositoryRoot: root, inputs, ...materialized, roots});
    if (canonicalJson(index) !== canonicalJson(finalIndex)) {throw new Error("COMPONENT_INDEX_MATERIALIZATION_MISMATCH");}
    await verifyFinalProfiles(roots, referenceBuild.profilesByProvider, sourceTree);
    if (final.metadata.sourceTreeSha256 !== sourceTree || sourceTreeSha256(root) !== sourceTree) {throw new Error("RUNTIME_SOURCE_CHANGED");}
    const distributionRoot = join(temporaryRoot, "distribution");
    const manifest = await io.buildDistribution({root, outputRoot: distributionRoot});
    await io.checkDistribution({outputRoot: distributionRoot, materializedRoots: roots});
    if (manifest.sourceTreeSha256 !== sourceTree || sourceTreeSha256(root) !== sourceTree) {throw new Error("RUNTIME_SOURCE_CHANGED");}

    await swapDirectory(final.outputRoot, join(root, "release/providers"), "providers");
    await swapDirectory(materialized.stageRoot, join(root, "release/stage"), "stage");
    await swapDirectory(distributionRoot, join(root, "release/distribution"), "distribution");
    return {index, references: referenceBuild.references, sourceTreeSha256: sourceTree};
  } catch (cause) {
    try {
      for (const swap of swaps.reverse()) {
        await rm(swap.target, {recursive: true, force: true});
        if (swap.previous) {await rename(swap.previous, swap.target);}
      }
    } catch (rollbackError) {
      retainRecovery = true;
      throw new AggregateError([cause, rollbackError], `COMPONENT_UPDATE_RECOVERY_REQUIRED:${temporaryRoot}`);
    }
    throw cause;
  } finally {
    if (!retainRecovery) {await rm(temporaryRoot, {recursive: true, force: true});}
  }

  async function swapDirectory(staged, target, name) {
    if (!isAbsolute(staged) || !resolve(staged).startsWith(`${temporaryRoot}/`)) {throw new Error("COMPONENT_UPDATE_OUTPUT_INVALID");}
    await mkdir(dirname(target), {recursive: true});
    let previous = join(temporaryRoot, `previous-${name}`);
    try {await rename(target, previous);}
    catch (error) {if (error.code !== "ENOENT") {throw error;} previous = null;}
    // Record the move before installing: a failed rename must retain/restore its backup too.
    swaps.push({target, previous});
    await rename(staged, target);
  }
}

function defaultOperations(root) {
  return {inputs: () => distributionInputs(root), buildDistribution, checkDistribution,
    materialize: async ({temporaryRoot, metadataBySource}) => {
      const emulator = await currentInput();
      const fetchBytes = (url, maximum) => metadataBySource.has(url) ? metadataBySource.get(url) : emulator.fetchBytes(url, maximum);
      await materializeEmulatorJsProviderInput({...emulator, fetchBytes});
      await checkEmulatorJsProviderInput(emulator);
      const bootstrap = join(temporaryRoot, "bootstrap");
      run(root, ["scripts/build-release.mjs", "--components-bootstrap", bootstrap]);
      const metadata = JSON.parse(await readFile(join(bootstrap, "providers/provider-build.json"), "utf8"));
      const build = {metadata, outputRoot: join(bootstrap, "providers")};
      return {...build, roots: providerRoots(build), stageRoot: join(bootstrap, "stage"), inputRoot: emulator.outputRoot};
    },
    rebuild: async ({stageRoot, inputRoot, outputRoot, sourceTree}) => {
      const build = await buildCurrentProviderBuild({stageRoot, outputRoot, emulatorJsSourceRoot: inputRoot, sourceTreeSha256: sourceTree});
      await checkCurrentProviderBuild({outputRoot});
      return build;
    }};
}

function run(root, args) {
  const result = spawnSync(process.execPath, args, {cwd: root, env: process.env, stdio: "inherit"});
  if (result.status !== 0) {throw new Error("COMPONENT_UPDATE_MATERIALIZATION_FAILED");}
}
function providerRoots(build) {
  return Object.fromEntries(build.metadata.providers.map(provider => [provider.providerId, join(build.outputRoot, provider.bundleDirectory)]));
}
async function verifyFinalProfiles(roots, profiles, sourceTree) {
  for (const [providerId, root] of Object.entries(roots)) {
    const bytes = await readFile(join(root, "component-profiles.json"));
    if (!bytes.equals(jsonBytes(profiles[providerId]))) {throw new Error("COMPONENT_UPDATE_PROFILE_MISMATCH");}
    const provenance = JSON.parse(await readFile(join(root, "provenance.json"), "utf8"));
    if (provenance.runtimeSourceTreeSha256 !== sourceTree) {throw new Error("RUNTIME_SOURCE_CHANGED");}
  }
}
async function writeFacts(root, index, references, metadataBySource) {
  await mkdir(join(root, "components/metadata"), {recursive: true});
  await writeFile(join(root, "components/lock.json"), jsonBytes(index));
  await writeFile(join(root, "components/refs.json"), jsonBytes({schemaVersion: 1, components: references}));
  for (const reference of references) {
    const descriptor = reference.descriptor;
    await writeFile(join(root, "components/metadata", `${descriptor.sha256}.json`), metadataBySource.get(location(descriptor.source)));
  }
}
async function writeBootstrapMetadata(temporaryRoot, metadata) {
  await mkdir(join(temporaryRoot, "metadata"));
  const records = [];
  for (const [url, bytes] of metadata) {
    const digest = sha256(bytes);
    await writeFile(join(temporaryRoot, "metadata", `${digest}.json`), bytes);
    records.push({url, sizeBytes: bytes.length, sha256: digest});
  }
  await writeFile(join(temporaryRoot, "metadata.json"), jsonBytes(records));
}

/** Private bootstrap IPC: only the parent maintenance command creates this verified JSON snapshot. */
export async function readComponentBootstrapMetadata(bootstrapRoot, repositoryRoot) {
  assertComponentUpdateEnvironment();
  const transactionRoot = dirname(bootstrapRoot);
  if (!isAbsolute(bootstrapRoot) || !/^component-update-[A-Za-z0-9]+$/u.test(transactionRoot.split("/").at(-1)) ||
    dirname(transactionRoot) !== join(repositoryRoot, ".cache") || bootstrapRoot !== join(transactionRoot, "bootstrap")) {
    throw new Error("COMPONENT_UPDATE_BOOTSTRAP_INVALID");
  }
  const records = JSON.parse(await readFile(join(transactionRoot, "metadata.json"), "utf8")), metadata = new Map();
  if (!Array.isArray(records) || !records.length) {throw new Error("COMPONENT_UPDATE_BOOTSTRAP_INVALID");}
  for (const record of records) {
    if (typeof record.url !== "string" || !record.url.startsWith("https://github.com/") || metadata.has(record.url) ||
      !/^[a-f0-9]{64}$/u.test(record.sha256) || !Number.isSafeInteger(record.sizeBytes) || record.sizeBytes < 1 ||
      record.sizeBytes > 4 * 1024 * 1024) {throw new Error("COMPONENT_UPDATE_BOOTSTRAP_INVALID");}
    const path = join(transactionRoot, "metadata", `${record.sha256}.json`), info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== record.sizeBytes) {throw new Error("COMPONENT_UPDATE_BOOTSTRAP_INVALID");}
    const bytes = await readFile(path);
    if (sha256(bytes) !== record.sha256) {throw new Error("COMPONENT_UPDATE_BOOTSTRAP_INVALID");}
    metadata.set(record.url, bytes);
  }
  return metadata;
}
function location(source) {return `${source.repository}/releases/download/${encodeURIComponent(source.tag)}/${encodeURIComponent(source.asset)}`;}
