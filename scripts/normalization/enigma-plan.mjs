import {createHash} from "node:crypto";
import {mkdir, writeFile} from "node:fs/promises";
import {join, posix} from "node:path";
import {openContent, contentStream} from "../runtime-host-content.mjs";
import {requireLocator, safePath} from "../runtime-archive-input.mjs";
import {requireEnigma} from "./enigma-codec.mjs";
import {normalizationDestination as destination, verifyNormalizationSource as verifySource} from "./output.mjs";

const fact = file => ({logicalKey: file.logicalKey, sizeBytes: file.sizeBytes, sha256: file.sha256});
const compare = (a, b) => Buffer.from(a).compare(Buffer.from(b));

/**
 * Both Enigma loaders order packages by descending timestamp with stable ties
 * and keep the first virtual file for a case-insensitive path. Virtual files
 * beside the executable replace same-path physical files, never a package source,
 * unless Action 3 explicitly prefers an existing physical sibling on disk.
 */
export function enigmaVirtualRows(context, prefix, packages, sources) {
  packages.sort((a, b) => b.timestamp - a.timestamp);
  const virtualNames = new Set(), selected = [];
  for (const pack of packages) for (const row of pack.rows) {
    const key = row.name.toUpperCase(); if (virtualNames.has(key)) {continue;}
    virtualNames.add(key); selected.push({...row, sourceKey: pack.sourceKey});
  }
  const existing = new Map(), overrides = [];
  for (const item of context.files) {
    const key = item.logicalKey.toUpperCase(); requireEnigma(!existing.has(key), "CONFLICT"); existing.set(key, item.logicalKey);
  }
  const rows = [];
  for (const row of selected) {
    const target = prefix + row.name, key = target.toUpperCase(), old = existing.get(key);
    requireEnigma(safePath(target) && !sources.some(item => key === item.logicalKey.toUpperCase()), "PATH_INVALID");
    if (old && row.preservePhysical) {continue;}
    if (old) {overrides.push(old);}
    rows.push({...row, logicalKey: old ?? target});
  }
  return {rows, overrides};
}

async function candidateNamespaceKey(context, candidate, resource) {
  const sourceByKey = new Map(candidate.sources.map(item => [item.logicalKey, item]));
  const bySource = new Map();
  for (const row of candidate.rows) {
    const list = bySource.get(row.sourceKey) ?? [];
    list.push(row); bySource.set(row.sourceKey, list);
  }
  const digests = [];
  for (const item of candidate.sources) {
    const rows = bySource.get(item.logicalKey) ?? [];
    if (!rows.length) {continue;}
    const external = item.logicalKey !== candidate.file.logicalKey;
    if (external) {
      for (const row of rows) {
        const state = row.payloadState ? createHash("sha256").update(row.payloadState).digest("hex") : "plain";
        digests.push(`${row.name.toUpperCase()}:ext:${sourceByKey.get(row.sourceKey).sha256}:${row.offset}:${row.stored}:${row.sizeBytes}:${row.compressed ? 1 : 0}:${state}`);
      }
      continue;
    }
    const source = requireLocator(context, item);
    await verifySource(source, item.sha256, context.signal);
    const handle = await openContent(source);
    try {
      for (const row of rows) {
        const hash = createHash("sha256");
        let total = 0;
        for await (const chunk of resource(handle, source.sizeBytes, row, context.signal)) {
          total += chunk.length; hash.update(chunk);
        }
        requireEnigma(total === row.sizeBytes);
        digests.push(`${row.name.toUpperCase()}:${row.sizeBytes}:${hash.digest("hex")}`);
      }
    } finally {await handle.close();}
  }
  digests.sort(compare);
  return `${candidate.prefix.toUpperCase()}\0${digests.join("\n")}`;
}

function hasSiblingKirikiriGame(context, prefix, launcherKeys) {
  let hasExe = false, hasEntry = false;
  for (const file of context.files) {
    if (!file.logicalKey.startsWith(prefix) || file.logicalKey.split("/").includes(".retrom")) {continue;}
    if (launcherKeys.has(file.logicalKey)) {continue;}
    const rel = file.logicalKey.slice(prefix.length);
    if (rel.includes("/")) {continue;}
    if (/\.exe$/iu.test(rel)) {hasExe = true;}
    if (/^(?:data\.xp3|startup\.tjs)$/iu.test(rel)) {hasEntry = true;}
  }
  return hasExe && hasEntry;
}

/**
 * Coalesce duplicate launchers whose resolved virtual file namespaces are
 * byte-identical. For KiriKiri, isolate into `.retrom/patches/<exe>/` +
 * `.retrom/launches/<exe>.json` whenever 2+ distinct launchers exist OR a
 * single patch launcher sits alongside an original sibling game executable.
 */
export async function finalizeEnigmaPlans(context, candidates, format, resource) {
  if (!candidates.length) {return [];}
  const unique = new Map();
  if (candidates.length === 1) {
    unique.set("single", candidates[0]);
  } else {
    for (const candidate of candidates) {
      const key = await candidateNamespaceKey(context, candidate, resource);
      const existing = unique.get(key);
      if (!existing) {
        unique.set(key, candidate);
      } else if (compare(candidate.file.logicalKey, existing.file.logicalKey) < 0) {
        const aliases = [...(existing.evidence.coalescedLaunchers ?? []), existing.file.logicalKey];
        candidate.evidence.coalescedLaunchers = aliases;
        unique.set(key, candidate);
      } else {
        existing.evidence.coalescedLaunchers = [...(existing.evidence.coalescedLaunchers ?? []), candidate.file.logicalKey];
      }
    }
  }
  const distinct = [...unique.values()].sort((a, b) => compare(a.file.logicalKey, b.file.logicalKey));
  if (context.platformId !== "kirikiri") {return distinct;}
  const prefixes = new Set(distinct.map(item => item.prefix));
  if (prefixes.size !== 1) {return distinct;}
  const prefix = distinct[0].prefix;
  const launcherKeys = new Set(candidates.flatMap(item => item.sources.map(source => source.logicalKey)));
  if (distinct.length === 1 && !hasSiblingKirikiriGame(context, prefix, launcherKeys)) {return distinct;}
  const allSources = new Map();
  const outputs = new Set(), launches = [];
  for (const item of distinct) {
    const id = posix.basename(item.file.logicalKey);
    const relativeRoot = ".retrom/patches/" + id;
    const overlayRoot = prefix + relativeRoot;
    const manifest = prefix + ".retrom/launches/" + id + ".json";
    requireEnigma(relativeRoot.length <= 240 && item.rows.length > 0 && item.rows.length <= 10000, "LIMIT");
    for (const source of item.sources) {
      allSources.set(source.logicalKey, source);
      outputs.add(source.logicalKey);
    }
    const rows = item.rows.map(row => {
      const logicalKey = overlayRoot + "/" + row.name;
      requireEnigma(safePath(logicalKey), "PATH_INVALID");
      outputs.add(logicalKey);
      return {...row, logicalKey};
    });
    requireEnigma(safePath(manifest), "PATH_INVALID");
    outputs.add(manifest);
    launches.push({file: item.file, sources: item.sources, rows, overlayRoot, manifest, evidence: item.evidence});
  }
  const sources = [...allSources.values()].sort((a, b) => compare(a.logicalKey, b.logicalKey));
  const outputList = [...outputs].sort(compare);
  requireEnigma(new Set(outputList.map(key => key.toUpperCase())).size === outputList.length, "CONFLICT");
  return [{
    format,
    claims: sources.map(item => item.logicalKey),
    outputs: outputList,
    overrides: [],
    launchDomain: distinct[0].file.logicalKey,
    file: distinct[0].file,
    sources,
    rows: launches.flatMap(item => item.rows),
    launches,
    evidence: {multiLauncherIsolated: true, launchCount: launches.length},
  }];
}

/** Copy every package source unchanged, then stream its selected virtual files. */
export async function enigmaConvertPlan(context, plan, resource, auditPrefix, audit) {
  const files = [], sourceByKey = new Map();
  for (const item of plan.sources) {
    const source = requireLocator(context, item); await verifySource(source, item.sha256, context.signal);
    const copy = await destination(context, item.logicalKey, contentStream(source, {signal: context.signal}));
    if (copy.sha256 !== item.sha256 || copy.sizeBytes !== item.sizeBytes) {throw new Error("RUNTIME_CONTENT_CHANGED");}
    files.push(copy); sourceByKey.set(item.logicalKey, copy);
  }
  const bySource = new Map();
  for (const row of plan.rows) {
    const list = bySource.get(row.sourceKey) ?? [];
    list.push(row); bySource.set(row.sourceKey, list);
  }
  const writtenByKey = new Map();
  for (const item of plan.sources) {
    const rows = bySource.get(item.logicalKey) ?? [];
    if (!rows.length) {continue;}
    const source = requireLocator(context, item);
    const handle = await openContent(source);
    try {
      for (const row of rows) {
        const output = await destination(context, row.logicalKey, resource(handle, source.sizeBytes, row, context.signal));
        requireEnigma(output.sizeBytes === row.sizeBytes);
        files.push(output); writtenByKey.set(output.logicalKey, output);
      }
    } finally {await handle.close();}
    await verifySource(source, item.sha256, context.signal);
  }
  for (const launch of plan.launches ?? []) {
    const manifestBytes = Buffer.from(JSON.stringify({
      kind: "KIRIKIRI_RESOURCE_PATCH",
      version: 1,
      sourceFiles: launch.sources.map(item => fact(sourceByKey.get(item.logicalKey))),
      overlayRoot: launch.overlayRoot,
      resources: launch.rows.map(row => fact(writtenByKey.get(row.logicalKey))),
    }));
    requireEnigma(manifestBytes.length <= 256 * 1024, "LIMIT");
    files.push(await destination(context, launch.manifest, [manifestBytes]));
  }
  await mkdir(context.auditRoot, {recursive: true});
  await writeFile(join(context.auditRoot, auditPrefix + createHash("sha256").update(plan.file.logicalKey).digest("hex") + ".json"),
    JSON.stringify({format: plan.format, file: plan.file.logicalKey, sourceSha256: plan.file.sha256, ...plan.evidence, ...audit,
      extractedFiles: plan.rows.length, overrides: plan.overrides, nativeCodeExecuted: false}, null, 2));
  return files;
}
