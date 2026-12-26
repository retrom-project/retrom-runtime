import {mkdtemp, readFile, rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {buildProviderClient} from "./provider-client-build.mjs";
import {deterministicTarGz, providerMediaType} from "./provider-bundle.mjs";
import {fingerprintProvider} from "./runtime-fingerprints.mjs";
import {provenance} from "./provider-release-build.mjs";
import {compareUtf8, jsonBytes, providerIntegrity, sha256} from "./component-index.mjs";

/** Build the complete installed identity from locked external files and runtime-owned bytes. */
export async function buildDistributionProvider({definition, manifest, externalFiles, ownFiles, entryPoint,
  sourceTreeSha256, sourceCatalog, compileClient = buildProviderClient}) {
  const files = new Map(externalFiles.map(file => [file.path, {...file}]));
  if (files.size !== externalFiles.length) {invalid("DUPLICATE_PATH");}
  const contents = new Map(ownFiles);
  const assets = [...new Set(manifest.targets.flatMap(target => target.assetPaths))].sort(compareUtf8);
  for (const [path, bytes] of contents) {
    if (files.has(path)) {invalid(`OWN_EXTERNAL_OVERLAP:${path}`);}
    files.set(path, fileRecord(path, bytes));
  }
  if (assets.some(path => !files.has(path)) || [...files.keys()].some(path =>
    path.startsWith("assets/") && !assets.includes(path))) {invalid("ASSET_CLOSURE");}
  const assetIndex = Object.fromEntries(assets.map(path => {
    const {sha256, sizeBytes} = files.get(path);
    return [path, {sha256, sizeBytes}];
  }));
  if (definition.providerId === "emulatorjs") {
    for (const target of definition.targets) {
      const implementation = target.implementation;
      const file = assetIndex[implementation.coreAssetPath];
      if (file?.sha256 !== implementation.coreSha256 || file?.sizeBytes !== implementation.coreSizeBytes) {
        invalid(`CORE_MISMATCH:${target.id}`);
      }
    }
  }
  const temporaryRoot = await mkdtemp(join(tmpdir(), "retrom-distribution-client-"));
  let client;
  const clientChunks = new Map();
  try {
    const outfile = join(temporaryRoot, "client.mjs");
    const built = await compileClient({providerVersion: manifest.providerVersion, assetIndex, entryPoint, outfile});
    client = await readFile(outfile);
    for (const chunkPath of built?.chunkFiles ?? []) {
      clientChunks.set(chunkPath, await readFile(join(temporaryRoot, chunkPath)));
    }
  } finally {await rm(temporaryRoot, {recursive: true, force: true});}
  const source = provenance({definition, manifest, sourceTreeSha256});
  if (sourceCatalog) {
    source.overrides = sourceCatalog.overrides;
    source.forks = sourceCatalog.forks ?? [];
    source.upstreamReleases = sourceCatalog.releases;
    if (sourceCatalog.components?.length) {source.components = sourceCatalog.components;}
  } else {source.source = {repository: "https://github.com/retrom-project/retrom-runtime", version: manifest.providerVersion};}
  const generated = new Map([
    ["client.mjs", client], ...clientChunks, ["provider.json", jsonBytes(manifest)], ["provenance.json", jsonBytes(source)],
    ["runtime-fingerprints.json", Buffer.from(JSON.stringify({schemaVersion: 1, providerId: definition.providerId,
      targets: await fingerprintProvider(definition, assetIndex)}))],
  ]);
  for (const [path, bytes] of generated) {
    if (files.has(path)) {invalid("GENERATED_PATH_OVERLAP");}
    contents.set(path, bytes);
    files.set(path, fileRecord(path, bytes));
  }
  const integrity = jsonBytes(providerIntegrity([...files.values()]));
  contents.set("integrity.json", integrity);
  files.set("integrity.json", fileRecord("integrity.json", integrity));
  const archiveBytes = deterministicTarGz([...contents].sort(([a], [b]) => compareUtf8(a, b)));
  const artifactId = `runtime-${manifest.providerId}`;
  const inventory = [...files.values()].map(file => contents.has(file.path)
    ? {...file, artifactId, member: file.path} : file).sort((a, b) => compareUtf8(a.path, b.path));
  return {archiveBytes, ownFiles: contents, artifact: {id: artifactId,
    source: {kind: "runtime", asset: `${manifest.providerId}-own-${manifest.providerVersion}.tar.gz`},
    format: "tar.gz", sizeBytes: archiveBytes.length, sha256: sha256(archiveBytes)},
  provider: {providerId: manifest.providerId, providerVersion: manifest.providerVersion,
    bundleSha256: sha256(integrity), manifestSha256: sha256(contents.get("provider.json")), moduleSha256: sha256(client),
    fileCount: inventory.length, unpackedSizeBytes: inventory.reduce((total, file) => total + file.sizeBytes, 0), files: inventory}};
}

function fileRecord(path, bytes) {
  return {path, sizeBytes: bytes.length, sha256: sha256(bytes), mediaType: providerMediaType(path)};
}
function invalid(detail) {throw new Error(`DISTRIBUTION_PROVIDER_INVALID:${detail}`);}
