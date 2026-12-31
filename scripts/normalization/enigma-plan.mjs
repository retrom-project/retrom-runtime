import {createHash} from "node:crypto";
import {mkdir, writeFile} from "node:fs/promises";
import {join, posix} from "node:path";
import {openContent, contentStream} from "../runtime-host-content.mjs";
import {requireLocator, safePath} from "../runtime-archive-input.mjs";
import {requireEnigma} from "./enigma-codec.mjs";
import {normalizationDestination as destination, verifyNormalizationSource as verifySource} from "./output.mjs";
import {
  buildOverlayManifestBytes,
  detectOverlayFontPath,
  detectOverlayTextEncoding,
  detectQlieOverlayOptions,
  hasEncryptedBgiScriptOverlay,
  hasIncompatibleQlieOverlayPayload,
  makeOverlayPaths,
  overlayPlatformSpec,
  readStreamHead,
} from "./overlay-manifest.mjs";
import {buildCp932CodepageTable, parseUifCharacterSubstitution} from "./uif-codepage.mjs";

const compare = (a, b) => Buffer.from(a).compare(Buffer.from(b));
const CODEPAGE_REL = "metadata/text-codepage.bin";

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

async function readVirtualRowBytes(context, row, sources, resource) {
  const sourceItem = sources.find(item => item.logicalKey === row.sourceKey);
  if (!sourceItem) {return null;}
  const source = requireLocator(context, sourceItem);
  const handle = await openContent(source);
  try {
    const chunks = [];
    for await (const chunk of resource(handle, source.sizeBytes, row, context.signal)) {chunks.push(chunk);}
    return Buffer.concat(chunks);
  } finally {await handle.close();}
}

async function candidateNamespaceKey(context, candidate, resource, namespaceRoot = candidate.prefix) {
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
  return `${namespaceRoot.toUpperCase()}\0${digests.join("\n")}`;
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

function uniqueLaunchId(baseId, usedIds) {
  let candidate = baseId;
  let seq = 2;
  while (usedIds.has(candidate.toUpperCase())) {
    candidate = `${baseId}-${seq++}`;
  }
  usedIds.add(candidate.toUpperCase());
  return candidate;
}

async function isIncompatibleCandidate(context, candidate, resource) {
  if (context.platformId !== "bgi" && context.platformId !== "qlie") {return false;}
  const sourceByKey = new Map(candidate.sources.map(item => [item.logicalKey, item]));
  const handles = new Map();
  const readHead = maxBytes => async row => {
    const item = sourceByKey.get(row.sourceKey);
    if (!item) {return null;}
    const locator = requireLocator(context, item);
    let handle = handles.get(item.logicalKey);
    if (!handle) {
      handle = await openContent(locator);
      handles.set(item.logicalKey, handle);
    }
    return readStreamHead(resource(handle, locator.sizeBytes, row, context.signal), maxBytes);
  };
  try {
    return context.platformId === "bgi"
      ? await hasEncryptedBgiScriptOverlay(candidate.rows, readHead(32))
      : await hasIncompatibleQlieOverlayPayload(candidate.rows, readHead(4096));
  } finally {
    for (const handle of handles.values()) {await handle.close();}
  }
}

/**
 * Coalesce duplicate launchers whose resolved virtual file namespaces are
 * byte-identical. For overlay-capable platforms (KiriKiri, BGI, ShiinaRio,
 * CatSystem2, YU-RIS, QLIE), isolate into `<projectRoot>.retrom/patches/<id>/` +
 * `<projectRoot>.retrom/launches/<id>.json`.
 */
export async function finalizeEnigmaPlans(context, candidates, format, resource) {
  if (!candidates.length) {return [];}
  const filtered = [];
  for (const candidate of candidates) {
    if (await isIncompatibleCandidate(context, candidate, resource)) {continue;}
    filtered.push(candidate);
  }
  if (!filtered.length) {return [];}
  const spec = overlayPlatformSpec(context.platformId);
  const unique = new Map();
  if (filtered.length === 1) {
    unique.set("single", filtered[0]);
  } else {
    for (const candidate of filtered) {
      const namespaceRoot = spec?.alwaysIsolate ? spec.resolveRoot(context.files, candidate.prefix) : candidate.prefix;
      const key = await candidateNamespaceKey(context, candidate, resource, namespaceRoot);
      const existing = unique.get(key);
      if (!existing) {
        unique.set(key, candidate);
      } else {
        const candAtRoot = candidate.prefix === namespaceRoot ? 0 : 1;
        const existAtRoot = existing.prefix === namespaceRoot ? 0 : 1;
        if (candAtRoot < existAtRoot || (candAtRoot === existAtRoot && compare(candidate.file.logicalKey, existing.file.logicalKey) < 0)) {
          const aliases = [...(existing.evidence.coalescedLaunchers ?? []), existing.file.logicalKey];
          candidate.evidence.coalescedLaunchers = aliases;
          unique.set(key, candidate);
        } else {
          existing.evidence.coalescedLaunchers = [...(existing.evidence.coalescedLaunchers ?? []), candidate.file.logicalKey];
        }
      }
    }
  }
  const distinct = [...unique.values()].sort((a, b) => compare(a.file.logicalKey, b.file.logicalKey));
  if (!spec) {return distinct;}
  if (!spec.alwaysIsolate) {
    const prefixes = new Set(distinct.map(item => item.prefix));
    if (prefixes.size !== 1) {return distinct;}
    const launcherKeys = new Set(filtered.flatMap(item => item.sources.map(source => source.logicalKey)));
    if (distinct.length === 1 && !hasSiblingKirikiriGame(context, distinct[0].prefix, launcherKeys)) {return distinct;}
  }
  const allSources = new Map();
  const outputs = new Set(), launches = [], usedIds = new Set();
  for (const item of distinct) {
    const projectRoot = spec.resolveRoot(context.files, item.prefix);
    const id = uniqueLaunchId(posix.basename(item.file.logicalKey), usedIds);
    const {overlayRoot, manifest} = makeOverlayPaths(projectRoot, id);
    requireEnigma(item.rows.length > 0 && item.rows.length <= 10000, "LIMIT");
    for (const source of item.sources) {
      allSources.set(source.logicalKey, source);
      outputs.add(source.logicalKey);
    }
    const rows = item.rows.map(row => {
      const logicalKey = `${overlayRoot}/${row.name}`;
      requireEnigma(safePath(logicalKey), "PATH_INVALID");
      outputs.add(logicalKey);
      return {...row, logicalKey};
    });
    let uifCodepage = null;
    if (spec.supportsUifCodepage) {
      const uifRow = item.rows.find(row => /^uif_config\.json$/iu.test(row.name) && row.sizeBytes > 0 && row.sizeBytes <= 1024 * 1024);
      if (uifRow) {
        const uifBytes = await readVirtualRowBytes(context, uifRow, item.sources, resource);
        const sub = parseUifCharacterSubstitution(uifBytes);
        if (sub) {
          const codepageKey = `${overlayRoot}/${CODEPAGE_REL}`;
          requireEnigma(safePath(codepageKey), "PATH_INVALID");
          outputs.add(codepageKey);
          uifCodepage = {codepageKey, sources: sub.sources, targets: sub.targets};
        }
      }
    }
    outputs.add(manifest);
    launches.push({file: item.file, projectRoot, sources: item.sources, rows, overlayRoot, manifest, uifCodepage, evidence: item.evidence});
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
  const spec = overlayPlatformSpec(context.platformId);
  for (const launch of plan.launches ?? []) {
    const launchWritten = launch.rows.map(row => writtenByKey.get(row.logicalKey));
    let textCodepagePath;
    let textEncoding;
    if (launch.uifCodepage) {
      const codepageBytes = buildCp932CodepageTable(launch.uifCodepage.sources, launch.uifCodepage.targets);
      const codepageFile = await destination(context, launch.uifCodepage.codepageKey, [codepageBytes]);
      files.push(codepageFile);
      launchWritten.push(codepageFile);
      textCodepagePath = launch.uifCodepage.codepageKey;
      textEncoding = "cp932";
    }
    const fontPath = detectOverlayFontPath(launchWritten, launch.projectRoot, spec.fontExtensions);
    let gbkWrappers;
    if (!textEncoding) {
      if (spec.kind === "QLIE_RESOURCE_PATCH") {
        ({textEncoding, gbkWrappers} = await detectQlieOverlayOptions(launchWritten, fontPath, context.signal));
      } else {
        textEncoding = await detectOverlayTextEncoding(spec, launchWritten, fontPath, context.signal);
      }
    }
    const manifestBytes = buildOverlayManifestBytes({
      spec,
      projectRoot: launch.projectRoot,
      overlayRoot: launch.overlayRoot,
      writtenFiles: launchWritten,
      sourceFiles: launch.sources.map(item => sourceByKey.get(item.logicalKey)),
      textEncoding,
      textCodepagePath,
      fontPath,
      gbkWrappers,
    });
    files.push(await destination(context, launch.manifest, [manifestBytes]));
  }
  await mkdir(context.auditRoot, {recursive: true});
  await writeFile(join(context.auditRoot, auditPrefix + createHash("sha256").update(plan.file.logicalKey).digest("hex") + ".json"),
    JSON.stringify({format: plan.format, file: plan.file.logicalKey, sourceSha256: plan.file.sha256, ...plan.evidence, ...audit,
      extractedFiles: plan.rows.length, overrides: plan.overrides, nativeCodeExecuted: false}, null, 2));
  return files;
}
