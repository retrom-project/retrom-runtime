import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {lstat, readFile, readdir} from "node:fs/promises";
import {join, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {readDeterministicTarGz, verifyProviderBundle} from "./provider-bundle.mjs";
import {validateDistributionManifest, installedProviderFiles, canonicalJson, compareUtf8, sha256} from "./component-index.mjs";
import {resolveProfileFile, validateComponentProfiles} from "./component-references.mjs";

const execute = promisify(execFile);
const defaultOutput = fileURLToPath(new URL("../release/distribution", import.meta.url));

/** The publisher upload list is a closed set, never a wildcard over a materialized core tree. */
export async function checkDistribution({outputRoot = defaultOutput, materializedRoots} = {}) {
  const manifest = validateDistributionManifest(JSON.parse(await readFile(join(outputRoot, "runtime-inputs.json"), "utf8")));
  const referenced = manifest.schemaVersion === 3;
  const owned = referenced ? [manifest.tool, ...manifest.providers.map(provider => provider.package)]
    : manifest.artifacts.filter(artifact => artifact.source.kind === "runtime");
  const fileTables = new Map();
  const assets = ["runtime-inputs.json", ...owned.map(artifact => artifact.source.asset)].sort(compareUtf8);
  if (canonicalJson((await readdir(outputRoot)).sort(compareUtf8)) !== canonicalJson(assets)) {invalid("UPLOAD_CLOSURE");}
  for (const artifact of owned) {
    const path = join(outputRoot, artifact.source.asset);
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== artifact.sizeBytes) {invalid("ARTIFACT_SIZE");}
    const bytes = await readFile(path);
    if (sha256(bytes) !== artifact.sha256) {invalid("ARTIFACT_DIGEST");}
    if (artifact.id === (referenced ? manifest.tool.id : manifest.tool.artifactId)) {
      const name = artifact.source.asset;
      if (!/^retrom-runtime-host-tool-[0-9][0-9A-Za-z.-]*\.tar\.gz$/u.test(name)) {invalid("TOOL_NAME");}
      const {stdout} = await execute("tar", ["-xOf", path, `${name.slice(0, -7)}/host-tool.json`],
        {encoding: "utf8", timeout: 10000, maxBuffer: 65536});
      const tool = JSON.parse(stdout);
      if (tool.schemaVersion !== 1 || tool.sourceTreeSha256 !== manifest.sourceTreeSha256 ||
        manifest.providers.some(provider => provider.providerVersion !== tool.version)) {invalid("TOOL_IDENTITY");}
      continue;
    }
    if (referenced) {
      const provider = manifest.providers.find(provider => provider.package.id === artifact.id);
      fileTables.set(provider.providerId, checkReferencedPackage(provider, bytes));
      continue;
    }
    const files = manifest.providers.flatMap(provider => provider.files.filter(file => file.artifactId === artifact.id));
    const expected = new Map(files.map(file => [file.member, file]));
    const entries = readDeterministicTarGz(bytes, {maxOutputLength: files.reduce((n, file) => n + file.sizeBytes + 1024, 1024)});
    if (entries.length !== files.length) {invalid("PACKAGE_CLOSURE");}
    for (const [member, bytes] of entries) {
      const file = expected.get(member);
      if (!file || bytes.length !== file.sizeBytes || sha256(bytes) !== file.sha256) {invalid("PACKAGE_MEMBER");}
    }
  }
  if (materializedRoots) {await compareMaterialized(manifest, materializedRoots, fileTables);}
  return assets.map(asset => join(outputRoot, asset));
}

function checkReferencedPackage(provider, bytes) {
  const entries = new Map(readDeterministicTarGz(bytes,
    {maxOutputLength: provider.unpackedSizeBytes + provider.fileCount * 1024 + 1024}));
  if (!entries.has("integrity.json") || !entries.has("component-profiles.json")) {invalid("PACKAGE_CLOSURE");}
  let files, profiles;
  try {
    files = installedProviderFiles(provider, entries.get("integrity.json"));
    profiles = validateComponentProfiles(JSON.parse(entries.get("component-profiles.json").toString("utf8")));
  } catch (cause) {throw new Error("DISTRIBUTION_CHECK_FAILED:PACKAGE_INTEGRITY", {cause});}
  const bindings = profiles.components.map(component => component.id).sort(compareUtf8);
  if (profiles.providerId !== provider.providerId || canonicalJson(bindings) !==
    canonicalJson([...provider.components].sort(compareUtf8))) {invalid("PACKAGE_COMPONENTS");}
  const expected = new Map(files.map(file => [file.path, file]));
  for (const [path, content] of entries) {
    const file = expected.get(path);
    if (!file || content.length !== file.sizeBytes || sha256(content) !== file.sha256) {invalid("PACKAGE_MEMBER");}
    if (resolveProfileFile(profiles, path)) {invalid("PACKAGE_OWN_CORE_OVERLAP");}
  }
  const used = new Set();
  for (const file of files.filter(file => !entries.has(file.path))) {
    const resolved = resolveProfileFile(profiles, file.path);
    if (!resolved) {invalid("PACKAGE_EXTERNAL_UNMAPPED");}
    used.add(`${resolved.componentId}\0${resolved.asset}`);
  }
  const declared = profiles.components.flatMap(component => component.assets.map(asset => `${component.id}\0${asset.asset}`));
  if (used.size !== declared.length || declared.some(asset => !used.has(asset))) {invalid("PACKAGE_COMPONENT_UNUSED");}
  return files;
}

export async function compareMaterialized(manifest, roots, fileTables) {
  for (const provider of manifest.providers) {
    const expectedFiles = provider.files ?? fileTables?.get(provider.providerId);
    if (!expectedFiles) {invalid("MATERIALIZED_PLAN_REQUIRED");}
    const root = roots[provider.providerId];
    await verifyProviderBundle(root);
    const integrity = JSON.parse(await readFile(join(root, "integrity.json"), "utf8"));
    const actual = new Map(integrity.files.map(file => [file.path, file]));
    const bytes = await readFile(join(root, "integrity.json"));
    actual.set("integrity.json", {path: "integrity.json", sizeBytes: bytes.length, sha256: sha256(bytes), mediaType: "application/json; charset=utf-8"});
    if (actual.size !== expectedFiles.length) {invalid(`MATERIALIZED_CLOSURE:${provider.providerId}`);}
    for (const file of expectedFiles) {
      const {path, sizeBytes, sha256, mediaType} = file;
      if (canonicalJson(actual.get(path)) !== canonicalJson({path, sizeBytes, sha256, mediaType})) {
        invalid(`MATERIALIZED_FILE:${provider.providerId}:${path}`);
      }
    }
    if (sha256(bytes) !== provider.bundleSha256) {invalid("MATERIALIZED_BUNDLE");}
  }
}
function invalid(detail) {throw new Error(`DISTRIBUTION_CHECK_FAILED:${detail}`);}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const assets = await checkDistribution();
  if (process.argv.includes("--assets")) {for (const path of assets) {console.log(path);}}
  else {console.log("distribution-check: ok (4 deploy assets; complete installed identities)");}
}
