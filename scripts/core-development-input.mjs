import {lstat, mkdir, readFile, readdir, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {sha256} from "./provider-sources.mjs";
import {validCandidateArchive, verifyPinnedCoreDirectory} from "./core-candidate-archive.mjs";
import {expandCoreDistribution, validCoreDistribution} from "./core-distribution.mjs";
export function validCoreDevelopmentInput(value) {
  const provenance = value?.distribution ? "distribution" : "upstreamCommit";
  if (!exact(value, ["id", "repository", provenance, "adapterAbi", "assets", ...(value?.candidateArchive ? ["candidateArchive"] : [])]) ||
    !/^[a-z0-9_]{1,64}$/u.test(value.id) || !/^https:\/\/github\.com\/retrom-project\/[A-Za-z0-9._-]+$/u.test(value.repository) ||
    !/^[a-z0-9-]+$/u.test(value.adapterAbi) ||
    !Array.isArray(value.assets) || value.assets.length < 2 ||
    value.assets.length > (value.id === "mame" ? 256 : value.id === "crysirror" ? 32 : 12) ||
    (value.distribution ? !validCoreDistribution(value.distribution, value.id, value.assets) : !/^[0-9a-f]{40}$/u.test(value.upstreamCommit)) ||
    value.candidateArchive && !validCandidateArchive(value.candidateArchive)) {return false;}
  const names = new Set(), outputs = new Set();
  const runtimeDirectory = {kirikiri2: "kirikiri", onsyuri: "ons"}[value.id] ?? value.id;
  for (const asset of value.assets) {
    if (!exact(asset, ["filename", "output", "maxSizeBytes"]) || !/^[A-Za-z0-9._-]+$/u.test(asset.filename) ||
      !new RegExp(`^(runtime/${runtimeDirectory}|licenses/${value.id})/[A-Za-z0-9._-]+$`, "u").test(asset.output) ||
      !Number.isSafeInteger(asset.maxSizeBytes) || asset.maxSizeBytes < 1 ||
      asset.maxSizeBytes > (value.id === "mame" ? 512 : 128) * 1024 * 1024 ||
      names.has(asset.filename) || outputs.has(asset.output)) {return false;}
    names.add(asset.filename); outputs.add(asset.output);
  }
  const separatelyLicensed = value.id === "mkxp" && value.repository === "https://github.com/retrom-project/mkxp-z-libretro-emscripten" ||
    value.id === "easyrpg" && value.repository === "https://github.com/retrom-project/Player" && value.adapterAbi === "easyrpg-save" &&
    value.assets.length === 2 && ["easyrpg-player.js", "easyrpg-player.wasm"].every(filename => names.has(filename));
  return value.assets.some((asset) => asset.output.startsWith("licenses/")) || separatelyLicensed;
}
export async function stageCoreDevelopmentInput(source, directory, stage, repositoryRoot = new URL("../", import.meta.url)) {
  if (!validCoreDevelopmentInput(source) || !directory) {throw new Error("UNPUBLISHED_CORE_INPUT");}
  const descriptor = JSON.parse(await boundedRead(join(directory, "retrom-core-candidate.json"), 65536));
  if (!exact(descriptor, ["schemaVersion", "kind", "coreId", "repository", "branch", "commit", "dirty", "sourceTreeSha256", "adapterAbi", "files"]) ||
    descriptor.schemaVersion !== 1 || descriptor.kind !== "RETROM_CORE_CANDIDATE_V1" || descriptor.coreId !== source.id ||
    descriptor.repository !== source.repository || descriptor.adapterAbi !== source.adapterAbi ||
    !/^[0-9a-f]{40}$/u.test(descriptor.commit) || !/^[0-9a-f]{64}$/u.test(descriptor.sourceTreeSha256) ||
    typeof descriptor.dirty !== "boolean" || typeof descriptor.branch !== "string" || !descriptor.branch ||
    !Array.isArray(descriptor.files) || descriptor.files.length !== source.assets.length) {invalid();}
  const expected = [...source.assets.map((asset) => asset.filename), "retrom-core-candidate.json"].sort();
  if (JSON.stringify((await readdir(directory)).sort()) !== JSON.stringify(expected)) {invalid();}
  const outputs = new Set(), distributionOutputs = new Map();
  for (const asset of source.assets) {
    const file = descriptor.files.filter((entry) => entry?.filename === asset.filename);
    if (file.length !== 1 || !exact(file[0], ["filename", "sizeBytes", "sha256"])) {invalid();}
    const bytes = await boundedRead(join(directory, asset.filename), asset.maxSizeBytes);
    if (file[0].sizeBytes !== bytes.length || file[0].sha256 !== sha256(bytes)) {invalid();}
    const entries = source.distribution?.filename === asset.filename
      ? await expandCoreDistribution(source, bytes, repositoryRoot) : [[asset.output, bytes]];
    for (const [output, contents] of entries) {
      if (outputs.has(output)) {invalid();}
      outputs.add(output);
      if (source.distribution) {distributionOutputs.set(output, contents);}
      else {await publish(stage, output, contents);}
    }
  }
  await verifyPinnedCoreDirectory(source, directory, descriptor);
  for (const [output, contents] of distributionOutputs) {await publish(stage, output, contents);}
  return [...outputs];
}
async function publish(stage, output, contents) {
  const target = new URL(output, stage);
  await mkdir(new URL(".", target), {recursive: true});
  await writeFile(target, contents);
}
async function boundedRead(path, maximum) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size < 1 || info.size > maximum) {invalid();}
  return readFile(path);
}
function exact(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());
}
function invalid() {throw new Error("CORE_CANDIDATE_INVALID");}
