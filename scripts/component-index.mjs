import {createHash} from "node:crypto";

import {providerMediaType} from "./provider-bundle.mjs";
import {versionFromTag} from "./release-version.mjs";

const repository = "https://github.com/retrom-project/retrom-runtime";
const digest = /^[a-f0-9]{64}$/u;
const commit = /^[a-f0-9]{40}$/u;
const version = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/u;
const fileKeys = ["artifactId", "mediaType", "member", "path", "sha256", "sizeBytes"];
const providerIds = ["emulatorjs", "retrom-runtime"];
const descriptorFormats = new Set(["emulatorjs-component-v1", "retrom-release-assets-v1",
  "retrom-release-assets-v2", "retrom-release-files-v1"]);

/** Checked-in metadata only: every external final file has one immutable transport source. */
export function validateComponentIndex(value) {
  exact(value, ["artifacts", "inputs", "providers", "schemaVersion"]);
  if (value.schemaVersion !== 1) {invalid();}
  exact(value.inputs, ["emulatorJsSourceCatalogSha256", "providerSourcesSha256"]);
  if (Object.values(value.inputs).some(value => !digest.test(value))) {invalid();}
  const artifacts = artifactTable(value.artifacts);
  const used = new Set(), members = new Map();
  validateProviderSet(value.providers);
  for (const provider of value.providers) {
    exact(provider, ["files", "providerId"]);
    validateFiles(provider.files, artifacts, used, members);
    if (provider.files.some(file => !file.path.startsWith("assets/") && !file.path.startsWith("licenses/"))) {invalid();}
  }
  requireClosedArtifacts(artifacts, used);
  return value;
}

/** Distribution V2 changes transport only; Provider Module/manifest/integrity remain V1. */
export function validateDistributionManifest(value) {
  try {
    if (value?.schemaVersion === 3) {return validateReferencedDistribution(value);}
    exact(value, ["artifacts", "providers", "release", "repository", "schemaVersion", "sourceTreeSha256", "tool"]);
    if (value.schemaVersion !== 2 || value.repository !== repository || !digest.test(value.sourceTreeSha256)) {invalid();}
    validateRelease(value.release);
    exact(value.tool, ["artifactId"]);
    const artifacts = artifactTable(value.artifacts, true);
    const tool = artifacts.get(value.tool.artifactId);
    if (!tool || tool.format !== "tar.gz" || tool.source.kind !== "runtime" ||
      [...artifacts.values()].filter(artifact => artifact.source.kind === "runtime").length !== 3) {invalid();}
    const used = new Set([tool.id]), members = new Map();
    validateProviderSet(value.providers);
    const versions = new Set(), ownPackages = new Set();
    for (const provider of value.providers) {
      exact(provider, ["bundleSha256", "fileCount", "files", "manifestSha256", "moduleSha256", "providerId",
        "providerVersion", "unpackedSizeBytes"]);
      validateFiles(provider.files, artifacts, used, members);
      validateProviderIdentity(provider);
      const own = provider.files.filter(file => artifacts.get(file.artifactId).source.kind === "runtime");
      const ownIds = new Set(own.map(file => file.artifactId));
      if (ownIds.size !== 1 || ownIds.has(tool.id) || own.some(file => file.member !== file.path)) {invalid();}
      const ownId = own[0].artifactId;
      if (ownPackages.has(ownId) || provider.files.some(file => !file.path.startsWith("assets/") &&
        !file.path.startsWith("licenses/") && file.artifactId !== ownId)) {invalid();}
      ownPackages.add(ownId);
      versions.add(provider.providerVersion);
      if (value.release && `v${provider.providerVersion}` !== value.release.tag) {invalid();}
    }
    if (versions.size !== 1) {invalid();}
    requireClosedArtifacts(artifacts, used);
    return value;
  } catch (cause) {
    throw new Error("RUNTIME_DISTRIBUTION_INVALID", {cause});
  }
}

/** The public dependency list pins core-owned descriptors; installation details stay in own packages. */
function validateReferencedDistribution(value) {
  exact(value, ["components", "providers", "release", "repository", "schemaVersion", "sourceTreeSha256", "tool"]);
  if (value.repository !== repository || !digest.test(value.sourceTreeSha256)) {invalid();}
  validateRelease(value.release);
  validateProviderSet(value.providers);
  const owned = artifactTable([value.tool, ...value.providers.map(provider => provider.package)], true);
  if ([...owned.values()].some(artifact => artifact.source.kind !== "runtime")) {invalid();}
  const components = referencedComponents(value.components);
  const used = new Set(), versions = new Set();
  for (const provider of value.providers) {
    exact(provider, ["bundleSha256", "components", "fileCount", "manifestSha256", "moduleSha256", "package",
      "providerId", "providerVersion", "unpackedSizeBytes"]);
    validateProviderHeader(provider);
    if (!Array.isArray(provider.components) || new Set(provider.components).size !== provider.components.length) {invalid();}
    for (const id of provider.components) {
      if (!components.has(id)) {invalid();}
      used.add(id);
    }
    versions.add(provider.providerVersion);
    if (value.release && `v${provider.providerVersion}` !== value.release.tag) {invalid();}
  }
  if (versions.size !== 1 || used.size !== components.size) {invalid();}
  return value;
}

function referencedComponents(values) {
  if (!Array.isArray(values)) {invalid();}
  const components = new Map();
  for (const component of values) {
    exact(component, ["descriptor", "id", "version"]);
    if (!opaqueId(component.id) || components.has(component.id)) {invalid();}
    const descriptor = component.descriptor;
    exact(descriptor, ["format", "sha256", "sizeBytes", "source"]);
    validateSource(descriptor.source);
    if (descriptor.source.kind !== "github-release" || component.version !== descriptor.source.tag ||
      !descriptorFormats.has(descriptor.format) || !digest.test(descriptor.sha256) ||
      !positiveInteger(descriptor.sizeBytes)) {invalid();}
    components.set(component.id, component);
  }
  return components;
}

/** No caller-supplied URL can diverge from the locked package or tag asset. */
export function artifactUrl(artifact, release = null) {
  validateSource(artifact.source, true);
  const source = artifact.source;
  if (source.kind === "runtime") {
    if (release === null) {invalid();}
    validateRelease(release);
    return `${release.repository}/releases/download/${encodeURIComponent(release.tag)}/${encodeURIComponent(source.asset)}`;
  }
  if (source.kind === "github-release") {
    return `${source.repository}/releases/download/${encodeURIComponent(source.tag)}/${encodeURIComponent(source.asset)}`;
  }
  const name = source.package.split("/").at(-1);
  return `https://registry.npmjs.org/${source.package}/-/${name}-${source.version}.tgz`;
}

/** Installed bundle identity is independent of archive grouping, compression and member names. */
export function providerIntegrity(files) {
  return {schemaVersion: 1, files: files.filter(file => file.path !== "integrity.json")
    .map(({path, sizeBytes, sha256, mediaType}) => ({path, sizeBytes, sha256, mediaType}))
    .sort((left, right) => compareUtf8(left.path, right.path))};
}

/** Read the authenticated, canonical installed inventory carried by the Provider itself. */
export function installedProviderFiles(provider, bytes) {
  try {
    const inventory = JSON.parse(Buffer.from(bytes).toString("utf8"));
    exact(inventory, ["files", "schemaVersion"]);
    if (inventory.schemaVersion !== 1 || !Array.isArray(inventory.files) || !inventory.files.length) {invalid();}
    const paths = new Set();
    for (const file of inventory.files) {
      exact(file, ["mediaType", "path", "sha256", "sizeBytes"]);
      if (!safeRelative(file.path) || file.path === "integrity.json" || paths.has(file.path) ||
        !digest.test(file.sha256) || !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 0 ||
        file.mediaType !== providerMediaType(file.path)) {invalid();}
      paths.add(file.path);
    }
    const files = [...inventory.files, {path: "integrity.json", sizeBytes: bytes.length, sha256: sha256(bytes),
      mediaType: providerMediaType("integrity.json")}];
    validateProviderIdentity({...provider, files});
    return files;
  } catch (cause) {throw new Error("RUNTIME_DISTRIBUTION_INVALID", {cause});}
}

export function sha256(bytes) {return createHash("sha256").update(bytes).digest("hex");}
export function compareUtf8(left, right) {return Buffer.from(left).compare(Buffer.from(right));}
export function jsonBytes(value) {
  canonicalJson(value);
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
}
export function canonicalJson(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") {return JSON.stringify(value);}
  if (typeof value === "number" && Number.isFinite(value)) {return JSON.stringify(value);}
  if (Array.isArray(value)) {return `[${Array.from(value, canonicalJson).join(",")}]`;}
  if (!isRecord(value)) {invalid();}
  return `{${Object.keys(value).sort(compareUtf8).map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}

function artifactTable(values, allowRuntime = false) {
  if (!Array.isArray(values) || !values.length) {invalid();}
  const artifacts = new Map(), locations = new Set();
  for (const artifact of values) {
    exact(artifact, ["format", "id", "sha256", "sizeBytes", "source"]);
    if (!opaqueId(artifact.id) || artifacts.has(artifact.id) || !digest.test(artifact.sha256) ||
      !positiveInteger(artifact.sizeBytes) || !["raw", "zip", "7z", "tar.gz"].includes(artifact.format)) {invalid();}
    validateSource(artifact.source, allowRuntime);
    if (artifact.source.kind === "npm" && artifact.format !== "tar.gz") {invalid();}
    if (artifact.source.kind === "runtime" && artifact.format !== "tar.gz") {invalid();}
    const location = artifact.source.kind === "runtime" ? `runtime:${artifact.source.asset}` : artifactUrl(artifact);
    if (locations.has(location)) {invalid();}
    locations.add(location);
    artifacts.set(artifact.id, artifact);
  }
  return artifacts;
}

function validateSource(source, allowRuntime = false) {
  if (!isRecord(source)) {invalid();}
  if (source.kind === "runtime" && allowRuntime) {
    exact(source, ["asset", "kind"]);
    if (!safeRelative(source.asset) || source.asset.includes("/")) {invalid();}
    return;
  }
  if (source.kind === "github-release") {
    exact(source, ["asset", "commit", "kind", "repository", "tag"]);
    if (!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(source.repository) ||
      source.repository.endsWith(".git") || !commit.test(source.commit) ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(source.tag) ||
      /^(?:latest|stable|main|master|head|develop|canary)$/iu.test(source.tag) ||
      !safeRelative(source.asset) || source.asset.includes("/")) {invalid();}
    return;
  }
  if (source.kind !== "npm") {invalid();}
  exact(source, ["integrity", "kind", "package", "version"]);
  if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u.test(source.package) || !version.test(source.version) ||
    !/^sha512-[A-Za-z0-9+/]{86}==$/u.test(source.integrity)) {invalid();}
  const decoded = Buffer.from(source.integrity.slice(7), "base64");
  if (decoded.length !== 64 || `sha512-${decoded.toString("base64")}` !== source.integrity) {invalid();}
}

function validateFiles(files, artifacts, used, members) {
  if (!Array.isArray(files) || !files.length) {invalid();}
  const paths = new Set();
  for (const file of files) {
    exact(file, fileKeys);
    const artifact = artifacts.get(file.artifactId);
    if (!safeRelative(file.path) || paths.has(file.path) || !artifact || !digest.test(file.sha256) ||
      !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 0 || file.mediaType !== providerMediaType(file.path)) {invalid();}
    if (artifact.format === "raw") {
      if (file.member !== null || file.sizeBytes !== artifact.sizeBytes || file.sha256 !== artifact.sha256) {invalid();}
    } else if (!safeRelative(file.member)) {invalid();}
    const memberKey = `${file.artifactId}\0${file.member ?? ""}`;
    const identity = `${file.sha256}\0${file.sizeBytes}`;
    if (members.has(memberKey) && members.get(memberKey) !== identity) {invalid();}
    members.set(memberKey, identity);
    paths.add(file.path);
    used.add(file.artifactId);
  }
}

function validateProviderIdentity(provider) {
  validateProviderHeader(provider);
  const files = new Map(provider.files.map(file => [file.path, file]));
  for (const path of ["client.mjs", "provider.json", "integrity.json", "provenance.json", "runtime-fingerprints.json"]) {
    if (!files.has(path)) {invalid();}
  }
  const integrity = jsonBytes(providerIntegrity(provider.files));
  if (provider.bundleSha256 !== sha256(integrity) || files.get("integrity.json").sha256 !== provider.bundleSha256 ||
    files.get("integrity.json").sizeBytes !== integrity.byteLength ||
    files.get("provider.json").sha256 !== provider.manifestSha256 || files.get("client.mjs").sha256 !== provider.moduleSha256 ||
    provider.fileCount !== files.size || provider.unpackedSizeBytes !== provider.files.reduce((total, file) => total + file.sizeBytes, 0)) {invalid();}
}

function validateProviderHeader(provider) {
  if (!version.test(provider.providerVersion) || !positiveInteger(provider.fileCount) ||
    !positiveInteger(provider.unpackedSizeBytes) || !digest.test(provider.bundleSha256) ||
    !digest.test(provider.manifestSha256) || !digest.test(provider.moduleSha256)) {invalid();}
}

function validateProviderSet(providers) {
  if (!Array.isArray(providers) || providers.length !== 2 ||
    providers.some(provider => !providerIds.includes(provider?.providerId)) ||
    providers.map(provider => provider?.providerId).sort(compareUtf8).join("\0") !== providerIds.join("\0")) {invalid();}
}
function validateRelease(release) {
  if (release === null) {return;}
  exact(release, ["commit", "repository", "tag"]);
  if (release.repository !== repository || !commit.test(release.commit)) {invalid();}
  try {versionFromTag(release.tag);} catch {invalid();}
}
function requireClosedArtifacts(artifacts, used) {if (artifacts.size !== used.size) {invalid();}}
function opaqueId(value) {return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/u.test(value);}
function safeRelative(value) {
  return typeof value === "string" && value.length > 0 && !/[\\:?#]/u.test(value) &&
    Buffer.from(value).toString("utf8") === value &&
    [...value].every(character => character.codePointAt(0) > 31 && character.codePointAt(0) !== 127) &&
    value.split("/").every(part => part && part !== "." && part !== "..");
}
function positiveInteger(value) {return Number.isSafeInteger(value) && value > 0;}
function isRecord(value) {
  return value !== null && typeof value === "object" &&
    [null, Object.prototype].includes(Object.getPrototypeOf(value));
}
function exact(value, keys) {
  if (!isRecord(value) || Object.keys(value).sort(compareUtf8).join("\0") !== [...keys].sort(compareUtf8).join("\0")) {invalid();}
}
function invalid() {throw new Error("COMPONENT_INDEX_INVALID");}
