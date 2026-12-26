import {createHash} from "node:crypto";
import {lstat, readFile} from "node:fs/promises";
import {join} from "node:path";
import {verifyProviderBundle} from "./provider-bundle.mjs";

/** Capture metadata after the full, verified upstream materialization gate, never during a tag build. */
export async function buildNativeComponentInventory({repositoryRoot, stageRoot, bundleRoot}) {
  await verifyProviderBundle(bundleRoot);
  const manifest = await json(join(bundleRoot, "provider.json"));
  if (manifest.providerId !== "retrom-runtime") {invalid("PROVIDER");}
  const sources = await json(join(repositoryRoot, "provider-sources.json"));
  const integrity = await json(join(bundleRoot, "integrity.json"));
  const locations = await sourceLocations(repositoryRoot, sources.upstreamReleases);
  const own = ownPaths(sources.localAssets);
  const artifacts = new Map(), files = [], ownFiles = [];
  for (const file of integrity.files) {
    if (own.has(file.path) || isClientChunkPath(file.path)) {ownFiles.push(file.path); continue;}
    const location = locations.get(file.path);
    if (!location) {invalid("FILE_UNMAPPED", file.path);}
    const staged = await regularBytes(join(stageRoot, stagePath(file.path)));
    if (file.sizeBytes !== staged.length || file.sha256 !== sha256(staged)) {invalid("STAGE_MISMATCH", file.path);}
    const {release, asset, member, format} = location;
    const artifactId = sourceId(release, member === null ? asset.filename : location.archive.filename);
    if (member === null) {verifyPin(asset, staged, file.path);}
    else if (release.archive) {verifyPin(asset, staged, file.path);}
    if (!artifacts.has(artifactId)) {
      const record = member === null ? {sizeBytes: staged.length, sha256: sha256(staged)} : await archivePin(location, stageRoot);
      validateIdentity(release, asset.filename);
      artifacts.set(artifactId, {id: artifactId, source: {kind: "github-release", repository: release.repository,
        tag: release.tag, commit: release.commit, asset: member === null ? asset.filename : location.archive.filename},
      format, ...record});
    }
    files.push({...file, artifactId, member});
  }
  return {artifacts: [...artifacts.values()].sort((left, right) => compare(left.id, right.id)),
    files: files.sort((left, right) => compare(left.path, right.path)), ownPaths: ownFiles.sort(compare)};
}

async function sourceLocations(repositoryRoot, releases) {
  const locations = new Map();
  for (const release of releases) {
    for (const asset of release.assets) {
      if (release.distribution?.filename === asset.filename) {
        const layout = await json(join(repositoryRoot, release.distribution.layout));
        for (const member of layout.browser) {add(`assets/${release.id}/${member}`, asset, member, "tar.gz", asset);}
        for (const member of [...layout.support, release.distribution.manifest]) {
          add(`licenses/${release.id}/distribution/${member}`, asset, member, "tar.gz", asset);
        }
      } else if (release.archive) {
        const member = release.archive.rootDirectory ? `${release.archive.rootDirectory}/${asset.filename}` : asset.filename;
        add(finalPath(asset.output), asset, member, "zip", release.archive);
      } else {add(finalPath(asset.output), asset, null, "raw", null);}
    }
    if (["jsbeeb", "apple2js", "samcoupeweb"].includes(release.id)) {
      const sam = release.id === "samcoupeweb";
      const filename = sam ? "samcoupeweb-wasm.data" : `${release.id}-site.tar.gz`;
      const archive = release.assets.find(asset => asset.filename === filename);
      if (!archive) {invalid("SOURCE_MISSING", release.id);}
      const members = sam ? ["samcoupeweb.js", "samcoupeweb.wasm", "samcoupeweb.data"]
        : await json(join(repositoryRoot, `src/${release.id}/site-assets.json`));
      for (const member of members) {add(`assets/${release.id}/${sam ? "" : "site/"}${member}`, archive, member, "tar.gz", archive);}
    }
    function add(path, asset, member, format, archive) {
      if (!safePath(path) || (member !== null && !safePath(member)) || locations.has(path)) {invalid("PATH_INVALID", path);}
      locations.set(path, {release, asset, member, format, archive});
    }
  }
  return locations;
}

function isClientChunkPath(path) {return /^chunks\/[A-Za-z0-9._-]+\.mjs$/u.test(path);}
function ownPaths(localAssets) {
  return new Set(["client.mjs", "provider.json", "provenance.json", "runtime-fingerprints.json", "component-profiles.json",
    "licenses/retrom-runtime/LICENSE", "licenses/retrom-runtime/THIRD_PARTY_NOTICES.md",
    "assets/content-io/sync-client.mjs", "assets/content-io/worker.mjs",
    ...localAssets.map(asset => finalPath(asset.output))]);
}

async function archivePin({archive}, stageRoot) {
  if (!archive || !positive(archive.sizeBytes) || !digest(archive.sha256)) {invalid("ARCHIVE_PIN_INVALID");}
  // Site archives remain in stage; distribution/ZIP readers publish only selected members.
  // Those have already been checked against the whole-archive pin by the materialization gate.
  if (archive.output) {
    try {verifyPin(archive, await regularBytes(join(stageRoot, archive.output)), archive.filename);}
    catch (error) {if (error?.code !== "ENOENT") {throw error;}}
  }
  return {sizeBytes: archive.sizeBytes, sha256: archive.sha256};
}

function verifyPin(pin, bytes, path) {
  if ((pin.sha256 !== undefined && pin.sha256 !== sha256(bytes)) ||
    (pin.sizeBytes !== undefined && pin.sizeBytes !== bytes.length) ||
    (pin.maxSizeBytes !== undefined && bytes.length > pin.maxSizeBytes)) {invalid("SOURCE_MISMATCH", path);}
}

function validateIdentity(release, filename) {
  if (!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(release.repository) ||
    typeof release.tag !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(release.tag) ||
    !/^[a-f0-9]{40}$/u.test(release.commit) || !safePath(filename)) {invalid("SOURCE_IDENTITY_INVALID");}
}
function sourceId(release, filename) {
  const normalized = `${release.id}-${filename}`.toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/-$/u, "");
  // The suffix distinguishes unusual filenames that normalize to the same readable identifier.
  return `native-${normalized}-${sha256(Buffer.from(`${release.repository}\n${release.tag}\n${filename}`)).slice(0, 12)}`;
}
function finalPath(path) {return path.startsWith("runtime/") ? path.replace(/^runtime\//u, "assets/") : path;}
function stagePath(path) {return path.startsWith("assets/") ? path.replace(/^assets\//u, "runtime/") : path;}
function safePath(value) {return typeof value === "string" && value.length > 0 && !value.includes("\\") &&
  value.split("/").every(part => part && part !== "." && part !== "..") && !/[?#]/u.test(value) &&
  [...value].every(character => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127);}
function digest(value) {return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);}
function positive(value) {return Number.isSafeInteger(value) && value > 0;}
function sha256(value) {return createHash("sha256").update(value).digest("hex");}
function compare(left, right) {return Buffer.from(left).compare(Buffer.from(right));}
async function json(path) {return JSON.parse(await readFile(path, "utf8"));}
async function regularBytes(path) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) {invalid("FILE_UNSAFE", path);}
  return readFile(path);
}
function invalid(code, detail) {throw new Error(`NATIVE_COMPONENT_${code}${detail ? `:${detail}` : ""}`);}
