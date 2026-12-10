import {posix} from "node:path";
import {requireLocator, safePath} from "../runtime-archive-input.mjs";
import {normalizationDestination} from "./output.mjs";
import {extractContainerRows, hasZIP, readZipEntries} from "./web-containers.mjs";

const maximumPatchEntries = 50_000;
const maximumManifestBytes = 8 * 1024 * 1024;
const fact = file => ({logicalKey: file.logicalKey, sizeBytes: file.sizeBytes, sha256: file.sha256});
const hasRetromSegment = path => path.split("/").some(part => part.toLowerCase() === ".retrom");
const hasNodeModulesSegment = path => path.split("/").some(part => part.toLowerCase() === "node_modules");

function projectRoots(files) {
  const roots = new Set();
  for (const file of files) {
    if (hasRetromSegment(file.logicalKey) || hasNodeModulesSegment(file.logicalKey)) {continue;}
    if (/(?:^|\/)index[^/]*\.html$/iu.test(file.logicalKey)) {
      roots.add(file.logicalKey.slice(0, file.logicalKey.lastIndexOf("/") + 1));
    }
  }
  return roots;
}

async function probe(input) {
  const roots = projectRoots(input.files);
  if (!roots.size) {return [];}
  const existing = new Set(input.files.map(file => file.logicalKey));
  const existingFolded = new Set(input.files.map(file => file.logicalKey.toLowerCase()));
  const seenStems = new Set();
  const plans = [];
  for (const file of input.files) {
    input.signal?.throwIfAborted();
    if (hasRetromSegment(file.logicalKey) || !/\.tpatch$/iu.test(file.logicalKey)) {continue;}
    const projectRoot = file.logicalKey.slice(0, file.logicalKey.lastIndexOf("/") + 1);
    if (!roots.has(projectRoot)) {continue;}
    const stem = posix.basename(file.logicalKey).replace(/\.tpatch$/iu, "");
    if (!stem || stem === "." || stem === ".." || stem.toLowerCase() === ".retrom") {throw new Error("RUNTIME_TPATCH_INVALID");}
    const stemKey = `${projectRoot}${stem}`.toLowerCase();
    if (seenStems.has(stemKey)) {throw new Error("RUNTIME_NORMALIZATION_CONFLICT");}
    seenStems.add(stemKey);
    const relativeRoot = `.retrom/patches/${stem}`;
    if (relativeRoot.length > 240) {throw new Error("RUNTIME_TPATCH_INVALID");}
    const overlayRoot = `${projectRoot}${relativeRoot}`;
    const manifest = `${projectRoot}.retrom/launches/${stem}.json`;
    if (existing.has(manifest)) {continue;}
    if (existingFolded.has(manifest.toLowerCase())) {throw new Error("RUNTIME_NORMALIZATION_CONFLICT");}
    const source = requireLocator(input, file);
    if (!await hasZIP(source)) {throw new Error("RUNTIME_TPATCH_INVALID");}
    const rawRows = await readZipEntries(source, file.sizeBytes, {allowPrefix: false, errorCode: "RUNTIME_TPATCH_INVALID"});
    if (rawRows.length > maximumPatchEntries || rawRows.some(row => hasRetromSegment(row.logicalKey))) {
      throw new Error("RUNTIME_TPATCH_INVALID");
    }
    const rows = rawRows.map(row => ({...row, logicalKey: `${overlayRoot}/${row.logicalKey}`}));
    const outputs = [manifest, ...rows.map(row => row.logicalKey)];
    if (!outputs.every(safePath) || new Set(outputs.map(path => path.toLowerCase())).size !== outputs.length) {
      throw new Error("RUNTIME_NORMALIZATION_CONFLICT");
    }
    plans.push({
      format: "tyranoscript-tpatch",
      claims: [file.logicalKey],
      preserveClaims: true,
      outputs,
      file,
      stem,
      overlayRoot,
      manifest,
      rows,
    });
  }
  return plans;
}

async function convert(input, plan) {
  const extracted = await extractContainerRows(input, requireLocator(input, plan.file), plan.file, plan.rows);
  const resources = extracted.map(fact);
  const manifestBytes = Buffer.from(JSON.stringify({
    kind: "TYRANOSCRIPT_RESOURCE_PATCH",
    version: 1,
    sourceFiles: [fact(plan.file)],
    overlayRoot: plan.overlayRoot,
    resources,
  }));
  if (manifestBytes.length > maximumManifestBytes) {throw new Error("RUNTIME_TPATCH_LIMIT");}
  const manifestFile = await normalizationDestination(input, plan.manifest, [manifestBytes]);
  return {
    files: [...extracted, manifestFile],
    summary: {
      archiveCount: 1,
      verifiedEntries: resources.length,
      details: [{code: "STATIC_RESOURCE_PATCH", file: plan.file.logicalKey, member: plan.manifest}],
    },
  };
}

export const tyranoScriptTpatch = Object.freeze({
  id: "tyranoscript-tpatch",
  phase: "resource",
  version: 1,
  priority: 200,
  platforms: ["tyranoscript"],
  formats: ["tyranoscript-tpatch"],
  probe,
  convert,
});
