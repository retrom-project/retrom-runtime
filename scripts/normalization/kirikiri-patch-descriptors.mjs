import {contentStream} from "../runtime-host-content.mjs";
import {requireLocator, safePath, sha256} from "../runtime-archive-input.mjs";
import {parsePe} from "../kirikiri/cxdec-pe.mjs";
import {adler32, resourceBytes} from "../kirikiri/bytes.mjs";
import {readXp3} from "../kirikiri/xp3.mjs";
import {normalizationDestination as destination} from "./output.mjs";

const MAX_EXE_BYTES = 32 * 1024 * 1024;
const MAX_DLL_BYTES = 16 * 1024 * 1024;
const MAX_INI_BYTES = 256 * 1024;
const utf8 = new TextDecoder("utf-8", {fatal: true});
const compare = (a, b) => Buffer.from(a).compare(Buffer.from(b));
const fact = file => ({logicalKey: file.logicalKey, sizeBytes: file.sizeBytes, sha256: file.sha256});
const rootOf = key => key.slice(0, key.lastIndexOf("/") + 1);
const isSafeLeaf = name => name.length > 0 && name.length <= 128 && !/[\\/:*?"<>|]/u.test(name) && safePath(name);

async function readVerified(context, file) {
  const locator = requireLocator(context, file), chunks = [];
  for await (const bytes of contentStream(locator, {signal: context.signal})) {chunks.push(bytes);}
  const data = Buffer.concat(chunks);
  if (data.length !== file.sizeBytes || sha256(data) !== file.sha256) {throw new Error("RUNTIME_CONTENT_CHANGED");}
  return data;
}

async function isPlainXp3(context, file) {
  const key = `plain-xp3:${file.logicalKey}:${file.sha256}`;
  if (context.cache.has(key)) {return context.cache.get(key);}
  let ok = false;
  try {
    const locator = requireLocator(context, file);
    const archive = await readXp3(locator, {signal: context.signal, includePlainEntries: true});
    if (archive && archive.format === null && !archive.unsupportedFormat && archive.entries.length > 0) {
      const protectedEntries = archive.entries.filter(entry => entry.flags !== 0);
      if (!protectedEntries.length) {ok = true;}
      else {
        const samples = protectedEntries.filter(entry => entry.size > 0 && entry.size === entry.readable && entry.size <= 4 * 1024 * 1024).slice(0, 3);
        if (samples.length) {
          ok = true;
          for (const entry of samples) {
            let sum = 1;
            for await (const bytes of resourceBytes(locator, entry, context.signal)) {sum = adler32(bytes, sum);}
            if (sum !== entry.adler) {ok = false; break;}
          }
        }
      }
    }
  } catch (error) {
    if (context.signal?.aborted) {throw error;}
  }
  context.cache.set(key, ok);
  return ok;
}

function nonExecSections(bytes) {
  const pe = parsePe(bytes);
  if (!pe) {return [];}
  return pe.sections.filter(section => !section.executable && section.size > 0).map(section => bytes.subarray(section.raw, section.end));
}

async function readExeSections(context, file) {
  const current = await readVerified(context, file), sections = nonExecSections(current);
  if (sections.length) {return sections;}
  // A PE-embedded XP3 may have been unwrapped during the resource phase; the
  // original PE remains immutable read-only evidence for startup metadata.
  const orig = context.original?.files?.find(item => item.logicalKey === file.logicalKey);
  if (!orig || orig.sizeBytes < 64 || orig.sizeBytes > MAX_EXE_BYTES || orig.sha256 === file.sha256) {return [];}
  return nonExecSections(await readVerified(context.original, orig));
}

function extractPatchedStartupName(sections) {
  const found = new Set();
  const zLead = Buffer.from("content-data\0", "utf16le"), zTail = Buffer.from("data.exe\0", "utf16le");
  const k2Lead = Buffer.from("content-data\0", "ascii");
  const k2Tails = [Buffer.from("data.exe\0", "ascii"), Buffer.from("Aborted\0", "ascii")];
  for (const data of sections) {
    for (let at = data.indexOf(zLead); at >= 0; at = data.indexOf(zLead, at + 2)) {
      let p = at + zLead.length;
      while (p + 2 <= data.length && p < at + zLead.length + 12 && data.readUInt16LE(p) === 0) {p += 2;}
      if (p + 4 <= data.length && data.readUInt16LE(p) === 0x5c && data.readUInt16LE(p + 2) === 0) {
        p += 4;
        while (p + 2 <= data.length && p < at + zLead.length + 20 && data.readUInt16LE(p) === 0) {p += 2;}
      }
      const tailAt = data.indexOf(zTail, p);
      if (tailAt < 0 || tailAt - p > 144 || (tailAt - p) % 2 !== 0) {continue;}
      let end = p;
      while (end < tailAt && data.readUInt16LE(end) !== 0) {end += 2;}
      if (end <= p || !data.subarray(end, tailAt).every(b => b === 0)) {continue;}
      const name = data.subarray(p, end).toString("utf16le").replace(/ +$/u, "");
      if (isSafeLeaf(name)) {found.add(name);}
    }
    for (let at = data.indexOf(k2Lead); at >= 0; at = data.indexOf(k2Lead, at + 1)) {
      const p = at + k2Lead.length;
      const tailAt = k2Tails.map(t => data.indexOf(t, p)).filter(pos => pos >= 0 && pos - p <= 72).sort((a, b) => a - b)[0] ?? -1;
      if (tailAt < 0) {continue;}
      let end = p;
      while (end < tailAt && data[end] !== 0) {end++;}
      if (end <= p || !data.subarray(end, tailAt).every(b => b === 0)) {continue;}
      const name = data.subarray(p, end).toString("ascii").replace(/ +$/u, "");
      if (isSafeLeaf(name) && [...name].every(ch => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) < 127)) {found.add(name);}
    }
  }
  const custom = [...found].filter(name => name.toLowerCase() !== "data.xp3");
  return custom.length === 1 ? custom[0] : null;
}

function utf16Strings(section) {
  const result = [];
  for (let i = 0; i + 4 <= section.length; i += 2) {
    const ch = section.readUInt16LE(i);
    if (ch < 0x20 || ch > 0x7e) {continue;}
    const start = i;
    while (i + 2 <= section.length) {
      const unit = section.readUInt16LE(i);
      if (unit < 0x20 || unit > 0x7e) {break;}
      i += 2;
    }
    if (i - start >= 8 && i + 2 <= section.length && section.readUInt16LE(i) === 0) {
      result.push({offset: start, text: section.subarray(start, i).toString("utf16le")});
    }
  }
  return result;
}

function parseCialloIni(bytes) {
  let text;
  try {text = utf8.decode(bytes);} catch {return null;}
  let inKrkr = false;
  const kv = new Map();
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.replace(/[#;].*$/u, "").trim();
    if (!line) {continue;}
    if (line.startsWith("[") && line.endsWith("]")) {inKrkr = line.slice(1, -1).trim().toLowerCase() === "krkr"; continue;}
    if (!inKrkr) {continue;}
    const eq = line.indexOf("=");
    if (eq > 0) {kv.set(line.slice(0, eq).trim().toLowerCase(), line.slice(eq + 1).trim());}
  }
  if (kv.get("enablekrkrpatch") !== "1") {return null;}
  const count = Number(kv.get("krkrpatchcount"));
  if (!Number.isInteger(count) || count < 1 || count > 32) {return null;}
  const names = [];
  for (let i = 0; i < count; i++) {
    const raw = kv.get(`krkrpatchname_${i}`);
    if (!raw) {return null;}
    const name = /\.xp3$/iu.test(raw) ? raw : `${raw}.xp3`;
    if (!isSafeLeaf(name)) {return null;}
    names.push(name);
  }
  return names;
}

function extractDllArchiveCandidates(sections) {
  const galPatch = sections.some(s => s.includes(Buffer.from(".?AVKrkrPatchArcStream@@"))) &&
    sections.some(s => s.includes(Buffer.from(".xp3>", "utf16le")));
  const hxv4Patch = sections.some(s => s.includes(Buffer.from("krkr_hxv4_patch"))) &&
    sections.some(s => s.includes(Buffer.from(">REDIRECT to xp3 %ls -> %ls", "utf16le")));
  if (!galPatch && !hxv4Patch) {return null;}
  const names = [];
  const add = name => {
    const key = name.toLowerCase();
    if (!isSafeLeaf(name) || !/\.xp3$/iu.test(name) || key === "data.xp3") {return;}
    if (galPatch && /^patch\d*\.xp3$/iu.test(name)) {return;}
    if (!names.some(existing => existing.toLowerCase() === key)) {names.push(name);}
  };
  for (const section of sections) {
    const strings = utf16Strings(section);
    for (let i = 0; i < strings.length; i++) {
      const {text, offset} = strings[i];
      if (/^[A-Za-z0-9_.-]{1,64}\.xp3$/iu.test(text)) {add(text);}
      if (galPatch && text === "unencrypted" && i + 1 < strings.length &&
          strings[i + 1].text === ".xp3" && strings[i + 1].offset - offset <= 64) {
        add("unencrypted.xp3");
      }
    }
  }
  return names;
}

async function inspectRoot(context, root, rootFiles) {
  const siblings = new Map();
  for (const file of rootFiles) {
    const rel = file.logicalKey.slice(root.length);
    if (!rel.includes("/") && rel !== ".retrom") {siblings.set(rel.toLowerCase(), file);}
  }
  if (!siblings.has("data.xp3") && !siblings.has("startup.tjs")) {return [];}
  const existingManifests = new Set(context.files.map(file => file.logicalKey));
  const candidates = [];

  for (const file of [...siblings.values()].sort((a, b) => compare(a.logicalKey, b.logicalKey))) {
    context.signal?.throwIfAborted();
    const manifestKey = `${root}.retrom/launches/${file.name}.json`;
    if (existingManifests.has(manifestKey)) {continue;}
    if (/\.exe$/iu.test(file.name) && file.sizeBytes >= 64 && file.sizeBytes <= MAX_EXE_BYTES) {
      const startup = extractPatchedStartupName(await readExeSections(context, file));
      const target = startup ? siblings.get(startup.toLowerCase()) : null;
      if (target && await isPlainXp3(context, target)) {
        candidates.push({manifestKey, sourceFiles: [file], startupXp3Path: target});
      }
    } else if (/\.ini$/iu.test(file.name) && file.sizeBytes > 0 && file.sizeBytes <= MAX_INI_BYTES) {
      const names = parseCialloIni(await readVerified(context, file));
      if (!names) {continue;}
      const archives = [];
      for (const name of names) {
        const target = siblings.get(name.toLowerCase());
        if (!target || target.name.toLowerCase() === "data.xp3" || !await isPlainXp3(context, target)) {archives.length = 0; break;}
        archives.push(target);
      }
      if (archives.length === names.length) {candidates.push({manifestKey, sourceFiles: [file], overlayArchives: archives});}
    } else if (/\.dll$/iu.test(file.name) && file.sizeBytes >= 64 && file.sizeBytes <= MAX_DLL_BYTES) {
      const names = extractDllArchiveCandidates(nonExecSections(await readVerified(context, file)));
      if (!names?.length) {continue;}
      const archives = [];
      for (const name of names) {
        const target = siblings.get(name.toLowerCase());
        if (target && await isPlainXp3(context, target)) {archives.push(target);}
      }
      if (archives.length) {candidates.push({manifestKey, sourceFiles: [file], overlayArchives: archives});}
    }
  }

  const seenTargets = new Set();
  const plans = [];
  for (const candidate of candidates) {
    const sig = `${candidate.startupXp3Path?.logicalKey ?? ""}|${(candidate.overlayArchives ?? []).map(f => f.logicalKey).join(",")}`;
    if (seenTargets.has(sig)) {continue;}
    seenTargets.add(sig);
    plans.push({
      format: "kirikiri-patch-descriptor",
      claims: candidate.sourceFiles.map(file => file.logicalKey),
      outputs: [candidate.manifestKey],
      preserveClaims: true,
      candidate,
    });
  }
  return plans;
}

async function refreshStaleLaunchManifests(context) {
  const byKey = new Map(context.files.map(file => [file.logicalKey, file]));
  const plans = [];
  for (const file of context.files) {
    if (!/(?:^|\/)\.retrom\/launches\/[^/]+\.json$/u.test(file.logicalKey) || file.sizeBytes > 256 * 1024) {continue;}
    let doc;
    try {doc = JSON.parse((await readVerified(context, file)).toString("utf8"));}
    catch {continue;}
    if (!doc || typeof doc !== "object" || doc.kind !== "KIRIKIRI_RESOURCE_PATCH" || doc.version !== 1) {continue;}
    let changed = false;
    const syncList = list => {
      if (!Array.isArray(list)) {return list;}
      return list.map(entry => {
        const live = typeof entry?.logicalKey === "string" ? byKey.get(entry.logicalKey) : null;
        if (!live || (live.sha256 === entry.sha256 && live.sizeBytes === entry.sizeBytes)) {return entry;}
        changed = true;
        return fact(live);
      });
    };
    const updated = {
      ...doc,
      ...(doc.resources !== undefined ? {resources: syncList(doc.resources)} : {}),
      ...(doc.sourceFiles !== undefined ? {sourceFiles: syncList(doc.sourceFiles)} : {}),
      ...(doc.overlayArchives !== undefined ? {overlayArchives: syncList(doc.overlayArchives)} : {}),
    };
    if (changed) {
      plans.push({
        format: "kirikiri-patch-descriptor",
        claims: [file.logicalKey],
        outputs: [file.logicalKey],
        refresh: {manifestKey: file.logicalKey, manifest: updated},
      });
    }
  }
  return plans;
}

async function probe(context) {
  const byRoot = new Map();
  for (const file of context.files) {
    if (file.logicalKey.split("/").includes(".retrom")) {continue;}
    const root = rootOf(file.logicalKey);
    if (!byRoot.has(root)) {byRoot.set(root, []);}
    byRoot.get(root).push(file);
  }
  const plans = await refreshStaleLaunchManifests(context);
  for (const root of [...byRoot.keys()].sort(compare)) {
    plans.push(...await inspectRoot(context, root, byRoot.get(root)));
  }
  return plans;
}

async function convert(context, plan) {
  if (plan.refresh) {
    const file = await destination(context, plan.refresh.manifestKey, [Buffer.from(JSON.stringify(plan.refresh.manifest, null, 2) + "\n")]);
    return {files: [file], summary: {archiveCount: 1, verifiedEntries: plan.refresh.manifest.resources?.length ?? 1, details: []}};
  }
  const {manifestKey, sourceFiles, startupXp3Path, overlayArchives} = plan.candidate;
  const manifest = {
    kind: "KIRIKIRI_RESOURCE_PATCH",
    version: 1,
    sourceFiles: sourceFiles.map(fact),
    ...(overlayArchives?.length ? {overlayArchives: overlayArchives.map(fact)} : {}),
    ...(startupXp3Path ? {startupXp3Path: fact(startupXp3Path)} : {}),
  };
  const file = await destination(context, manifestKey, [Buffer.from(JSON.stringify(manifest))]);
  return {files: [file], summary: {archiveCount: 1, verifiedEntries: (overlayArchives?.length ?? 0) + (startupXp3Path ? 1 : 0), details: []}};
}

export const kirikiriPatchDescriptors = Object.freeze({
  id: "kirikiri-patch-descriptors",
  version: 1,
  phase: "launch",
  priority: 100,
  platforms: ["kirikiri"],
  formats: ["kirikiri-patch-descriptor"],
  probe,
  convert,
});
