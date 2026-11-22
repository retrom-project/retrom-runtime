import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {readDeterministicTarGz} from "./provider-bundle.mjs";

const path = /^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*$/u;
const digest = /^[a-f0-9]{64}$/u;

export function validCoreDistribution(distribution, id, assets) {
  return exact(distribution, "filename,layout,manifest,maxExpandedBytes") &&
    /^[a-z0-9][a-z0-9._-]*\.tar\.gz$/u.test(distribution.filename) &&
    /^[a-z][a-z0-9._-]*\.json$/u.test(distribution.manifest) &&
    /^src\//u.test(distribution.layout) && path.test(distribution.layout) && distribution.layout.endsWith(".json") &&
    Number.isSafeInteger(distribution.maxExpandedBytes) && distribution.maxExpandedBytes >= 1024 &&
    distribution.maxExpandedBytes <= 256 * 1024 * 1024 &&
    assets.some(file => file?.filename === distribution.filename && file.output === `runtime/${id}/${distribution.filename}`);
}

export async function expandCoreDistribution(source, archive, repositoryRoot) {
  const distribution = source.distribution;
  const layout = parse(await readFile(new URL(distribution.layout, repositoryRoot)));
  if (!exact(layout, "browser,support") || !Array.isArray(layout.browser) || !Array.isArray(layout.support) ||
    !layout.browser.length || !layout.support.length) {invalid();}
  const paths = [...layout.browser, ...layout.support];
  if (paths.length > 2048 || paths.some(name => typeof name !== "string" || !path.test(name)) ||
    paths.includes(distribution.manifest) || new Set(paths.map(name => name.toLowerCase())).size !== paths.length) {invalid();}
  let files;
  try {
    files = new Map(readDeterministicTarGz(archive, {maxOutputLength: distribution.maxExpandedBytes, allowRecordPadding: true}));
  } catch {invalid();}
  const manifestBytes = files.get(distribution.manifest);
  if (!manifestBytes || manifestBytes.length > 1024 * 1024 || files.size !== paths.length + 1) {invalid();}
  const manifest = parse(manifestBytes);
  if (!exact(manifest, "files,format") || manifest.format !== source.adapterAbi ||
    !Array.isArray(manifest.files) || manifest.files.length !== paths.length) {invalid();}
  const expected = new Set(paths);
  for (const record of manifest.files) {
    const bytes = files.get(record?.path);
    if (!exact(record, "path,sha256,size") || !expected.delete(record.path) || !bytes?.length ||
      record.size !== bytes.length || !digest.test(record.sha256) ||
      createHash("sha256").update(bytes).digest("hex") !== record.sha256) {invalid();}
  }
  const browserRoot = `runtime/${source.id}`;
  const supportRoot = `licenses/${source.id}/distribution`;
  return [
    ...layout.browser.map(name => [`${browserRoot}/${name}`, files.get(name)]),
    ...[...layout.support, distribution.manifest].map(name => [`${supportRoot}/${name}`, files.get(name)]),
  ];
}

function parse(bytes) {
  try {return JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(bytes));} catch {invalid();}
}

function exact(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value) && Object.keys(value).sort().join() === keys;
}

function invalid() {throw new Error("CORE_DISTRIBUTION_INVALID");}
