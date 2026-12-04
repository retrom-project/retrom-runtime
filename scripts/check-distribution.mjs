import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {lstat, readFile, readdir} from "node:fs/promises";
import {join, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {readDeterministicTarGz, verifyProviderBundle} from "./provider-bundle.mjs";
import {validateDistributionManifest, canonicalJson, compareUtf8, sha256} from "./component-index.mjs";

const execute = promisify(execFile);
const defaultOutput = fileURLToPath(new URL("../release/distribution", import.meta.url));

/** The publisher upload list is a closed set, never a wildcard over a materialized core tree. */
export async function checkDistribution({outputRoot = defaultOutput, materializedRoots} = {}) {
  const manifest = validateDistributionManifest(JSON.parse(await readFile(join(outputRoot, "runtime-inputs.json"), "utf8")));
  const owned = manifest.artifacts.filter(artifact => artifact.source.kind === "runtime");
  const assets = ["runtime-inputs.json", ...owned.map(artifact => artifact.source.asset)].sort(compareUtf8);
  if (canonicalJson((await readdir(outputRoot)).sort(compareUtf8)) !== canonicalJson(assets)) {invalid("UPLOAD_CLOSURE");}
  for (const artifact of owned) {
    const path = join(outputRoot, artifact.source.asset);
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== artifact.sizeBytes) {invalid("ARTIFACT_SIZE");}
    const bytes = await readFile(path);
    if (sha256(bytes) !== artifact.sha256) {invalid("ARTIFACT_DIGEST");}
    if (artifact.id === manifest.tool.artifactId) {
      const name = artifact.source.asset;
      if (!/^retrom-runtime-host-tool-[0-9][0-9A-Za-z.-]*\.tar\.gz$/u.test(name)) {invalid("TOOL_NAME");}
      const {stdout} = await execute("tar", ["-xOf", path, `${name.slice(0, -7)}/host-tool.json`],
        {encoding: "utf8", timeout: 10000, maxBuffer: 65536});
      const tool = JSON.parse(stdout);
      if (tool.schemaVersion !== 1 || tool.sourceTreeSha256 !== manifest.sourceTreeSha256 ||
        manifest.providers.some(provider => provider.providerVersion !== tool.version)) {invalid("TOOL_IDENTITY");}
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
  if (materializedRoots) {await compareMaterialized(manifest, materializedRoots);}
  return assets.map(asset => join(outputRoot, asset));
}

export async function compareMaterialized(manifest, roots) {
  for (const provider of manifest.providers) {
    const root = roots[provider.providerId];
    await verifyProviderBundle(root);
    const integrity = JSON.parse(await readFile(join(root, "integrity.json"), "utf8"));
    const actual = new Map(integrity.files.map(file => [file.path, file]));
    const bytes = await readFile(join(root, "integrity.json"));
    actual.set("integrity.json", {path: "integrity.json", sizeBytes: bytes.length, sha256: sha256(bytes), mediaType: "application/json; charset=utf-8"});
    if (actual.size !== provider.files.length) {invalid(`MATERIALIZED_CLOSURE:${provider.providerId}`);}
    for (const file of provider.files) {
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
