import {createHash} from "node:crypto";
import {mkdir, writeFile} from "node:fs/promises";
import {join, posix} from "node:path";
import {openContent, contentStream} from "../runtime-host-content.mjs";
import {requireLocator, safePath} from "../runtime-archive-input.mjs";
import {moleboxLimits, requireMolebox} from "./molebox-codec.mjs";
import {inspectMolebox2Exe, inspectMolebox2Package, molebox2Resource} from "./molebox2-codec.mjs";
import {normalizationDestination as destination, verifyNormalizationSource as verifySource} from "./output.mjs";
import {
  buildOverlayManifestBytes,
  hasEncryptedBgiScriptOverlay,
  makeOverlayPaths,
  overlayPlatformSpec,
  readStreamHead,
} from "./overlay-manifest.mjs";

const compare = (a, b) => Buffer.from(a).compare(Buffer.from(b));
const rootOf = key => key.slice(0, key.lastIndexOf("/") + 1);

function wildcardToRegex(prefix, mask) {
  const rel = mask.replace(/\\/gu, "/");
  if (!rel || rel.includes("/") || rel === "." || rel === "..") {return null;}
  const pattern = "^" + (prefix + rel).replace(/[.*+?^${}()|[\]\\]/gu, ch => ch === "*" ? "[^/]*" : ch === "?" ? "[^/]" : "\\" + ch) + "$";
  return new RegExp(pattern, "iu");
}

function candidateExternalFiles(context, exeFile, prefix, profile) {
  const candidates = new Map();
  const add = file => {
    if (file.logicalKey !== exeFile.logicalKey && !file.logicalKey.split("/").includes(".retrom")) {
      candidates.set(file.logicalKey, file);
    }
  };
  if (profile.packageName && !/[\\/]/u.test(profile.packageName)) {
    const target = (prefix + profile.packageName).toLowerCase();
    for (const file of context.files) {
      if (file.logicalKey.toLowerCase() === target) {add(file);}
    }
  }
  const maskRe = profile.externalMask ? wildcardToRegex(prefix, profile.externalMask) : null;
  if (maskRe) {
    for (const file of context.files) {
      if (maskRe.test(file.logicalKey)) {add(file);}
    }
  }
  return [...candidates.values()].sort((a, b) => compare(a.logicalKey, b.logicalKey));
}

async function resolveLauncherPackages(context, exeFile, prefix, profile) {
  const matched = [];
  const exeLocator = requireLocator(context, exeFile);
  const exeHandle = await openContent(exeLocator);
  try {
    const inline = await inspectMolebox2Package(exeHandle, exeLocator.sizeBytes, profile, context.signal, {inlineExe: true});
    if (inline) {matched.push({sourceFile: exeFile, ...inline});}
  } finally {await exeHandle.close();}

  for (const extFile of candidateExternalFiles(context, exeFile, prefix, profile)) {
    context.signal?.throwIfAborted();
    if (matched.length >= moleboxLimits.packages) {break;}
    const extLocator = requireLocator(context, extFile);
    const extHandle = await openContent(extLocator);
    try {
      const found = await inspectMolebox2Package(extHandle, extLocator.sizeBytes, profile, context.signal);
      if (found) {matched.push({sourceFile: extFile, ...found});}
    } finally {await extHandle.close();}
  }
  return matched;
}

function mergePackageRows(packages) {
  const seen = new Set(), rows = [];
  for (const pack of packages) {
    for (const row of pack.rows) {
      const key = row.name.toUpperCase();
      if (seen.has(key)) {continue;}
      seen.add(key);
      rows.push({...row, sourceFile: pack.sourceFile});
    }
  }
  requireMolebox(rows.length <= moleboxLimits.entries, "RUNTIME_MOLEBOX_LIMIT");
  return rows;
}

function hasSiblingBaseGame(context, prefix, launcherKeys) {
  for (const file of context.files) {
    if (!file.logicalKey.startsWith(prefix) || file.logicalKey.split("/").includes(".retrom")) {continue;}
    if (launcherKeys.has(file.logicalKey)) {continue;}
    const rel = file.logicalKey.slice(prefix.length);
    if (!rel.includes("/") && /\.(?:exe|xp3)$/iu.test(rel)) {return true;}
  }
  return false;
}

async function candidateDigest(context, candidate) {
  const parts = [];
  const bySource = new Map();
  for (const row of candidate.rows) {
    if (!bySource.has(row.sourceFile.logicalKey)) {bySource.set(row.sourceFile.logicalKey, []);}
    bySource.get(row.sourceFile.logicalKey).push(row);
  }
  for (const [sourceKey, rows] of bySource) {
    const sourceFile = rows[0].sourceFile;
    if (sourceKey !== candidate.file.logicalKey) {
      for (const row of rows) {
        parts.push(`${row.name.toUpperCase()}:ext:${sourceFile.sha256}:${row.dataOffset}:${row.sizeBytes}:${row.flags}`);
      }
      continue;
    }
    const locator = requireLocator(context, sourceFile);
    const handle = await openContent(locator);
    try {
      for (const row of rows) {
        const hash = createHash("sha256");
        for await (const chunk of molebox2Resource(handle, locator.sizeBytes, row, candidate.profile, context.signal)) {
          hash.update(chunk);
        }
        parts.push(`${row.name.toUpperCase()}:${row.sizeBytes}:${hash.digest("hex")}`);
      }
    } finally {await handle.close();}
  }
  parts.sort(compare);
  return `${candidate.prefix.toUpperCase()}\0${parts.join("\n")}`;
}

async function coalesceCandidates(context, candidates) {
  if (candidates.length < 2) {return candidates;}
  const unique = new Map();
  for (const cand of candidates) {
    const key = await candidateDigest(context, cand);
    const prev = unique.get(key);
    if (!prev || compare(cand.file.logicalKey, prev.file.logicalKey) < 0) {unique.set(key, cand);}
  }
  return [...unique.values()].sort((a, b) => compare(a.file.logicalKey, b.file.logicalKey));
}

function buildIsolatedPlans(context, spec, candidates) {
  const plans = [];
  for (const cand of candidates) {
    const projectRoot = spec.resolveRoot(context.files, cand.prefix);
    const id = posix.basename(cand.file.logicalKey);
    const {overlayRoot, manifest} = makeOverlayPaths(projectRoot, id);
    requireMolebox(cand.rows.length > 0 && cand.rows.length <= 10000, "RUNTIME_MOLEBOX_LIMIT");
    const rows = cand.rows.map(row => {
      const logicalKey = `${overlayRoot}/${row.name}`;
      requireMolebox(safePath(logicalKey), "RUNTIME_MOLEBOX_PATH_INVALID");
      return {...row, logicalKey};
    });
    const claimSet = new Set([cand.file.logicalKey, ...cand.sources.map(file => file.logicalKey)]);
    const claims = [...claimSet].sort(compare);
    const outputs = [...claims, ...rows.map(row => row.logicalKey), manifest];
    requireMolebox(new Set(outputs.map(k => k.toUpperCase())).size === outputs.length, "RUNTIME_NORMALIZATION_CONFLICT");
    plans.push({
      format: cand.profile.format,
      claims,
      outputs,
      isolated: true,
      projectRoot,
      file: cand.file,
      sources: cand.sources,
      profile: cand.profile,
      rows,
      overlayRoot,
      manifest,
    });
  }
  return plans;
}

function buildDirectPlan(context, cand) {
  const existing = new Map();
  for (const item of context.files) {
    const key = item.logicalKey.toUpperCase();
    requireMolebox(!existing.has(key), "RUNTIME_NORMALIZATION_CONFLICT");
    existing.set(key, item.logicalKey);
  }
  const claims = [...new Set([cand.file.logicalKey, ...cand.sources.map(file => file.logicalKey)])].sort(compare);
  const overrides = [], rows = [];
  for (const row of cand.rows) {
    const target = cand.prefix + row.name, key = target.toUpperCase(), old = existing.get(key);
    requireMolebox(safePath(target) && !claims.some(c => c.toUpperCase() === key), "RUNTIME_MOLEBOX_PATH_INVALID");
    if (old) {overrides.push(old);}
    rows.push({...row, logicalKey: old ?? target});
  }
  const outputs = [...claims, ...rows.map(row => row.logicalKey)];
  requireMolebox(new Set(outputs.map(k => k.toUpperCase())).size === outputs.length, "RUNTIME_NORMALIZATION_CONFLICT");
  return {
    format: cand.profile.format,
    claims,
    outputs,
    overrides,
    isolated: false,
    file: cand.file,
    sources: cand.sources,
    profile: cand.profile,
    rows,
  };
}

async function isIncompatibleBgiMolebox2(context, rows, profile) {
  if (context.platformId !== "bgi") {return false;}
  const handles = new Map();
  try {
    return await hasEncryptedBgiScriptOverlay(rows, async row => {
      const locator = requireLocator(context, row.sourceFile);
      let handle = handles.get(row.sourceFile.logicalKey);
      if (!handle) {
        handle = await openContent(locator);
        handles.set(row.sourceFile.logicalKey, handle);
      }
      return readStreamHead(molebox2Resource(handle, locator.sizeBytes, row, profile, context.signal));
    });
  } finally {
    for (const handle of handles.values()) {await handle.close();}
  }
}

async function probe(context) {
  const byRoot = new Map();
  for (const file of context.files) {
    if (!/\.exe$/iu.test(file.logicalKey) || file.logicalKey.split("/").includes(".retrom")) {continue;}
    context.signal?.throwIfAborted();
    const locator = requireLocator(context, file), handle = await openContent(locator);
    let profile;
    try {profile = await inspectMolebox2Exe(handle, locator.sizeBytes, context.signal);} finally {await handle.close();}
    if (!profile) {continue;}
    const prefix = rootOf(file.logicalKey);
    const packages = await resolveLauncherPackages(context, file, prefix, profile);
    if (!packages.length) {continue;}
    const rows = mergePackageRows(packages);
    if (!rows.length) {continue;}
    if (await isIncompatibleBgiMolebox2(context, rows, profile)) {continue;}
    const sources = [...new Map([file, ...packages.map(p => p.sourceFile)].map(f => [f.logicalKey, f])).values()];
    if (!byRoot.has(prefix)) {byRoot.set(prefix, []);}
    byRoot.get(prefix).push({file, prefix, profile, sources, rows});
  }
  const plans = [];
  const spec = overlayPlatformSpec(context.platformId);
  for (const [prefix, list] of byRoot) {
    const distinct = await coalesceCandidates(context, list);
    const launcherKeys = new Set(list.flatMap(cand => cand.sources.map(f => f.logicalKey)));
    if (spec && (spec.alwaysIsolate || distinct.length > 1 || hasSiblingBaseGame(context, prefix, launcherKeys))) {
      plans.push(...buildIsolatedPlans(context, spec, distinct));
    } else {
      plans.push(buildDirectPlan(context, distinct[0]));
    }
  }
  return plans;
}

async function convert(context, plan) {
  const files = [], written = [];
  for (const item of plan.sources) {
    const locator = requireLocator(context, item);
    await verifySource(locator, item.sha256, context.signal);
    const copy = await destination(context, item.logicalKey, contentStream(locator, {signal: context.signal}));
    if (copy.sha256 !== item.sha256 || copy.sizeBytes !== item.sizeBytes) {throw new Error("RUNTIME_CONTENT_CHANGED");}
    files.push(copy);
  }
  const bySource = new Map();
  for (const row of plan.rows) {
    if (!bySource.has(row.sourceFile.logicalKey)) {bySource.set(row.sourceFile.logicalKey, []);}
    bySource.get(row.sourceFile.logicalKey).push(row);
  }
  for (const rows of bySource.values()) {
    const sourceFile = rows[0].sourceFile, locator = requireLocator(context, sourceFile);
    await verifySource(locator, sourceFile.sha256, context.signal);
    const handle = await openContent(locator);
    try {
      for (const row of rows) {
        const out = await destination(context, row.logicalKey, molebox2Resource(handle, locator.sizeBytes, row, plan.profile, context.signal));
        requireMolebox(out.sizeBytes === row.sizeBytes);
        files.push(out);
        written.push(out);
      }
    } finally {await handle.close();}
    await verifySource(locator, sourceFile.sha256, context.signal);
  }
  if (plan.isolated) {
    const manifestBytes = buildOverlayManifestBytes({
      spec: overlayPlatformSpec(context.platformId),
      projectRoot: plan.projectRoot,
      overlayRoot: plan.overlayRoot,
      writtenFiles: written,
      sourceFiles: plan.sources,
    });
    files.push(await destination(context, plan.manifest, [manifestBytes]));
  }
  await mkdir(context.auditRoot, {recursive: true});
  const auditName = createHash("sha256").update(plan.file.logicalKey).digest("hex");
  await writeFile(join(context.auditRoot, "molebox2-" + auditName + ".json"), JSON.stringify({
    file: plan.file.logicalKey, sourceSHA256: plan.file.sha256, format: plan.format,
    isolated: plan.isolated, extractedFiles: plan.rows.length, nativeCodeExecuted: false,
  }, null, 2));
  return {files, summary: {archiveCount: 1, verifiedEntries: plan.rows.length, details: []}};
}

export const molebox2 = Object.freeze({
  id: "molebox2",
  version: 1,
  phase: "container",
  priority: 100,
  platforms: ["kirikiri", "bgi", "reallive"],
  formats: ["molebox2-feistel", "molebox2-idea"],
  probe,
  convert,
});
