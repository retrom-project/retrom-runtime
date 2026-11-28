import {mkdir, writeFile} from "node:fs/promises";
import {validCoreDevelopmentInput} from "./core-development-input.mjs";
import {expandCoreDistribution} from "./core-distribution.mjs";
import {safePath, sha256} from "./provider-sources.mjs";

const digest = /^[a-f0-9]{64}$/u;
export function originalCoreDevelopmentSource(source) {
  return {id: source.id, repository: source.repository, adapterAbi: source.adapterAbi,
    distribution: source.distribution,
    assets: source.assets.map(({filename, output, maxSizeBytes}) => ({filename, output, maxSizeBytes}))};
}
function tagVersion(tag) {
  if (typeof tag !== "string") {return null;}
  const match = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-rc\.([1-9][0-9]*))?$/u.exec(tag);
  return match?.[0] === tag && match.slice(1).filter(Boolean).every(n => Number.isSafeInteger(Number(n)))
    ? {version: tag.slice(1), prerelease: Boolean(match[4])} : null;
}
export function validOriginalCoreRelease(source) {
  if (!exact(source, "adapterAbi,assets,commit,distribution,id,metadataFilename,metadataUrl,repository,sourceKind,tag") ||
    [source.id, source.repository, source.adapterAbi].some(value => typeof value !== "string") ||
    source.sourceKind !== "original" || !tagVersion(source.tag) || typeof source.commit !== "string" || !/^[a-f0-9]{40}$/u.test(source.commit) ||
    typeof source.metadataFilename !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/u.test(source.metadataFilename) ||
    source.metadataUrl !== `${source.repository}/releases/download/${source.tag}/${source.metadataFilename}` ||
    !Array.isArray(source.assets) || source.assets.some(asset => !asset || !safePath(asset.filename) || !safePath(asset.output)) ||
    !source.distribution || ["filename", "layout", "manifest"].some(key => typeof source.distribution[key] !== "string")) {return false;}
  if (!validCoreDevelopmentInput(originalCoreDevelopmentSource(source))) {return false;}
  return source.assets.some(asset => asset.output.startsWith(`licenses/${source.id}/`)) &&
    source.assets.every(asset => exact(asset, "filename,maxSizeBytes,output,sha256,sizeBytes,url") &&
      safePath(asset.filename) && safePath(asset.output) &&
      asset.url === `${source.repository}/releases/download/${source.tag}/${asset.filename}` &&
      Number.isSafeInteger(asset.sizeBytes) && asset.sizeBytes > 0 && asset.sizeBytes <= asset.maxSizeBytes &&
      validDigest(asset.sha256));
}
export function validateOriginalCoreMetadata(source, metadata) {
  const version = tagVersion(source.tag);
  if (!validOriginalCoreRelease(source) ||
    !exact(metadata, "adapterAbi,commit,coreId,files,kind,license,prerelease,repository,reproducibility,schemaVersion,sourceTreeSha256,sourceUrl,tag,version") ||
    metadata.kind !== "RETROM_CORE_RELEASE_V1" || metadata.schemaVersion !== 1 || metadata.coreId !== source.id ||
    metadata.repository !== source.repository || metadata.tag !== source.tag || metadata.commit !== source.commit ||
    metadata.adapterAbi !== source.adapterAbi || metadata.version !== version.version || metadata.prerelease !== version.prerelease ||
    !validDigest(metadata.sourceTreeSha256) || metadata.sourceUrl !== `${source.repository}/tree/${source.commit}` ||
    typeof metadata.license !== "string" || !metadata.license.length || metadata.license.length > 128 ||
    !exact(metadata.reproducibility, "completeBuilds,tarListingSha256,wholeArchiveAndLicenseIdentical") ||
    metadata.reproducibility.completeBuilds !== 2 || metadata.reproducibility.wholeArchiveAndLicenseIdentical !== true ||
    !validDigest(metadata.reproducibility.tarListingSha256) ||
    !Array.isArray(metadata.files) || metadata.files.length !== source.assets.length ||
    metadata.files.some(file => !exact(file, "filename,sha256,sizeBytes")) ||
    source.assets.some(asset => metadata.files.filter(file => file.filename === asset.filename &&
      file.sizeBytes === asset.sizeBytes && file.sha256 === asset.sha256).length !== 1)) {
    throw new Error("ORIGINAL_CORE_METADATA_INVALID");
  }
}
export async function stageOriginalCoreRelease(source, metadata, download, stage, repositoryRoot = new URL("../", import.meta.url)) {
  validateOriginalCoreMetadata(source, metadata);
  const verified = new Map();
  for (const asset of source.assets) {
    const bytes = await download(asset.url, asset.sizeBytes);
    if (bytes.length !== asset.sizeBytes || sha256(bytes) !== asset.sha256) {
      throw new Error("ORIGINAL_CORE_ASSET_INVALID");
    }
    const entries = source.distribution.filename === asset.filename
      ? await expandCoreDistribution(source, bytes, repositoryRoot) : [[asset.output, bytes]];
    for (const [path, contents] of entries) {
      if (verified.has(path)) {throw new Error("ORIGINAL_CORE_ASSET_INVALID");}
      verified.set(path, contents);
    }
  }
  // Verify the whole distribution and every license before publishing any file.
  for (const [path, bytes] of verified) {
    const target = new URL(path, stage);
    await mkdir(new URL(".", target), {recursive: true}); await writeFile(target, bytes);
  }
  return [...verified.keys()];
}
function exact(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value) && Object.keys(value).sort().join() === keys;
}
function validDigest(value) {return typeof value === "string" && digest.test(value);}
