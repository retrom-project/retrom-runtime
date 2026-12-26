import {createHash} from "node:crypto";
import {mkdir, writeFile} from "node:fs/promises";
import {join, posix} from "node:path";
import {openContent, contentStream} from "../runtime-host-content.mjs";
import {requireLocator, safePath} from "../runtime-archive-input.mjs";
import {requireMolebox} from "./molebox-codec.mjs";
import {inspectMolebox, moleboxResourceBlocks as resourceBlocks} from "./molebox-vfs.mjs";
import {normalizationDestination as destination, verifyNormalizationSource as verifySource} from "./output.mjs";
import {
  buildOverlayManifestBytes,
  detectOverlayFontPath,
  detectOverlayTextEncoding,
  hasEncryptedBgiScriptOverlay,
  makeOverlayPaths,
  overlayPlatformSpec,
  readStreamHead,
} from "./overlay-manifest.mjs";

const compare = (a, b) => Buffer.from(a).compare(Buffer.from(b));
const folded = value => value.toUpperCase();
const rootOf = file => file.logicalKey.slice(0, file.logicalKey.lastIndexOf("/") + 1);
async function namespaceView(context, plan) {
  const source = requireLocator(context, plan.file), entries = new Map();
  await verifySource(source, plan.file.sha256, context.signal);
  for (const row of plan.rows) {
    const hash = createHash("sha256");
    for await (const bytes of resourceBlocks(context, source, row)) {hash.update(bytes);}
    entries.set(row.hash, {flags: row.flags, name: row.name, sha256: hash.digest("hex")});
  }
  await verifySource(source, plan.file.sha256, context.signal);
  return {plan, entries, root: folded(rootOf(plan.file))};
}
function covers(outer, inner) {
  if (outer.root !== inner.root || outer.entries.size < inner.entries.size) {return false;}
  let executable = false;
  for (const [hash, row] of inner.entries) {
    const other = outer.entries.get(hash);
    if (!other || other.flags !== row.flags || other.name !== row.name || other.sha256 !== row.sha256) {return false;}
    executable ||= Boolean(row.flags & 0x10);
  }
  return executable;
}
async function selectNamespaces(context, plans) {
  if (plans.length < 2) {return plans;}
  const views = [];
  for (const plan of plans) {views.push(await namespaceView(context, plan));}
  // A shared executable and byte-identical inherited resources prove the same
  // launch environment. Mere row counts, names or package sizes do not.
  const selected = views.filter(view => !views.some(other => other !== view && covers(other, view) &&
    (other.entries.size > view.entries.size || compare(other.plan.file.logicalKey, view.plan.file.logicalKey) < 0)));
  for (const view of selected) {
    const aliases = views.filter(other => other !== view && covers(view, other)).map(other => other.plan.file.logicalKey);
    if (aliases.length) {view.plan.evidence.coalescedLaunchers = aliases;}
  }
  return selected.map(view => view.plan);
}
function buildIsolatedOverlayPlan(context, spec, candidates) {
  const sorted = [...candidates].sort((a, b) => compare(a.file.logicalKey, b.file.logicalKey));
  const outputs = new Set(), launches = [];
  for (const cand of sorted) {
    const namedRows = cand.index.rows.filter(row => row.name !== null);
    if (!namedRows.length) {continue;}
    const projectRoot = spec.resolveRoot(context.files, rootOf(cand.file));
    const id = posix.basename(cand.file.logicalKey);
    const {overlayRoot, manifest} = makeOverlayPaths(projectRoot, id);
    requireMolebox(namedRows.length <= 10000, "RUNTIME_MOLEBOX_LIMIT");
    outputs.add(cand.file.logicalKey);
    const rows = namedRows.map(row => {
      const logicalKey = `${overlayRoot}/${row.name}`;
      requireMolebox(safePath(logicalKey), "RUNTIME_MOLEBOX_PATH_INVALID");
      outputs.add(logicalKey);
      return {...row, logicalKey};
    });
    outputs.add(manifest);
    launches.push({file: cand.file, projectRoot, rows, overlayRoot, manifest, evidence: cand.index.evidence});
  }
  if (!launches.length) {return [];}
  const outputList = [...outputs].sort(compare);
  requireMolebox(new Set(outputList.map(folded)).size === outputList.length, "RUNTIME_NORMALIZATION_CONFLICT");
  return [{
    format: "molebox4-steelbox",
    claims: launches.map(launch => launch.file.logicalKey),
    outputs: outputList,
    overrides: [],
    launchDomain: launches[0].file.logicalKey,
    isolated: true,
    file: launches[0].file,
    launches,
    rows: launches.flatMap(launch => launch.rows),
    evidence: {multiLauncherIsolated: true, launchCount: launches.length},
  }];
}
async function probe(context) {
  const spec = overlayPlatformSpec(context.platformId);
  if (spec?.alwaysIsolate) {
    const candidates = [];
    for (const file of context.files.filter(file => /\.exe$/iu.test(file.logicalKey))) {
      context.signal?.throwIfAborted();
      const source = requireLocator(context, file), handle = await openContent(source);
      let index;
      try {index = await inspectMolebox(handle, source.sizeBytes, context.signal);} finally {await handle.close();}
      if (!index) {continue;}
      if (context.platformId === "bgi") {
        const namedRows = index.rows.filter(row => row.name !== null);
        if (await hasEncryptedBgiScriptOverlay(namedRows, row => readStreamHead(resourceBlocks(context, source, row)))) {continue;}
      }
      candidates.push({file, index});
    }
    return buildIsolatedOverlayPlan(context, spec, candidates);
  }
  const plans = [];
  for (const file of context.files.filter(file => /\.exe$/iu.test(file.logicalKey))) {
    context.signal?.throwIfAborted();
    const source = requireLocator(context, file), handle = await openContent(source);
    let index;
    try {index = await inspectMolebox(handle, source.sizeBytes, context.signal);} finally {await handle.close();}
    if (!index) {continue;}
    const prefix = file.logicalKey.includes("/") ? file.logicalKey.slice(0, file.logicalKey.lastIndexOf("/") + 1) : "";
    const existing = new Map();
    for (const item of context.files) {
      const key = folded(item.logicalKey); requireMolebox(!existing.has(key), "RUNTIME_NORMALIZATION_CONFLICT"); existing.set(key, item.logicalKey);
    }
    const overrides = [];
    const privateRoot = prefix + ".retrom-molebox/" + createHash("sha256").update(file.logicalKey).digest("hex") + "/";
    const rows = index.rows.map(row => {
      const self = row.name !== null && folded(prefix + row.name) === folded(file.logicalKey);
      const target = row.name === null || self ? privateRoot + row.hash + (row.flags & 0x10 ? ".exe" : ".bin") : prefix + row.name;
      requireMolebox(safePath(target), "RUNTIME_MOLEBOX_PATH_INVALID");
      const previous = existing.get(folded(target));
      requireMolebox(!target.startsWith(privateRoot) || !previous, "RUNTIME_NORMALIZATION_CONFLICT");
      if (previous) {overrides.push(previous);}
      return {...row, logicalKey: previous ?? target};
    });
    const namespace = rows.some(row => row.logicalKey.startsWith(privateRoot)) ? {
      path: privateRoot + "index.json", kind: "molebox4-steelbox", source: file.logicalKey,
      entries: rows.map(row => ({hash: row.hash, flags: row.flags, path: row.logicalKey})),
      directories: [...new Set(rows.map(row => row.directory).filter(Boolean))],
    } : null;
    if (namespace) {requireMolebox(!context.files.some(item => folded(item.logicalKey).startsWith(folded(prefix + ".retrom-molebox/"))),
      "RUNTIME_NORMALIZATION_CONFLICT");}
    const outputs = [file.logicalKey, ...rows.map(row => row.logicalKey), ...(namespace ? [namespace.path] : [])];
    requireMolebox(new Set(outputs.map(folded)).size === outputs.length, "RUNTIME_NORMALIZATION_CONFLICT");
    plans.push({format: "molebox4-steelbox", claims: [file.logicalKey], outputs, overrides,
      launchDomain: file.logicalKey, file, rows, namespace, evidence: index.evidence});
  }
  return selectNamespaces(context, plans);
}
async function convertIsolated(context, plan) {
  const spec = overlayPlatformSpec(context.platformId);
  const files = [];
  for (const launch of plan.launches) {
    const source = requireLocator(context, launch.file);
    await verifySource(source, launch.file.sha256, context.signal);
    const copy = await destination(context, launch.file.logicalKey, contentStream(source, {signal: context.signal}));
    requireMolebox(copy.sizeBytes === launch.file.sizeBytes && copy.sha256 === launch.file.sha256, "RUNTIME_CONTENT_CHANGED");
    files.push(copy);
    const written = [];
    for (const row of launch.rows) {
      const output = await destination(context, row.logicalKey, resourceBlocks(context, source, row));
      requireMolebox(output.sizeBytes === row.sizeBytes);
      files.push(output);
      written.push(output);
    }
    await verifySource(source, launch.file.sha256, context.signal);
    const fontPath = detectOverlayFontPath(written, launch.projectRoot, spec.fontExtensions);
    const textEncoding = await detectOverlayTextEncoding(spec, written, fontPath, context.signal);
    const manifestBytes = buildOverlayManifestBytes({
      spec,
      projectRoot: launch.projectRoot,
      overlayRoot: launch.overlayRoot,
      writtenFiles: written,
      sourceFiles: [copy],
      textEncoding,
      fontPath,
    });
    files.push(await destination(context, launch.manifest, [manifestBytes]));
  }
  await mkdir(context.auditRoot, {recursive: true});
  const auditName = createHash("sha256").update(plan.file.logicalKey).digest("hex");
  await writeFile(join(context.auditRoot, "molebox-" + auditName + ".json"), JSON.stringify({
    file: plan.file.logicalKey, sourceSHA256: plan.file.sha256, format: plan.format, ...plan.evidence,
    extractedFiles: plan.rows.length, nativeCodeExecuted: false,
  }, null, 2));
  return {files, summary: {archiveCount: plan.launches.length, verifiedEntries: plan.rows.length, details: []}};
}
async function convert(context, plan) {
  if (plan.isolated) {return convertIsolated(context, plan);}
  const source = requireLocator(context, plan.file);
  await verifySource(source, plan.file.sha256, context.signal);
  const files = [await destination(context, plan.file.logicalKey, contentStream(source, {signal: context.signal}))];
  requireMolebox(files[0].sizeBytes === plan.file.sizeBytes && files[0].sha256 === plan.file.sha256, "RUNTIME_CONTENT_CHANGED");
  for (const row of plan.rows) {
    const output = await destination(context, row.logicalKey, resourceBlocks(context, source, row));
    requireMolebox(output.sizeBytes === row.sizeBytes); files.push(output);
  }
  if (plan.namespace) {
    const {path, ...value} = plan.namespace;
    files.push(await destination(context, path, [Buffer.from(JSON.stringify(value))]));
  }
  await verifySource(source, plan.file.sha256, context.signal);
  const audit = {file: plan.file.logicalKey, sourceSHA256: plan.file.sha256, format: plan.format, ...plan.evidence,
    extractedFiles: plan.rows.length, verifiedBlocks: plan.rows.reduce((sum, row) => sum + row.blocks.length, 0),
    overrides: plan.overrides, nativeCodeExecuted: false};
  const auditName = createHash("sha256").update(plan.file.logicalKey).digest("hex");
  await mkdir(context.auditRoot, {recursive: true});
  await writeFile(join(context.auditRoot, "molebox-" + auditName + ".json"), JSON.stringify(audit, null, 2));
  return {files, summary: {archiveCount: 1, verifiedEntries: plan.rows.length, details: []}};
}

export const molebox4 = Object.freeze({id: "molebox4-steelbox", version: 1, phase: "container", priority: 100,
  platforms: ["kirikiri", "bgi"], formats: ["molebox4-steelbox"], probe, convert});
