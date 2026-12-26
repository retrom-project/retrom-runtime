import {createHash} from "node:crypto";
import {lstat, readFile} from "node:fs/promises";
import {dirname, isAbsolute, join} from "node:path";
import {pathToFileURL} from "node:url";
import {emulatorJsSourceCatalog} from "../src/providers/emulatorjs/source-catalog.ts";
import {developmentForkFiles, developmentForkSource, stageDevelopmentForks} from "./emulatorjs-development-forks.mjs";
import {loadProviderSources} from "./provider-sources.mjs";
import {stageCoreDevelopmentInput, validCoreDevelopmentInput} from "./core-development-input.mjs";
import {originalCoreDevelopmentSource} from "./original-core-release.mjs";
import {emulatorJsCandidateSource, readEmulatorJsCoreCandidate} from "./emulatorjs-core-candidate.mjs";

// Only a paired base rebuild may add paths explicitly declared by its current
// targets. The selected core still has to pass its closed distribution checks.
export function additionalPFBProviderCoreAssets(targets, baseFiles) {
  return new Set(targets.flatMap(target => target.assetPaths).filter(path => !Object.hasOwn(baseFiles, path)));
}

// Explicit, already-built candidates only. This path never compiles a core or changes a catalog.
export async function readPFBProviderCoreFiles(outputRoot, providerId, staging, assetIndex, candidateAssets) {
  let selection;
  try {
    selection = JSON.parse((await regular(join(outputRoot, "core-inputs.json"))).toString("utf8"));
  } catch (error) {
    if (error.code === "ENOENT") {return [];}
    throw error;
  }
  if (!["emulatorjs", "retrom-runtime"].includes(providerId) || !exact(selection, ["schemaVersion", "cores"]) ||
    selection.schemaVersion !== 1 || !Array.isArray(selection.cores) || selection.cores.length === 0 ||
    new Set(selection.cores.map((core) => core?.id)).size !== selection.cores.length) {invalid();}
  const result = [];
  for (const core of selection.cores) {
    if (!exact(core, ["id", "directory"]) || typeof core.directory !== "string" || !isAbsolute(core.directory)) {invalid();}
    if (providerId === "retrom-runtime") {
      result.push(...await readRuntimeCore(core, staging, assetIndex, candidateAssets));
      continue;
    }
    const candidateSource = emulatorJsCandidateSource(emulatorJsSourceCatalog, core.id);
    if (candidateSource) {
      const files = await readEmulatorJsCoreCandidate(candidateSource, core.directory, true);
      for (const [output, contents] of files) {
        const path = output.includes("/licenses/") ? `licenses/emulatorjs/${output}` : `assets/${output}`;
        if (!Object.hasOwn(assetIndex, path)) {invalid();}
        result.push({path, contents});
      }
      continue;
    }
    const declared = [...emulatorJsSourceCatalog.forks, ...emulatorJsSourceCatalog.developmentForks]
      .find((fork) => fork.runtimeCore === core.id);
    const component = emulatorJsSourceCatalog.components?.find((item) => item.id === `emulatorjs-core-${core.id}`);
    const source = developmentForkSource(core.id);
    if (declared) {
      if (declared.repository !== source.repository || declared.adapterAbi !== source.adapterAbi) {invalid();}
    } else if (!component) {invalid();}
    const descriptorBytes = await regular(join(core.directory, "retrom-core-candidate.json"));
    const descriptor = JSON.parse(descriptorBytes.toString("utf8"));
    if (!Array.isArray(descriptor.files)) {invalid();}
    const fork = {runtimeCore: core.id, repository: source.repository, upstreamCommit: source.upstreamCommit,
      adapterAbi: source.adapterAbi, commit: descriptor.commit, sourceTreeSha256: descriptor.sourceTreeSha256,
      assets: [...descriptor.files, {filename: "retrom-core-candidate.json", sizeBytes: descriptorBytes.length,
        sha256: createHash("sha256").update(descriptorBytes).digest("hex")}]};
    const catalog = {developmentForks: [fork]};
    const candidateFiles = developmentForkFiles(catalog);
    const runtimeFiles = candidateFiles.filter(file => file.filename.endsWith("-wasm.data"));
    const replacesThreaded = (assetPath) => !assetPath.endsWith("-thread-wasm.data") &&
      Object.hasOwn(assetIndex, assetPath.replace(/-wasm\.data$/u, "-thread-wasm.data"));
    if (!runtimeFiles.length || runtimeFiles.some(file => {
      const assetPath = `assets/${file.destination}`;
      return !Object.hasOwn(assetIndex, assetPath) && !candidateAssets?.has(assetPath) && !replacesThreaded(assetPath);
    })) {invalid();}
    const destination = join(staging, core.id);
    // Reuse the candidate pipeline's exact metadata, filenames, regular-file and SHA checks.
    await stageDevelopmentForks(catalog, new Map([[core.id, core.directory]]), destination);
    for (const file of candidateFiles) {
      if (file.filename !== `${core.id}-thread-wasm.data` && file.filename !== `${core.id}-wasm.data` &&
        file.filename !== "retrom-core-candidate.json") {continue;}
      const path = file.destination.includes("/licenses/") ? `licenses/emulatorjs/${file.destination}` : `assets/${file.destination}`;
      const switchesFromThreaded = file.filename === `${core.id}-wasm.data` && !Object.hasOwn(assetIndex, path) && replacesThreaded(path);
      result.push({path, contents: await readFile(join(destination, file.destination)),
        ...(switchesFromThreaded ? {switchesFromThreaded: true} : {})});
    }
  }
  return result;
}

// A loose core override cannot change the content rules recorded by the base
// manifest. Paired ROM/DAT/catalog updates require a complete provider candidate.
export function requireBaseContentPairs(targets, files) {
  for (const target of targets) {
    const policy = target.contentRequirements;
    const references = [...(policy?.kind === "FLYCAST_CARTRIDGE" ? [policy.catalog, policy.core] : []),
      ...(target.arcadeDAT ? [target.arcadeDAT.asset, target.arcadeDAT.core, target.arcadeDAT.provenance] : [])];
    for (const reference of references) {
      const override = files.find(file => file.path === reference.path);
      if (override && override.sha256 !== reference.sha256) {
        throw new Error("PFB_PROVIDER_CONTENT_PAIR_REQUIRES_BASE_UPDATE");
      }
    }
  }
}

export function pfbCoreInputOverrides(files) {
  return Object.fromEntries(files.filter((file) => file.path.includes("/data/cores/") && file.path.endsWith("-wasm.data"))
    .map((file) => {
      const id = file.path.split("/").at(-1).replace(/(?:-thread)?-wasm\.data$/u, "");
      const report = files.find((entry) => entry.path === `${dirname(file.path)}/reports/${id}.json`);
      if (!report) {throw new Error("PFB_PROVIDER_CORE_INPUT_INVALID:report");}
      return [id, {
        sha256: file.sha256,
        sizeBytes: file.sizeBytes,
        artifactSetSha256: report.sha256,
        ...(file.switchesFromThreaded ? {asset: file.path, requiresThreads: false, artifactFlavor: "OVERRIDE"} : {}),
      }];
    }));
}

export function applyRebuiltArcadeDATPairs(targets, files) {
  const byPath = new Map(files.map((file) => [file.path, file]));
  return targets.map((target) => {
    const dat = target.arcadeDAT;
    if (!dat) {return target;}
    const asset = byPath.get(dat.asset.path);
    const core = byPath.get(dat.core.path);
    const provenance = byPath.get(dat.provenance.path);
    if (!asset && !core && !provenance) {return target;}
    if (asset && asset.sha256 !== dat.asset.sha256) {throw new Error("RUNTIME_CORE_ARCADE_DAT_MISMATCH");}
    if (!core || !provenance) {throw new Error("RUNTIME_CORE_ARCADE_DAT_PAIR_INVALID");}
    let pair;
    try {pair = JSON.parse(Buffer.from(provenance.contents).toString("utf8"));}
    catch {throw new Error("RUNTIME_CORE_ARCADE_DAT_PAIR_INVALID");}
    if (pair?.kind !== "CORE_DAT_PAIR" || pair.schemaVersion !== 1 ||
      pair.core?.sha256 !== core.sha256 || pair.dat?.sha256 !== dat.asset.sha256) {
      throw new Error("RUNTIME_CORE_ARCADE_DAT_PAIR_INVALID");
    }
    return {
      ...target,
      arcadeDAT: {
        ...dat,
        core: {...dat.core, sha256: core.sha256},
        provenance: {...dat.provenance, sha256: provenance.sha256},
      },
    };
  });
}

async function readRuntimeCore(core, staging, baseFiles, candidateAssets) {
  const catalog = await loadProviderSources(new URL("../", import.meta.url));
  const declared = [...catalog.upstreamReleases, ...catalog.developmentInputs ?? []].find(source => source.id === core.id);
  if (!declared) {invalid();}
  const baseAssets = declared.assets.map(({filename, output, maxSizeBytes}) => ({filename, output, maxSizeBytes}));
  const assets = declared.distribution
    ? baseAssets
    : await extendCandidateAssets(declared.id, baseAssets, core.directory, baseFiles, candidateAssets);
  const source = declared.sourceKind === "original" ? originalCoreDevelopmentSource(declared) : declared.distribution ? declared : {id: declared.id, repository: declared.repository,
    upstreamCommit: declared.upstreamCommit ?? declared.commit, adapterAbi: declared.adapterAbi, assets};
  if (!validCoreDevelopmentInput(source)) {invalid();}
  const publicPath = output => output.replace(/^runtime\//u, "assets/");
  // Offline facts and metadata parsers are not browser assets. Still validate
  // every byte of these tools/DATs as part of the complete candidate below.
  const offlineAssets = new Set(["runtime/butterscotch/butterscotch-meta.mjs",
    "runtime/butterscotch/butterscotch-meta.wasm", "runtime/mame/mame-arcade.xml"]);
  const admitted = output => Object.hasOwn(baseFiles, publicPath(output)) ||
    Boolean(candidateAssets && (output.startsWith("licenses/") || candidateAssets.has(publicPath(output))));
  const publicAssets = source.distribution ? [] : source.assets.filter(asset => !offlineAssets.has(asset.output));
  if (publicAssets.some(asset => !admitted(asset.output))) {invalid();}
  const destination = join(staging, core.id);
  // Validate the complete candidate, including the license, with the same
  // closed file set, ABI, sizes and hashes used by candidate aggregation.
  const outputs = (await stageCoreDevelopmentInput(source, core.directory, pathToFileURL(`${destination}/`)))
    .filter(path => !offlineAssets.has(path));
  if (source.distribution && outputs.some(output => !admitted(output))) {invalid();}
  return Promise.all(outputs.map(async output => ({
    path: publicPath(output), contents: await readFile(join(destination, output)),
  })));
}

async function extendCandidateAssets(coreId, baseAssets, directory, baseFiles, candidateAssets) {
  const runtimeDir = {kirikiri2: "kirikiri", onsyuri: "ons"}[coreId] ?? coreId;
  const prefix = `assets/${runtimeDir}/`;
  const names = new Set(baseAssets.map(asset => asset.filename));
  const extra = [];
  for (const path of new Set([...Object.keys(baseFiles), ...(candidateAssets ?? [])])) {
    if (!path.startsWith(prefix)) {continue;}
    const filename = path.slice(prefix.length);
    if (!filename || filename.includes("/") || names.has(filename)) {continue;}
    names.add(filename);
    extra.push({filename, output: `runtime/${runtimeDir}/${filename}`, maxSizeBytes: 32 * 1024 * 1024});
  }
  if (!extra.length) {return baseAssets;}
  const descriptor = JSON.parse((await regular(join(directory, "retrom-core-candidate.json"))).toString("utf8"));
  for (const file of Array.isArray(descriptor.files) ? descriptor.files : []) {
    const filename = file?.filename;
    if (typeof filename !== "string" || names.has(filename)) {continue;}
    if (!/^(?:FONT-OFL|LICENSE|COPYING|NOTICE|THIRD[-_]PARTY)[A-Za-z0-9._-]*$/u.test(filename)) {continue;}
    if (!candidateAssets?.size && !Object.hasOwn(baseFiles, `licenses/${coreId}/${filename}`)) {continue;}
    names.add(filename);
    extra.push({filename, output: `licenses/${coreId}/${filename}`, maxSizeBytes: 1024 * 1024});
  }
  return [...baseAssets, ...extra];
}

async function regular(path) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size < 1 || info.size > 1024 * 1024) {invalid();}
  return readFile(path);
}
function exact(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).sort().join("\0") === [...keys].sort().join("\0");
}
function invalid() {throw new Error("PFB_PROVIDER_CORE_INPUT_INVALID");}
