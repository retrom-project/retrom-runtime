import {createHash} from "node:crypto";
import {mkdir, writeFile} from "node:fs/promises";
import {join, posix} from "node:path";
import {isKirikiriPatchManifest, projectLaunchOptions} from "../../dist/runtime/index.js";
import {contentStream, openContent, readContent} from "../runtime-host-content.mjs";
import {requireLocator, safePath} from "../runtime-archive-input.mjs";
import {probeVirtualBoxExecutable, virtualBoxSlice} from "./enigma-virtualbox.mjs";
import {inspectMolebox, moleboxResourceBlocks} from "./molebox-vfs.mjs";
import {normalizationDestination, verifyNormalizationSource} from "./output.mjs";
import {buildGbkTextDatOverrides, detectTextDatEncoding, encodeTextOverrideBin, normalizeLooseTextDat, parseJsonTextMap, parseLineIndexedTextMap,
  parseLonginusIni, readBaseArchivePaths, readBaseTextDatIndex, requireSoftpalPatch,
  rewriteOverlayArchiveDat, softpalLimits, transcodeCsvToUtf8, validateCodepageTable} from "./softpal-codec.mjs";
import {decodeRpckEntry, discoverDllCompanions, extractPeBufferStrings, inspectPeModule,
  isFontHeader, probeJsonRcdataLeaf, probeRpckLeaf} from "./softpal-pe.mjs";

const fact = file => ({logicalKey: file.logicalKey, sizeBytes: file.sizeBytes, sha256: file.sha256});
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const skipLooseFile = name => /\.(?:exe|dll|bak|pdb|exp|lib)$/iu.test(name);
const skipVirtualFile = name => /\.(?:exe|dll)$/iu.test(name);
const isRootFile = file => !file.logicalKey.includes("/");
const isTextDatName = name => /(?:^|\/)text\.dat$/iu.test(name);
const isUnicodeOverlayKey = key => /(?:^|\/)(?:text_override\.bin|chs\.tbl)$/iu.test(key);

function patchIdFromName(raw) {
  const base = posix.basename(raw).replace(/\.(?:exe|dll)$/iu, "").trim();
  const clean = base.replace(/[\\/:*?"<>|]/gu, "_");
  // Reserve 5 chars for the "资源补丁：" label prefix so manifest labels stay within the 80-char contract.
  requireSoftpalPatch(clean.length > 0 && clean.length <= 75 && clean !== "." && clean !== ".." && safePath(clean));
  return clean;
}

function makePlanMeta(patchId, sources, outputKeys, fontPath = null) {
  const overlayRoot = ".retrom/patches/" + patchId;
  const manifest = ".retrom/launches/" + patchId + ".json";
  requireSoftpalPatch(overlayRoot.length <= 240 && (!fontPath || fontPath.length <= 240), "RUNTIME_SOFTPAL_PATCH_LIMIT");
  const outputs = [manifest, ...outputKeys];
  requireSoftpalPatch(outputKeys.length > 0 && outputKeys.length <= softpalLimits.entries, "RUNTIME_SOFTPAL_PATCH_LIMIT");
  requireSoftpalPatch(outputs.every(safePath) &&
    outputKeys.every(key => key.startsWith(`${overlayRoot}/`) &&
      !key.slice(overlayRoot.length + 1).split("/").some(part => part.toLowerCase() === ".retrom")) &&
    new Set(outputs.map(p => p.toUpperCase())).size === outputs.length,
    "RUNTIME_NORMALIZATION_CONFLICT");
  return {patchId, overlayRoot, manifest, fontPath, outputs, sources};
}

async function isAlreadyNormalized(input, meta) {
  const reserved = input.files.filter(file => file.logicalKey === meta.manifest || file.logicalKey.startsWith(meta.overlayRoot + "/"));
  if (!reserved.length) {return false;}
  const previous = reserved.find(file => file.logicalKey === meta.manifest);
  requireSoftpalPatch(previous && previous.sizeBytes <= 256 * 1024, "RUNTIME_NORMALIZATION_CONFLICT");
  const evidence = {};
  for (const file of input.files.filter(item => isKirikiriPatchManifest(item.logicalKey))) {
    requireSoftpalPatch(file.sizeBytes <= 256 * 1024, "RUNTIME_NORMALIZATION_CONFLICT");
    const raw = await readContent(requireLocator(input, file));
    requireSoftpalPatch(digest(raw) === file.sha256, "RUNTIME_CONTENT_CHANGED");
    evidence[file.logicalKey] = {text: new TextDecoder("utf-8", {fatal: true}).decode(raw)};
  }
  projectLaunchOptions({files: input.files, evidence, configuration: {content: {kind: "SOFTPAL_PROJECT"}}});
  const parsed = JSON.parse(evidence[meta.manifest].text);
  const expectedSources = meta.sources.map(fact);
  requireSoftpalPatch(parsed.overlayRoot === meta.overlayRoot && (parsed.fontPath ?? null) === meta.fontPath &&
    Array.isArray(parsed.sourceFiles) &&
    parsed.sourceFiles.length === expectedSources.length &&
    expectedSources.every(src => parsed.sourceFiles.some(item => item.logicalKey === src.logicalKey &&
      item.sizeBytes === src.sizeBytes && item.sha256 === src.sha256)) &&
    reserved.length === meta.outputs.length &&
    reserved.every(file => meta.outputs.includes(file.logicalKey)), "RUNTIME_NORMALIZATION_CONFLICT");
  return true;
}

async function probeLooseOverlays(input, baseIndex, claimedKeys, usedIds) {
  const plans = [], basePaths = await readBaseArchivePaths(input);
  const byLower = new Map(input.files.map(file => [file.logicalKey.toLowerCase(), file]));
  const candidates = new Map();
  const longinusFile = byLower.get("longinus.ini") ?? null;
  let longinusInfo = null;
  if (longinusFile && longinusFile.sizeBytes > 0 && longinusFile.sizeBytes <= 256 * 1024) {
    const raw = await readContent(requireLocator(input, longinusFile));
    requireSoftpalPatch(digest(raw) === longinusFile.sha256, "RUNTIME_CONTENT_CHANGED");
    longinusInfo = parseLonginusIni(raw);
    if (longinusInfo) {candidates.set(longinusInfo.archiveDir.toLowerCase(), {dir: longinusInfo.archiveDir, fromLonginus: true});}
  }
  const topDirs = new Map();
  for (const file of input.files) {
    const slash = file.logicalKey.indexOf("/");
    if (slash <= 0) {continue;}
    const dir = file.logicalKey.slice(0, slash), lower = dir.toLowerCase();
    if (basePaths.has(lower)) {continue;}
    if (!topDirs.has(lower)) {topDirs.set(lower, {dir, files: []});}
    topDirs.get(lower).files.push(file);
  }
  for (const [lower, group] of topDirs) {
    if (candidates.has(lower)) {continue;}
    const hasArchive = group.files.some(f => f.logicalKey.toLowerCase() === `${lower}/archive.dat`);
    const hasText = group.files.some(f => f.logicalKey.toLowerCase() === `${lower}/text.dat`);
    if (hasArchive && hasText) {candidates.set(lower, {dir: group.dir, fromLonginus: false});}
  }
  for (const [lower, info] of candidates) {
    const group = topDirs.get(lower);
    if (!group) {continue;}
    const archiveFile = group.files.find(f => f.logicalKey.toLowerCase() === `${lower}/archive.dat`);
    const textFile = group.files.find(f => f.logicalKey.toLowerCase() === `${lower}/text.dat`);
    if (!archiveFile || !textFile || archiveFile.sizeBytes > 65536) {continue;}
    requireSoftpalPatch(textFile.sizeBytes <= softpalLimits.textDat, "RUNTIME_SOFTPAL_PATCH_LIMIT");
    const archBytes = await readContent(requireLocator(input, archiveFile));
    if (!archBytes.toString("latin1").toLowerCase().includes(lower)) {continue;}
    let tblFile = null;
    if (info.fromLonginus && longinusInfo?.tblName) {
      const tblLower = longinusInfo.tblName.replace(/\\/gu, "/").toLowerCase();
      tblFile = byLower.get(tblLower) ?? byLower.get(`${lower}/${tblLower}`) ?? null;
    }
    tblFile ??= group.files.find(f => f.logicalKey.toLowerCase() === `${lower}/chs.tbl`) ?? null;
    if (tblFile) {
      requireSoftpalPatch(tblFile.sizeBytes > 0 && tblFile.sizeBytes <= 131_072);
      const tblBytes = await readContent(requireLocator(input, tblFile));
      validateCodepageTable(tblBytes);
    }
    const patchId = patchIdFromName(group.dir);
    requireSoftpalPatch(!usedIds.has(patchId.toLowerCase()), "RUNTIME_NORMALIZATION_CONFLICT");
    const overlayRoot = ".retrom/patches/" + patchId;
    const sources = [...group.files];
    if (info.fromLonginus && longinusFile) {sources.push(longinusFile);}
    if (tblFile && !sources.includes(tblFile)) {sources.push(tblFile);}
    const uniqueSources = [...new Map(sources.map(f => [f.logicalKey, f])).values()];
    if (uniqueSources.some(f => claimedKeys.has(f.logicalKey))) {continue;}
    const items = [];
    for (const file of group.files) {
      if (tblFile && file === tblFile) {continue;}
      const rel = file.logicalKey.slice(group.dir.length + 1);
      if (skipLooseFile(rel)) {continue;}
      if (tblFile && rel.toLowerCase() === "default_font.dat") {continue;}
      const mode = rel.toLowerCase() === "archive.dat" ? "archive-dat"
        : rel.toLowerCase() === "text.dat" ? "text-dat"
        : rel.toLowerCase().endsWith(".csv") ? "csv"
        : "copy";
      items.push({file, targetKey: `${overlayRoot}/${rel}`, mode});
    }
    if (tblFile) {
      items.push({file: tblFile, targetKey: `${overlayRoot}/CHS.TBL`, mode: "copy"});
    }
    let textDatOverride = false;
    if (!tblFile && textFile.sizeBytes <= softpalLimits.textDat) {
      const rawTextDat = await readContent(requireLocator(input, textFile));
      const plainTextDat = normalizeLooseTextDat(rawTextDat);
      textDatOverride = Boolean(buildGbkTextDatOverrides(plainTextDat, baseIndex));
    }
    const outputKeys = [...items.map(it => it.targetKey), ...(textDatOverride ? [`${overlayRoot}/TEXT_OVERRIDE.BIN`] : [])];
    const meta = makePlanMeta(patchId, uniqueSources, outputKeys);
    usedIds.add(patchId.toLowerCase());
    for (const src of uniqueSources) {claimedKeys.add(src.logicalKey);}
    if (await isAlreadyNormalized(input, meta)) {continue;}
    plans.push({
      format: "softpal-loose-overlay",
      preserveClaims: true,
      claims: uniqueSources.map(f => f.logicalKey),
      outputs: meta.outputs,
      primarySource: archiveFile,
      ...meta,
      dirName: group.dir,
      tblFile,
      items,
      textDatOverride,
    });
  }
  return plans;
}

async function probeRpckDlls(input, baseIndex, claimedKeys, usedIds) {
  const plans = [];
  for (const dll of input.files.filter(f => isRootFile(f) && /\.dll$/iu.test(f.logicalKey) &&
      f.sizeBytes >= 64 && f.sizeBytes <= softpalLimits.image && !claimedKeys.has(f.logicalKey))) {
    input.signal?.throwIfAborted();
    const locator = requireLocator(input, dll), handle = await openContent(locator);
    let peInfo, rpck = null;
    try {
      peInfo = await inspectPeModule(handle, locator.sizeBytes, input.signal);
      if (peInfo) {
        for (const leaf of peInfo.rcdata) {
          rpck = await probeRpckLeaf(handle, locator.sizeBytes, leaf, input.signal);
          if (rpck) {break;}
        }
      }
      if (rpck) {
        const stringsEntry = rpck.entries.find(e => e.name.toLowerCase() === "strings.json");
        if (stringsEntry) {
          const jsonBytes = await decodeRpckEntry(handle, locator.sizeBytes, stringsEntry, input.signal);
          parseJsonTextMap(jsonBytes, baseIndex);
        }
      }
    } finally {await handle.close();}
    if (!rpck) {continue;}
    const companions = discoverDllCompanions(peInfo, input.files);
    let fontFile = null;
    if (companions.fontFile && !claimedKeys.has(companions.fontFile.logicalKey) && companions.fontFile.sizeBytes >= 4) {
      const fLoc = requireLocator(input, companions.fontFile), fh = await openContent(fLoc);
      try {
        const hdr = Buffer.alloc(4);
        const {bytesRead} = await fh.read(hdr, 0, 4, 0);
        if (bytesRead === 4 && isFontHeader(hdr)) {fontFile = companions.fontFile;}
      } finally {await fh.close();}
    }
    const movies = companions.movies.filter(m => !claimedKeys.has(m.sourceFile.logicalKey));
    const patchId = patchIdFromName(dll.logicalKey);
    requireSoftpalPatch(!usedIds.has(patchId.toLowerCase()), "RUNTIME_NORMALIZATION_CONFLICT");
    const overlayRoot = ".retrom/patches/" + patchId;
    const sources = [dll, ...(fontFile ? [fontFile] : []), ...movies.map(m => m.sourceFile)];
    const outputKeys = [];
    let stringsEntry = null;
    const resourceEntries = [];
    for (const entry of rpck.entries) {
      if (entry.name.toLowerCase() === "strings.json") {
        stringsEntry = entry;
        outputKeys.push(`${overlayRoot}/TEXT_OVERRIDE.BIN`);
      } else if (!skipVirtualFile(entry.name)) {
        const targetKey = `${overlayRoot}/${entry.name}`;
        resourceEntries.push({...entry, targetKey});
        outputKeys.push(targetKey);
      }
    }
    let textDatOverride = false;
    const rpckTextDat = !stringsEntry && !resourceEntries.some(e => isUnicodeOverlayKey(e.name))
      ? resourceEntries.find(e => isTextDatName(e.name)) : null;
    if (rpckTextDat && rpckTextDat.sizeBytes <= softpalLimits.textDat) {
      const rh = await openContent(locator);
      try {
        const rawTextDat = await decodeRpckEntry(rh, locator.sizeBytes, rpckTextDat, input.signal);
        textDatOverride = Boolean(buildGbkTextDatOverrides(normalizeLooseTextDat(rawTextDat), baseIndex));
      } finally {await rh.close();}
      if (textDatOverride) {outputKeys.push(`${overlayRoot}/TEXT_OVERRIDE.BIN`);}
    }
    const fontPath = fontFile ? `${overlayRoot}/${posix.basename(fontFile.logicalKey)}` : null;
    if (fontPath) {outputKeys.push(fontPath);}
    for (const movie of movies) {outputKeys.push(`${overlayRoot}/${movie.targetPath}`);}
    const meta = makePlanMeta(patchId, sources, outputKeys, fontPath);
    usedIds.add(patchId.toLowerCase());
    for (const src of sources) {claimedKeys.add(src.logicalKey);}
    if (await isAlreadyNormalized(input, meta)) {continue;}
    plans.push({
      format: "softpal-rpck",
      preserveClaims: true,
      claims: sources.map(f => f.logicalKey),
      outputs: meta.outputs,
      primarySource: dll,
      ...meta,
      dll,
      stringsEntry,
      resourceEntries,
      fontFile,
      movies,
      textDatOverride,
    });
  }
  return plans;
}

async function probeEvbAndJsonPatches(input, baseIndex, claimedKeys, usedIds) {
  const plans = [], jsonDlls = new Map();
  for (const dll of input.files.filter(f => isRootFile(f) && /\.dll$/iu.test(f.logicalKey) &&
      f.sizeBytes >= 64 && f.sizeBytes <= softpalLimits.image && !claimedKeys.has(f.logicalKey))) {
    input.signal?.throwIfAborted();
    const locator = requireLocator(input, dll), handle = await openContent(locator);
    try {
      const peInfo = await inspectPeModule(handle, locator.sizeBytes, input.signal);
      if (!peInfo) {continue;}
      for (const leaf of peInfo.rcdata) {
        const entries = await probeJsonRcdataLeaf(handle, locator.sizeBytes, leaf, baseIndex, input.signal);
        if (entries) {jsonDlls.set(dll.logicalKey.toLowerCase(), {file: dll, leaf}); break;}
      }
    } finally {await handle.close();}
  }

  for (const exe of input.files.filter(f => isRootFile(f) && /\.exe$/iu.test(f.logicalKey) && !claimedKeys.has(f.logicalKey))) {
    input.signal?.throwIfAborted();
    const evb = await probeVirtualBoxExecutable(input, exe);
    if (!evb) {continue;}
    if (evb.sources.some(src => claimedKeys.has(src.logicalKey))) {continue;}
    const exeLoc = requireLocator(input, exe), exeHandle = await openContent(exeLoc);
    let peInfo = null;
    try {peInfo = await inspectPeModule(exeHandle, exeLoc.sizeBytes, input.signal);} finally {await exeHandle.close();}
    let linkedDll = null;
    if (peInfo) {
      const refs = new Set([...peInfo.imports, ...peInfo.strings].map(s => s.toLowerCase()));
      for (const [dllLower, info] of jsonDlls) {
        if (!claimedKeys.has(info.file.logicalKey) && refs.has(dllLower)) {linkedDll = info; break;}
      }
    }
    const packages = [...evb.packages].sort((a, b) => b.timestamp - a.timestamp);
    const seen = new Set(), rows = [];
    for (const pack of packages) {
      for (const row of pack.rows) {
        const key = row.name.toUpperCase();
        if (seen.has(key) || skipVirtualFile(row.name)) {continue;}
        seen.add(key);
        rows.push({...row, sourceKey: pack.sourceKey});
      }
    }
    if (!rows.length && !linkedDll) {continue;}
    const patchId = patchIdFromName(exe.logicalKey);
    requireSoftpalPatch(!usedIds.has(patchId.toLowerCase()), "RUNTIME_NORMALIZATION_CONFLICT");
    const overlayRoot = ".retrom/patches/" + patchId;
    const sources = [...evb.sources, ...(linkedDll ? [linkedDll.file] : [])];
    const mappedRows = rows.map(row => ({...row, targetKey: `${overlayRoot}/${row.name}`}));
    let textDatOverride = false;
    const evbTextDat = !linkedDll && !mappedRows.some(r => isUnicodeOverlayKey(r.name))
      ? mappedRows.find(r => isTextDatName(r.name)) : null;
    if (evbTextDat && evbTextDat.sizeBytes <= softpalLimits.textDat) {
      const src = evb.sources.find(s => s.logicalKey === evbTextDat.sourceKey);
      if (src) {
        const srcLoc = requireLocator(input, src), srcHandle = await openContent(srcLoc);
        try {
          const rawTextDat = await readBoundedStream(
            virtualBoxSlice(srcHandle, srcLoc.sizeBytes, evbTextDat, input.signal),
            evbTextDat.sizeBytes, softpalLimits.textDat);
          textDatOverride = Boolean(buildGbkTextDatOverrides(normalizeLooseTextDat(rawTextDat), baseIndex));
        } finally {await srcHandle.close();}
      }
    }
    const outputKeys = [...mappedRows.map(r => r.targetKey), ...((linkedDll || textDatOverride) ? [`${overlayRoot}/TEXT_OVERRIDE.BIN`] : [])];
    const meta = makePlanMeta(patchId, sources, outputKeys);
    usedIds.add(patchId.toLowerCase());
    for (const src of sources) {claimedKeys.add(src.logicalKey);}
    if (linkedDll) {jsonDlls.delete(linkedDll.file.logicalKey.toLowerCase());}
    if (await isAlreadyNormalized(input, meta)) {continue;}
    plans.push({
      format: "softpal-evb-patch",
      preserveClaims: true,
      claims: sources.map(f => f.logicalKey),
      outputs: meta.outputs,
      primarySource: exe,
      ...meta,
      evbSources: evb.sources,
      evbRows: mappedRows,
      linkedDll,
      textDatOverride,
    });
  }

  for (const info of jsonDlls.values()) {
    if (claimedKeys.has(info.file.logicalKey)) {continue;}
    const patchId = patchIdFromName(info.file.logicalKey);
    requireSoftpalPatch(!usedIds.has(patchId.toLowerCase()), "RUNTIME_NORMALIZATION_CONFLICT");
    const overlayRoot = ".retrom/patches/" + patchId;
    const meta = makePlanMeta(patchId, [info.file], [`${overlayRoot}/TEXT_OVERRIDE.BIN`]);
    usedIds.add(patchId.toLowerCase());
    claimedKeys.add(info.file.logicalKey);
    if (await isAlreadyNormalized(input, meta)) {continue;}
    plans.push({
      format: "softpal-json-patch",
      preserveClaims: true,
      claims: [info.file.logicalKey],
      outputs: meta.outputs,
      primarySource: info.file,
      ...meta,
      linkedDll: info,
    });
  }
  return plans;
}

async function readMoleboxRowBytes(input, locator, row) {
  const chunks = [];
  for await (const chunk of moleboxResourceBlocks(input, locator, row)) {chunks.push(chunk);}
  return Buffer.concat(chunks);
}

async function probeMoleboxPatches(input, baseIndex, claimedKeys, usedIds) {
  const plans = [];
  for (const exe of input.files.filter(f => isRootFile(f) && /\.exe$/iu.test(f.logicalKey) && !claimedKeys.has(f.logicalKey))) {
    input.signal?.throwIfAborted();
    const locator = requireLocator(input, exe), handle = await openContent(locator);
    let index;
    try {index = await inspectMolebox(handle, locator.sizeBytes, input.signal);} finally {await handle.close();}
    if (!index) {continue;}
    const namedRows = index.rows.filter(row => row.name !== null);
    const dllRefs = new Set();
    for (const dllRow of namedRows.filter(row => /\.dll$/iu.test(row.name) && row.sizeBytes <= 16 * 1024 * 1024)) {
      const dllBytes = await readMoleboxRowBytes(input, locator, dllRow);
      for (const value of extractPeBufferStrings(dllBytes)) {dllRefs.add(value.toLowerCase());}
    }
    let textRow = null, textKind = null;
    const stringsRow = namedRows.find(r => r.name.toLowerCase() === "strings.json");
    if (stringsRow && baseIndex) {
      requireSoftpalPatch(stringsRow.sizeBytes <= softpalLimits.textOverride, "RUNTIME_SOFTPAL_PATCH_LIMIT");
      parseJsonTextMap(await readMoleboxRowBytes(input, locator, stringsRow), baseIndex);
      textRow = stringsRow; textKind = "json";
    } else if (baseIndex) {
      const txtCandidates = namedRows.filter(r => !r.name.includes("/") && /\.txt$/iu.test(r.name) && r.sizeBytes <= softpalLimits.textOverride);
      const preferred = txtCandidates.filter(r => dllRefs.has(r.name.toLowerCase()));
      for (const candidate of preferred.length ? preferred : txtCandidates.length === 1 ? txtCandidates : []) {
        const parsed = parseLineIndexedTextMap(await readMoleboxRowBytes(input, locator, candidate), baseIndex);
        if (parsed) {textRow = candidate; textKind = "lines"; break;}
      }
    }
    const resourceRows = namedRows.filter(r => !skipVirtualFile(r.name) && r !== textRow);
    if (!resourceRows.length && !textRow) {continue;}
    const patchId = patchIdFromName(exe.logicalKey);
    requireSoftpalPatch(!usedIds.has(patchId.toLowerCase()), "RUNTIME_NORMALIZATION_CONFLICT");
    const overlayRoot = ".retrom/patches/" + patchId;
    const mappedRows = resourceRows.map(row => ({...row, targetKey: `${overlayRoot}/${row.name}`}));
    let textDatOverride = false;
    const moleTextDat = !textRow && !mappedRows.some(r => isUnicodeOverlayKey(r.name))
      ? mappedRows.find(r => isTextDatName(r.name)) : null;
    if (moleTextDat && moleTextDat.sizeBytes <= softpalLimits.textDat) {
      const rawTextDat = await readMoleboxRowBytes(input, locator, moleTextDat);
      textDatOverride = Boolean(buildGbkTextDatOverrides(normalizeLooseTextDat(rawTextDat), baseIndex));
    }
    const outputKeys = [...mappedRows.map(r => r.targetKey), ...((textRow || textDatOverride) ? [`${overlayRoot}/TEXT_OVERRIDE.BIN`] : [])];
    const meta = makePlanMeta(patchId, [exe], outputKeys);
    usedIds.add(patchId.toLowerCase());
    claimedKeys.add(exe.logicalKey);
    if (await isAlreadyNormalized(input, meta)) {continue;}
    plans.push({
      format: "softpal-molebox-patch",
      preserveClaims: true,
      claims: [exe.logicalKey],
      outputs: meta.outputs,
      primarySource: exe,
      ...meta,
      exe,
      evidence: index.evidence,
      textRow,
      textKind,
      moleboxRows: mappedRows,
      textDatOverride,
    });
  }
  return plans;
}

async function probe(input) {
  const hasSoftpal = input.files.some(file => {
    const lower = file.logicalKey.toLowerCase();
    return lower === "data.pac" || lower === "script.src";
  });
  if (!hasSoftpal) {return [];}
  const baseIndex = await readBaseTextDatIndex(input);
  const claimedKeys = new Set(), usedIds = new Set();
  const plans = [];
  plans.push(...await probeLooseOverlays(input, baseIndex, claimedKeys, usedIds));
  plans.push(...await probeRpckDlls(input, baseIndex, claimedKeys, usedIds));
  plans.push(...await probeEvbAndJsonPatches(input, baseIndex, claimedKeys, usedIds));
  plans.push(...await probeMoleboxPatches(input, baseIndex, claimedKeys, usedIds));
  return plans;
}

async function readBoundedStream(stream, sizeBytes, maxBytes) {
  requireSoftpalPatch(sizeBytes <= maxBytes, "RUNTIME_SOFTPAL_PATCH_LIMIT");
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    requireSoftpalPatch(total <= sizeBytes, "RUNTIME_SOFTPAL_PATCH_LIMIT");
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks);
  requireSoftpalPatch(raw.length === sizeBytes);
  return raw;
}

async function emitStreamedResource(input, targetKey, name, stream, sizeBytes, state) {
  if (/\.csv$/iu.test(name)) {
    const raw = await readBoundedStream(stream, sizeBytes, softpalLimits.textOverride);
    return normalizationDestination(input, targetKey, [transcodeCsvToUtf8(raw)]);
  }
  if (isTextDatName(name)) {
    const raw = await readBoundedStream(stream, sizeBytes, softpalLimits.textDat);
    const out = normalizeLooseTextDat(raw);
    state.textDatBytes ??= out;
    return normalizationDestination(input, targetKey, [out]);
  }
  const file = await normalizationDestination(input, targetKey, stream);
  requireSoftpalPatch(file.sizeBytes === sizeBytes);
  return file;
}

async function emitLooseOverlay(input, plan, state) {
  const files = [], tblBytes = plan.tblFile ? await readContent(requireLocator(input, plan.tblFile)) : null;
  for (const item of plan.items) {
    input.signal?.throwIfAborted();
    const locator = requireLocator(input, item.file);
    if (item.mode === "copy") {
      files.push(await normalizationDestination(input, item.targetKey, contentStream(locator, {signal: input.signal})));
    } else {
      if (item.mode === "csv") {requireSoftpalPatch(item.file.sizeBytes <= softpalLimits.textOverride, "RUNTIME_SOFTPAL_PATCH_LIMIT");}
      if (item.mode === "text-dat") {requireSoftpalPatch(item.file.sizeBytes <= softpalLimits.textDat, "RUNTIME_SOFTPAL_PATCH_LIMIT");}
      const raw = await readContent(locator);
      const out = item.mode === "archive-dat" ? rewriteOverlayArchiveDat(raw, plan.dirName)
        : item.mode === "text-dat" ? normalizeLooseTextDat(raw)
        : transcodeCsvToUtf8(raw, tblBytes);
      if (item.mode === "text-dat") {state.textDatBytes ??= out;}
      files.push(await normalizationDestination(input, item.targetKey, [out]));
    }
  }
  return files;
}

async function emitRpckOverlay(input, plan, baseIndex, state) {
  const files = [], locator = requireLocator(input, plan.dll), handle = await openContent(locator);
  try {
    if (plan.stringsEntry) {
      const jsonBytes = await decodeRpckEntry(handle, locator.sizeBytes, plan.stringsEntry, input.signal);
      const bin = encodeTextOverrideBin(parseJsonTextMap(jsonBytes, baseIndex));
      files.push(await normalizationDestination(input, `${plan.overlayRoot}/TEXT_OVERRIDE.BIN`, [bin]));
    }
    for (const entry of plan.resourceEntries) {
      input.signal?.throwIfAborted();
      const bytes = await decodeRpckEntry(handle, locator.sizeBytes, entry, input.signal);
      let out = bytes;
      if (/\.csv$/iu.test(entry.name)) {
        requireSoftpalPatch(bytes.length <= softpalLimits.textOverride, "RUNTIME_SOFTPAL_PATCH_LIMIT");
        out = transcodeCsvToUtf8(bytes);
      } else if (isTextDatName(entry.name)) {
        requireSoftpalPatch(bytes.length <= softpalLimits.textDat, "RUNTIME_SOFTPAL_PATCH_LIMIT");
        out = normalizeLooseTextDat(bytes);
        state.textDatBytes ??= out;
      }
      files.push(await normalizationDestination(input, entry.targetKey, [out]));
    }
  } finally {await handle.close();}
  if (plan.fontFile && plan.fontPath) {
    files.push(await normalizationDestination(input, plan.fontPath,
      contentStream(requireLocator(input, plan.fontFile), {signal: input.signal})));
  }
  for (const movie of plan.movies) {
    files.push(await normalizationDestination(input, `${plan.overlayRoot}/${movie.targetPath}`,
      contentStream(requireLocator(input, movie.sourceFile), {signal: input.signal})));
  }
  return files;
}

async function emitJsonTextOverride(input, plan, baseIndex) {
  const locator = requireLocator(input, plan.linkedDll.file), handle = await openContent(locator);
  let entries;
  try {entries = await probeJsonRcdataLeaf(handle, locator.sizeBytes, plan.linkedDll.leaf, baseIndex, input.signal);}
  finally {await handle.close();}
  requireSoftpalPatch(entries);
  return normalizationDestination(input, `${plan.overlayRoot}/TEXT_OVERRIDE.BIN`, [encodeTextOverrideBin(entries)]);
}

async function emitEvbOverlay(input, plan, baseIndex, state) {
  const files = [];
  for (const src of plan.evbSources ?? []) {
    const locator = requireLocator(input, src), handle = await openContent(locator);
    try {
      for (const row of (plan.evbRows ?? []).filter(r => r.sourceKey === src.logicalKey)) {
        input.signal?.throwIfAborted();
        files.push(await emitStreamedResource(input, row.targetKey, row.name,
          virtualBoxSlice(handle, locator.sizeBytes, row, input.signal), row.sizeBytes, state));
      }
    } finally {await handle.close();}
  }
  if (plan.linkedDll) {files.push(await emitJsonTextOverride(input, plan, baseIndex));}
  return files;
}

async function emitMoleboxOverlay(input, plan, baseIndex, state) {
  const files = [], locator = requireLocator(input, plan.exe);
  if (plan.textRow) {
    requireSoftpalPatch(plan.textRow.sizeBytes <= softpalLimits.textOverride, "RUNTIME_SOFTPAL_PATCH_LIMIT");
    const raw = await readMoleboxRowBytes(input, locator, plan.textRow);
    const entries = plan.textKind === "json" ? parseJsonTextMap(raw, baseIndex) : parseLineIndexedTextMap(raw, baseIndex);
    requireSoftpalPatch(entries);
    files.push(await normalizationDestination(input, `${plan.overlayRoot}/TEXT_OVERRIDE.BIN`, [encodeTextOverrideBin(entries)]));
  }
  for (const row of plan.moleboxRows) {
    input.signal?.throwIfAborted();
    files.push(await emitStreamedResource(input, row.targetKey, row.name,
      moleboxResourceBlocks(input, locator, row), row.sizeBytes, state));
  }
  return files;
}

async function convert(input, plan) {
  for (const src of plan.sources) {await verifyNormalizationSource(requireLocator(input, src), src.sha256, input.signal);}
  const baseIndex = await readBaseTextDatIndex(input);
  const state = {textDatBytes: null};
  let resourceFiles;
  if (plan.format === "softpal-loose-overlay") {resourceFiles = await emitLooseOverlay(input, plan, state);}
  else if (plan.format === "softpal-rpck") {resourceFiles = await emitRpckOverlay(input, plan, baseIndex, state);}
  else if (plan.format === "softpal-evb-patch" || plan.format === "softpal-json-patch") {
    resourceFiles = await emitEvbOverlay(input, plan, baseIndex, state);
  } else {resourceFiles = await emitMoleboxOverlay(input, plan, baseIndex, state);}
  if (plan.textDatOverride) {
    requireSoftpalPatch(state.textDatBytes);
    const entries = buildGbkTextDatOverrides(state.textDatBytes, baseIndex);
    requireSoftpalPatch(entries);
    resourceFiles.push(await normalizationDestination(input, `${plan.overlayRoot}/TEXT_OVERRIDE.BIN`, [encodeTextOverrideBin(entries)]));
  }
  const totalBytes = resourceFiles.reduce((sum, file) => sum + file.sizeBytes, 0);
  requireSoftpalPatch(totalBytes <= softpalLimits.tree, "RUNTIME_SOFTPAL_PATCH_LIMIT");
  const resources = resourceFiles.map(fact).sort((a, b) => Buffer.from(a.logicalKey).compare(Buffer.from(b.logicalKey)));
  const hasUnicodeOverlay = resourceFiles.some(file => isUnicodeOverlayKey(file.logicalKey));
  const textEncoding = !hasUnicodeOverlay && state.textDatBytes ? detectTextDatEncoding(state.textDatBytes) : "utf8";
  const manifestObj = {
    kind: "SOFTPAL_RESOURCE_PATCH",
    version: 1,
    label: `资源补丁：${plan.patchId}`,
    textEncoding,
    overlayRoot: plan.overlayRoot,
    ...(plan.fontPath ? {fontPath: plan.fontPath} : {}),
    sourceFiles: plan.sources.map(fact),
    resources,
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifestObj));
  requireSoftpalPatch(manifestBytes.length <= 256 * 1024, "RUNTIME_SOFTPAL_PATCH_LIMIT");
  const manifestFile = await normalizationDestination(input, plan.manifest, [manifestBytes]);
  for (const src of plan.sources) {await verifyNormalizationSource(requireLocator(input, src), src.sha256, input.signal);}
  await mkdir(input.auditRoot, {recursive: true});
  await writeFile(join(input.auditRoot, "softpal-patch-" + digest(Buffer.from(plan.patchId)) + ".json"),
    JSON.stringify({format: plan.format, patchId: plan.patchId, sources: plan.sources.map(fact),
      resources: resources.length, nativeCodeExecuted: false}, null, 2));
  return {
    files: [manifestFile, ...resourceFiles],
    summary: {
      archiveCount: 1,
      verifiedEntries: resources.length,
      details: [{code: "STATIC_RESOURCE_PATCH", file: plan.primarySource.logicalKey, member: plan.manifest}],
    },
  };
}

export const softpalPatchNormalizer = Object.freeze({
  id: "softpal-resource-patch",
  version: 1,
  phase: "resource",
  priority: 110,
  platforms: ["softpal"],
  formats: ["softpal-loose-overlay", "softpal-rpck", "softpal-evb-patch", "softpal-json-patch", "softpal-molebox-patch"],
  probe,
  convert,
});
