import {createHash} from "node:crypto";
import {lstat, readFile} from "node:fs/promises";
import {isAbsolute, join} from "node:path";
import {verifyProviderBundle} from "./provider-bundle.mjs";
import {forkMetadataPath, forkReleaseFiles, verifyForkMetadata} from "./emulatorjs-fork-releases.mjs";

/** Capture fixed upstream metadata after the full EmulatorJS materialization and bundle checks. */
export async function buildEmulatorJsComponentInventory({repositoryRoot, inputRoot, bundleRoot, catalog}) {
  if (![repositoryRoot, inputRoot, bundleRoot].every(isAbsolute) || catalog.schemaVersion !== 1 ||
    [catalog.developmentCores, catalog.developmentForks, catalog.overrides].some(entries => entries?.length)) {invalid("INPUT_INVALID");}
  await verifyProviderBundle(bundleRoot);
  const manifest = await json(join(bundleRoot, "provider.json"));
  if (manifest.providerId !== "emulatorjs") {invalid("PROVIDER_INVALID");}
  const integrity = await json(join(bundleRoot, "integrity.json"));
  const {locations, licenses} = archivedLocations(catalog);
  const forkLicenses = await addForkLocations(catalog, inputRoot, locations);
  const artifacts = new Map(), files = [], ownPaths = [];
  for (const file of integrity.files) {
    if (ownFiles.has(file.path) || /^chunks\/[A-Za-z0-9._-]+\.mjs$/u.test(file.path)) {ownPaths.push(file.path); continue;}
    const location = locations.get(file.path);
    if (!location) {invalid("FILE_UNMAPPED", file.path);}
    const bytes = await regularBytes(join(inputRoot, location.inputPath));
    if (bytes.length !== file.sizeBytes || sha256(bytes) !== file.sha256) {invalid("INPUT_MISMATCH", file.path);}
    verifyPin(location.pin, bytes, file.path);
    const {artifact, member} = location;
    const existing = artifacts.get(artifact.id);
    if (existing && JSON.stringify(existing) !== JSON.stringify(artifact)) {invalid("SOURCE_COLLISION", artifact.id);}
    artifacts.set(artifact.id, artifact);
    files.push({...file, artifactId: artifact.id, member});
  }
  const installed = new Map(files.map(file => [file.path, file.artifactId]));
  for (const path of forkLicenses) {if (!installed.has(path)) {invalid("LICENSE_MISSING", path);}}
  for (const id of artifacts.keys()) {
    for (const path of licenses.get(id) ?? []) {
      if (installed.get(path) !== id) {invalid("LICENSE_MISSING", path);}
    }
  }
  return {artifacts: [...artifacts.values()].sort((left, right) => compare(left.id, right.id)),
    files: files.sort((left, right) => compare(left.path, right.path)), ownPaths: ownPaths.sort(compare)};
}

function archivedLocations(catalog) {
  const locations = new Map(), licenses = new Map();
  for (const source of [...catalog.releases, ...catalog.components ?? []]) {
    const releaseId = source.releaseId ?? source.id;
    if (!safePath(releaseId) || releaseId.includes("/") || !Array.isArray(source.members) || !source.members.length ||
      !Array.isArray(source.licenseRoots) || source.licenseRoots.some(root => !safePath(root))) {invalid("ARCHIVE_INDEX_INVALID");}
    const artifact = artifactRecord(source, source.archive.name, source.archive, "7z");
    if (source.archive.url !== `${source.repository}/releases/download/${source.tag}/${source.archive.name}`) {invalid("SOURCE_IDENTITY_INVALID");}
    const licensed = new Set(), members = new Set();
    for (const pin of source.members) {
      if (!safePath(pin.path) || members.has(pin.path) || !positive(pin.sizeBytes) || !digest(pin.sha256)) {invalid("ARCHIVE_INDEX_INVALID");}
      members.add(pin.path);
      const license = source.licenseRoots.some(root => pin.path === root || pin.path.startsWith(`${root}/`));
      const path = license ? `licenses/emulatorjs/${releaseId}/${pin.path}` : `assets/${releaseId}/${pin.path}`;
      if (locations.has(path)) {invalid("SOURCE_COLLISION", path);}
      locations.set(path, {artifact, member: pin.path, pin, inputPath: `${releaseId}/${pin.path}`});
      if (license) {licensed.add(path);}
    }
    if (source.licenseRoots.some(root => ![...members].some(path => path === root || path.startsWith(`${root}/`)))) {invalid("LICENSE_INDEX_INVALID");}
    licenses.set(artifact.id, licensed);
  }
  return {locations, licenses};
}

async function addForkLocations(catalog, inputRoot, locations) {
  const forks = new Map((catalog.forks ?? []).map(fork => [fork.runtimeCore, fork]));
  const licenses = new Set();
  for (const pin of forkReleaseFiles(catalog)) {
    const fork = forks.get(pin.runtimeCore), bytes = await regularBytes(join(inputRoot, pin.destination));
    verifyPin(pin, bytes, pin.destination);
    const artifact = artifactRecord(fork, pin.filename, pin, "raw");
    const path = pin.destination.includes("/licenses/") ? `licenses/emulatorjs/${pin.destination}` : `assets/${pin.destination}`;
    // A maintained core fork is the explicit replacement for any historical import at that path.
    locations.set(path, {artifact, member: null, pin, inputPath: pin.destination});
    if (path.startsWith("licenses/")) {licenses.add(path);}
  }
  for (const fork of forks.values()) {
    verifyForkMetadata(fork, await json(join(inputRoot, forkMetadataPath(fork))));
  }
  return licenses;
}

const ownFiles = new Set(["client.mjs", "provider.json", "provenance.json", "runtime-fingerprints.json", "component-profiles.json",
  "assets/content-io/worker.mjs", "assets/content-io/sync-client.mjs",
  "licenses/retrom-runtime/LICENSE", "licenses/retrom-runtime/THIRD_PARTY_NOTICES.md",
  "licenses/retrom-runtime/EMULATORJS_THIRD_PARTY_NOTICES.md"]);

function artifactRecord(source, asset, pin, format) {
  if (!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(source.repository) ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(source.tag) || !/^[a-f0-9]{40}$/u.test(source.commit) ||
    !safePath(asset) || asset.includes("/") || !positive(pin.sizeBytes) || !digest(pin.sha256)) {invalid("SOURCE_IDENTITY_INVALID");}
  const url = `${source.repository}/releases/download/${source.tag}/${asset}`;
  const label = `${source.repository.split("/").at(-1)}-${asset}`.toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/-$/u, "");
  return {id: `emulatorjs-${label}-${sha256(Buffer.from(url)).slice(0, 12)}`,
    source: {kind: "github-release", repository: source.repository, tag: source.tag, commit: source.commit, asset},
    format, sizeBytes: pin.sizeBytes, sha256: pin.sha256};
}
function verifyPin(pin, bytes, path) {
  if (pin.sizeBytes !== bytes.length || pin.sha256 !== sha256(bytes)) {invalid("SOURCE_MISMATCH", path);}
}
async function regularBytes(path) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) {invalid("FILE_UNSAFE", path);}
  return readFile(path);
}
async function json(path) {return JSON.parse(await readFile(path, "utf8"));}
function positive(value) {return Number.isSafeInteger(value) && value > 0;}
function digest(value) {return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);}
function sha256(value) {return createHash("sha256").update(value).digest("hex");}
function compare(left, right) {return Buffer.from(left).compare(Buffer.from(right));}
function safePath(value) {
  return typeof value === "string" && value.length > 0 && !/[\\:?#]/u.test(value) &&
    value.split("/").every(part => part && part !== "." && part !== "..") &&
    [...value].every(character => character.codePointAt(0) > 31 && character.codePointAt(0) !== 127);
}
function invalid(code, detail) {throw new Error(`EMULATORJS_COMPONENT_${code}${detail ? `:${detail}` : ""}`);}
