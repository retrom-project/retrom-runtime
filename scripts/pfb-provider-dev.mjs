import {buildContentAssets} from "./content-io/build-assets.mjs";
import {createHash, randomUUID} from "node:crypto";
import {lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile} from "node:fs/promises";
import {dirname, isAbsolute, join, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";

import {fingerprintProvider} from "./runtime-fingerprints.mjs";
import {buildProviderClient} from "./provider-client-build.mjs";
import {applyRebuiltArcadeDATPairs, pfbCoreInputOverrides, readPFBProviderCoreFiles, requireBaseContentPairs} from "./pfb-provider-cores.mjs";
import {providerMediaType} from "./provider-bundle.mjs";

const runtimeRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export async function buildPFBProviderDev(input) {
  validateInput(input);
  const providerId = input.providerId ?? "retrom-runtime";
  const active = await readJSON(input.activePath);
  const provider = active?.providers?.find((item) => item?.providerId === providerId);
  if (!provider || !digest(provider.bundleSha256) || !safeRelative(provider.installationPath) ||
    !Array.isArray(provider.targets) || provider.targets.length === 0) {
    throw new Error("PFB_PROVIDER_BASE_INVALID");
  }
  const installation = join(input.installedRoot, provider.installationPath);
  const manifest = await readJSON(join(installation, "provider.json"));
  const integrity = await readJSON(join(installation, "integrity.json"));
  if (manifest?.providerId !== providerId || !Array.isArray(integrity?.files)) {
    throw new Error("PFB_PROVIDER_BASE_INVALID");
  }
  const baseFileIndex = Object.fromEntries(integrity.files
    .filter((file) => safeRelative(file?.path) && digest(file.sha256) &&
      Number.isSafeInteger(file.sizeBytes) && file.sizeBytes > 0)
    .map((file) => [file.path, {sha256: file.sha256, sizeBytes: file.sizeBytes}]));
  const assetIndex = Object.fromEntries(Object.entries(baseFileIndex).filter(([path]) => path.startsWith("assets/")));
  if (provider.targets.some((target) => !validActiveTarget(target))) {
    throw new Error("PFB_PROVIDER_BASE_INVALID");
  }
  const parent = dirname(input.outputRoot);
  await mkdir(parent, {recursive: true});
  const staging = await mkdtemp(join(parent, ".provider-dev-"));
  try {
    const clientPath = join(staging, "client.mjs");
    const coreFiles = (await readPFBProviderCoreFiles(input.outputRoot, providerId, staging, baseFileIndex))
      .map(({path, contents, switchesFromThreaded}) => ({
        ...fileDescriptor(path, contents),
        ...(switchesFromThreaded ? {switchesFromThreaded: true} : {}),
      }));
    requireBaseContentPairs(manifest.targets, coreFiles);
    const pfbCoreInputs = pfbCoreInputOverrides(coreFiles);
    const files = [...coreFiles];
    const generatedRoot=join(staging,"content-io"), generated=await buildContentAssets(generatedRoot);
    const declared=new Set(manifest.targets.flatMap(target=>target.assetPaths));
    for(const asset of generated.files){
      if(declared.has(asset.path)){
        if(!assetIndex[asset.path]){throw new Error("PFB_PROVIDER_BASE_INVALID:content-io-asset");}
        files.push(fileDescriptor(asset.path,await readRegular(join(generatedRoot,asset.path.split("/").at(-1)))));
      }
    }
    for (const local of input.localAssets) {
      if (!isAbsolute(local.source) || !safeRelative(local.output)) {
        throw new Error("PFB_PROVIDER_DEV_INPUT_INVALID");
      }
      const contents = await readRegular(local.source);
      const path = `assets/${local.output.replace(/^runtime\//u, "")}`;
      if (!declared.has(path) || !assetIndex[path]) {throw new Error("PFB_PROVIDER_BASE_INVALID:undeclared-asset");}
      files.push(fileDescriptor(path, contents));
    }
    if (new Set(files.map((file) => file.path)).size !== files.length) {
      throw new Error("PFB_PROVIDER_DEV_INPUT_INVALID:duplicate-asset");
    }
    for (const file of files.filter((file) => file.path.startsWith("assets/"))) {
      assetIndex[file.path] = {sha256: file.sha256, sizeBytes: file.sizeBytes};
    }
    const clientBuild = await buildProviderClient({providerVersion: manifest.providerVersion, assetIndex, pfbCoreInputs, entryPoint: input.entryPoint, outfile: clientPath});
    for (const relPath of clientBuild.outputFiles ?? ["client.mjs"]) {
      files.push(fileDescriptor(relPath, await readRegular(join(staging, relPath))));
    }
    files.sort((left, right) => Buffer.from(left.path).compare(Buffer.from(right.path)));
    const {runtimeProviders, projectProviderManifest} = await currentDeclarations(pfbCoreInputs);
    const definition = runtimeProviders.find(item => item.providerId === providerId);
    const targetIdentities = await fingerprintProvider(definition, assetIndex);
    const projectedManifest = projectProviderManifest(definition);
    const descriptor = {
      targetFingerprints: Object.fromEntries(Object.entries(targetIdentities).map(([id, item]) => [id, item.fingerprint])),
      providerManifest: {
        ...projectedManifest,
        providerVersion: manifest.providerVersion,
        targets: applyRebuiltArcadeDATPairs(projectedManifest.targets, coreFiles),
      },
      schemaVersion: 1,
      providerId,
      baseBundleSha256: provider.bundleSha256,
      files: files.map(({contents, switchesFromThreaded, ...metadata}) => { void contents; void switchesFromThreaded; return metadata; }),
    };
    await mkdir(input.outputRoot, {recursive: true});
    const filesRoot = join(input.outputRoot, "files");
    await mkdir(filesRoot, {recursive: true});
    // Publish every immutable object before switching the descriptor. Existing
    // readers keep their previous digests even across rebuilds or failures.
    for (const file of files) {await atomicWrite(join(filesRoot, file.sha256), file.contents);}
    await atomicWrite(join(input.outputRoot, "dev-provider.json"), canonicalBytes(descriptor));
    return {baseBundleSha256: provider.bundleSha256, moduleSha256: files.find((file) => file.path === "client.mjs").sha256};
  } finally {
    await rm(staging, {recursive: true, force: true});
  }
}

async function currentDeclarations(pfbCoreInputs = {}) {
  const result = await build({stdin: {contents: 'export {runtimeProviders} from "./src/runtime/catalog.ts"; export {projectProviderManifest} from "./src/provider/manifest.ts";',
    resolveDir: runtimeRoot}, bundle: true, platform: "node", format: "esm", write: false, logLevel: "silent",
    define: {__RETROM_PFB_CORE_INPUTS__: JSON.stringify(pfbCoreInputs)}});
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString("base64")}`);
}

async function atomicWrite(path, contents) {
  const temporary = join(dirname(path), `.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, contents, {mode: 0o600});
    await rename(temporary, path);
  } finally {
    await rm(temporary, {force: true});
  }
}

function validateInput(input) {
  if (!input || !isAbsolute(input.activePath) || !isAbsolute(input.entryPoint) ||
    !isAbsolute(input.installedRoot) || !isAbsolute(input.outputRoot) ||
    !Array.isArray(input.localAssets) || !["retrom-runtime", "emulatorjs"].includes(input.providerId ?? "retrom-runtime")) {
    throw new Error("PFB_PROVIDER_DEV_INPUT_INVALID");
  }
}

async function readJSON(path) {
  return JSON.parse((await readRegular(path)).toString("utf8"));
}

async function readRegular(path) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size < 1) {
    throw new Error("PFB_PROVIDER_DEV_INPUT_INVALID");
  }
  return readFile(path);
}

function fileDescriptor(path, contents) {
  return {
    path,
    sizeBytes: contents.byteLength,
    sha256: sha256(contents),
    mediaType: providerMediaType(path),
    contents,
  };
}

function canonicalBytes(value) {
  return Buffer.from(`${JSON.stringify(sortValue(value))}\n`, "utf8");
}

function sortValue(value) {
  if (Array.isArray(value)) { return value.map(sortValue); }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortValue(value[key])]));
  }
  return value;
}

function safeRelative(value) {
  return typeof value === "string" && value.length > 0 && !value.startsWith("/") &&
    !value.includes("\\") && !value.includes("\0") &&
    value.split("/").every((part) => part && part !== "." && part !== "..");
}

function digest(value) {
  return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);
}

function validActiveTarget(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    Object.keys(value).sort().join("\0") !== "checkpoint\0id" ||
    typeof value.id !== "string" || !/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u.test(value.id)) {
    return false;
  }
  const checkpoint = value.checkpoint;
  if (checkpoint === null) {return true;}
  if (!checkpoint || typeof checkpoint !== "object" || Array.isArray(checkpoint) ||
    Object.keys(checkpoint).sort().join("\0") !== "maxBytes\0readFormats\0semantics\0writeFormat" ||
    checkpoint.semantics !== "INSTANT" && checkpoint.semantics !== "GAME_SAVE" ||
    !Number.isSafeInteger(checkpoint.maxBytes) || checkpoint.maxBytes < 1 ||
    typeof checkpoint.writeFormat !== "string" || !Array.isArray(checkpoint.readFormats)) {
    return false;
  }
  const formats = checkpoint.readFormats;
  return formats.length > 0 && formats.includes(checkpoint.writeFormat) &&
    formats.every((format) => typeof format === "string" && /^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/u.test(format)) &&
    formats.every((format, index) => index === 0 || formats[index - 1] < format);
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export const defaultPFBProviderDevInput = {
  providerId: "retrom-runtime",
  entryPoint: join(runtimeRoot, "src/providers/retrom-runtime/module.ts"),
};

export async function selectedPFBProviderDevInput(outputRoot) {
  let providerId = "retrom-runtime";
  try {
    providerId = (await readRegular(join(outputRoot, "provider-id"))).toString("utf8").trim();
  } catch (error) {
    if (error.code !== "ENOENT") {throw error;}
  }
  if (!["retrom-runtime", "emulatorjs"].includes(providerId)) {
    throw new Error("PFB_PROVIDER_DEV_INPUT_INVALID:provider-id");
  }
  return {providerId, entryPoint: join(runtimeRoot, "src/providers", providerId, "module.ts")};
}

// The selected Provider owns explicit core inputs. Other installed Providers use
// their verified base cores and get only their development adapter/assets.
export async function buildPFBProvidersDev(input) {
  const active = await readJSON(input.activePath);
  const results = {};
  const selectedId = input.providerId ?? "retrom-runtime";
  for (const providerId of [selectedId, ...["retrom-runtime", "emulatorjs"].filter(id => id !== selectedId)]) {
    const selected = providerId === selectedId;
    if (!selected && !active.providers.some(provider => provider.providerId === providerId)) {continue;}
    results[providerId] = await buildPFBProviderDev({...input, providerId,
      entryPoint: selected ? input.entryPoint : join(runtimeRoot, "src/providers", providerId, "module.ts"),
      outputRoot: selected ? input.outputRoot : join(input.outputRoot, "providers", providerId),
      localAssets: input.assetsByProvider[providerId] ?? [],
    });
  }
  // An earlier explicit selection may have left this Provider's extra descriptor.
  // Only remove the generated file, preserving all core inputs and other state.
  await rm(join(input.outputRoot, "providers", selectedId, "dev-provider.json"), {force: true});
  return results;
}
