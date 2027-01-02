import {hashBytes} from "../runtime/identity.js";
import {object} from "../runtime/validation.js";
import {
  VN_TRANSLATION_FORMAT,
  VN_TRANSLATION_SCHEMA_VERSION,
  createVnTranslationDocument,
  isFlatTranslationDictionary,
  mergeTranslationWithSource,
  shortOriginalHash,
  type VnTranslationDocument,
  type VnTranslationEntry,
  type VnTranslationFile,
  type VnTranslationIssue,
  type VnTranslationMergeResult,
} from "./schema.js";
import {detectProtectedTags, isPureSymbolOrNumber, tokenizeProtectedText} from "./tokens.js";
import {
  buildTranslationDeltaDocument,
  patchTranslationWithSource,
  type VnTranslationDeltaScope,
} from "./workflow.js";

export type ExternalTranslationFormat = "galtransl" | "paratranz" | "mtool";

export type ExternalExportFileMeta = {
  exportName: string;
  sourcePath: string;
  entryIds: string[];
};

export type ExternalExportMeta = {
  metaVersion: 1;
  format: ExternalTranslationFormat;
  tokenized: boolean;
  source: VnTranslationDocument;
  files: ExternalExportFileMeta[];
};

export type ExternalExportArtifact = {
  relativePath: string;
  content: unknown;
};

export type ExternalExportBundle = {
  meta: ExternalExportMeta;
  artifacts: ExternalExportArtifact[];
};

type GalTranslItem = {
  name?: string;
  message: string;
};

type ParaTranzItem = {
  key: string;
  original: string;
  translation: string;
  context?: string;
};

const engineIdPattern = /^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$/u;

function safeExportName(sourcePath: string, used: Set<string>): string {
  const base = sourcePath
    .replace(/\.[^/.]+$/u, "")
    .replace(/[^a-zA-Z0-9._-]+/gu, "_")
    .replace(/^[._-]+|[._-]+$/gu, "") || "script";
  let candidate = `${base}.json`;
  let counter = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${base}_${counter}.json`;
    counter++;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function formatEntryOriginal(entry: VnTranslationEntry, tokenized: boolean) {
  if (!tokenized) {
    return {text: entry.original, tokenMap: undefined as Record<string, string> | undefined};
  }
  const result = tokenizeProtectedText(entry.original, entry.tags);
  const hasMap = Object.keys(result.tokenMap).length > 0;
  return {text: result.tokenized, tokenMap: hasMap ? result.tokenMap : undefined};
}

function buildParaTranzContext(
  entry: VnTranslationEntry,
  tokenMap?: Record<string, string>,
  issue?: VnTranslationIssue,
): string {
  const parts: string[] = [];
  if (entry.speaker) {parts.push(`speaker: ${entry.speaker}`);}
  if (entry.kind !== "dialogue") {parts.push(`kind: ${entry.kind}`);}
  if (tokenMap) {
    const pairs = Object.entries(tokenMap).map(([token, raw]) => `${token}=${raw}`).join(" ");
    parts.push(`tokens: ${pairs}`);
  }
  if (issue) {
    parts.push(`FIX(${issue.code}): ${issue.message}`);
    if (issue.rejectedTranslation) {parts.push(`prev: ${issue.rejectedTranslation}`);}
  }
  return parts.join(" | ");
}

function buildMtoolArtifact(source: VnTranslationDocument, tokenized: boolean): ExternalExportArtifact {
  const dict: Record<string, string> = {};
  for (const name of Object.keys(source.speakers)) {
    if (name.trim().length > 0 && !(name in dict)) {dict[name] = name;}
  }
  for (const file of source.files) {
    for (const entry of file.entries) {
      const text = formatEntryOriginal(entry, tokenized).text;
      if (text.trim().length > 0 && !(text in dict)) {dict[text] = text;}
    }
  }
  return {relativePath: "ManualTransFile.json", content: dict};
}

export function exportExternalBundle(
  source: VnTranslationDocument,
  options: {
    format: ExternalTranslationFormat;
    tokenized?: boolean;
    issuesByKey?: ReadonlyMap<string, VnTranslationIssue>;
  },
): ExternalExportBundle {
  const tokenized = options.tokenized === true;
  const usedNames = new Set<string>();
  const fileMetas: ExternalExportFileMeta[] = [];
  const artifacts: ExternalExportArtifact[] = [];

  if (options.format === "mtool") {
    for (const file of source.files) {
      fileMetas.push({
        exportName: "ManualTransFile.json",
        sourcePath: file.path,
        entryIds: file.entries.map(entry => entry.id),
      });
    }
    artifacts.push(buildMtoolArtifact(source, tokenized));
    return {
      meta: {metaVersion: 1, format: "mtool", tokenized, source, files: fileMetas},
      artifacts,
    };
  }

  for (const file of source.files) {
    const exportName = safeExportName(file.path, usedNames);
    fileMetas.push({exportName, sourcePath: file.path, entryIds: file.entries.map(entry => entry.id)});
    if (options.format === "galtransl") {
      const items: GalTranslItem[] = file.entries.map(entry => {
        const message = formatEntryOriginal(entry, tokenized).text;
        return entry.speaker ? {name: entry.speaker, message} : {message};
      });
      artifacts.push({relativePath: `gt_input/${exportName}`, content: items});
    } else {
      const items: ParaTranzItem[] = file.entries.map(entry => {
        const formatted = formatEntryOriginal(entry, tokenized);
        const issue = options.issuesByKey?.get(`${file.path}\0${entry.id}`);
        const context = buildParaTranzContext(entry, formatted.tokenMap, issue);
        return {
          key: `${file.path}#${entry.id}`,
          original: formatted.text,
          translation: entry.translation,
          ...(context ? {context} : {}),
        };
      });
      artifacts.push({relativePath: `paratranz/${exportName}`, content: items});
    }
  }

  if (options.format === "galtransl" && Object.keys(source.speakers).length > 0) {
    artifacts.push({relativePath: "speakers.json", content: {...source.speakers}});
  }

  return {
    meta: {metaVersion: 1, format: options.format, tokenized, source, files: fileMetas},
    artifacts,
  };
}

export function exportExternalDeltaBundle(
  source: VnTranslationDocument,
  current: VnTranslationDocument,
  issues: readonly VnTranslationIssue[],
  options: {
    format: ExternalTranslationFormat;
    scope: VnTranslationDeltaScope;
    tokenized?: boolean;
  },
): ExternalExportBundle {
  const delta = buildTranslationDeltaDocument(source, current, issues, {
    scope: options.scope,
    tokenized: false,
  });
  const deltaDoc = createVnTranslationDocument({
    engine: source.engine,
    sourceDigest: source.sourceDigest,
    extractedAt: source.extractedAt,
    speakers: delta.document.speakers,
    files: delta.document.files.map(file => ({
      path: file.path,
      entries: file.entries.map(entry => ({
        id: entry.id,
        kind: entry.kind,
        ...(entry.speaker ? {speaker: entry.speaker} : {}),
        original: entry.original,
        translation: "",
        ...(entry.tags?.length ? {tags: [...entry.tags]} : {}),
        origHash: entry.origHash,
      })),
    })),
  });
  const issuesByKey = new Map<string, VnTranslationIssue>();
  for (const issue of issues) {issuesByKey.set(`${issue.file}\0${issue.id}`, issue);}
  return exportExternalBundle(deltaDoc, {
    format: options.format,
    tokenized: options.tokenized,
    issuesByKey,
  });
}

function isGalTranslArray(value: unknown): value is GalTranslItem[] {
  return Array.isArray(value) && value.length > 0 &&
    value.every(item => object(item) && typeof item.message === "string" &&
      (item.name === undefined || typeof item.name === "string"));
}

function isParaTranzArray(value: unknown): value is ParaTranzItem[] {
  return Array.isArray(value) && value.length > 0 &&
    value.every(item => object(item) && typeof item.key === "string" &&
      typeof item.original === "string" && (item.translation === undefined || typeof item.translation === "string"));
}

function buildStructuredFromLookup(
  source: VnTranslationDocument,
  lookup: ReadonlyMap<string, string>,
  speakerLookup: Readonly<Record<string, string>>,
): Record<string, unknown> {
  const files: Array<{path: string; entries: Array<{id: string; origHash: string; translation: string}>}> = [];
  for (const file of source.files) {
    const entries: Array<{id: string; origHash: string; translation: string}> = [];
    for (const entry of file.entries) {
      const value = lookup.get(`${file.path}\0${entry.id}`);
      if (value !== undefined) {
        entries.push({id: entry.id, origHash: entry.origHash, translation: value});
      }
    }
    if (entries.length > 0) {files.push({path: file.path, entries});}
  }
  return {
    schemaVersion: VN_TRANSLATION_SCHEMA_VERSION,
    format: VN_TRANSLATION_FORMAT,
    engine: source.engine,
    sourceDigest: source.sourceDigest,
    speakers: speakerLookup,
    files,
  };
}

function findGalTranslFileItems(
  fileMeta: ExternalExportFileMeta,
  fileCount: number,
  translatedFiles: ReadonlyMap<string, unknown>,
): GalTranslItem[] | null {
  let raw = translatedFiles.get(fileMeta.exportName) ??
    translatedFiles.get(fileMeta.sourcePath) ??
    translatedFiles.get(`gt_output/${fileMeta.exportName}`) ??
    translatedFiles.get(`gt_input/${fileMeta.exportName}`);
  if (raw === undefined) {
    const suffix = `/${fileMeta.exportName}`;
    for (const [key, value] of translatedFiles) {
      if (key.endsWith(suffix)) {raw = value; break;}
    }
  }
  if (raw === undefined && fileCount === 1 && translatedFiles.size === 1) {
    raw = translatedFiles.values().next().value;
  }
  return isGalTranslArray(raw) ? raw : null;
}

function applyGalTranslFileItems(
  fileMeta: ExternalExportFileMeta,
  items: readonly GalTranslItem[],
  tokenized: boolean,
  entryByFileAndId: ReadonlyMap<string, VnTranslationEntry>,
  entries: Map<string, string>,
  speakers: Record<string, string>,
) {
  const count = Math.min(fileMeta.entryIds.length, items.length);
  for (let i = 0; i < count; i++) {
    const key = `${fileMeta.sourcePath}\0${fileMeta.entryIds[i]}`;
    const sourceEntry = entryByFileAndId.get(key);
    if (!sourceEntry) {continue;}
    const item = items[i];
    const origFormatted = formatEntryOriginal(sourceEntry, tokenized).text;
    if (item.message.trim().length > 0 && item.message !== sourceEntry.original && item.message !== origFormatted) {
      entries.set(key, item.message);
    }
    if (sourceEntry.speaker && typeof item.name === "string" &&
      item.name.trim().length > 0 && item.name !== sourceEntry.speaker && !speakers[sourceEntry.speaker]) {
      speakers[sourceEntry.speaker] = item.name;
    }
  }
}

function collectGalTranslLookup(
  meta: ExternalExportMeta,
  translatedFiles: ReadonlyMap<string, unknown>,
  entryByFileAndId: ReadonlyMap<string, VnTranslationEntry>,
): {entries: Map<string, string>; speakers: Record<string, string>} {
  const entries = new Map<string, string>();
  const speakers: Record<string, string> = {};
  const speakersOverride = translatedFiles.get("speakers.json");
  if (object(speakersOverride) && isFlatTranslationDictionary(speakersOverride)) {
    for (const [k, v] of Object.entries(speakersOverride)) {
      if (v.trim().length > 0 && v !== k) {speakers[k] = v;}
    }
  }
  for (const fileMeta of meta.files) {
    const items = findGalTranslFileItems(fileMeta, meta.files.length, translatedFiles);
    if (items) {
      applyGalTranslFileItems(fileMeta, items, meta.tokenized, entryByFileAndId, entries, speakers);
    }
  }
  return {entries, speakers};
}

function collectParaTranzLookup(
  translatedFiles: ReadonlyMap<string, unknown>,
  entryByFileAndId: ReadonlyMap<string, VnTranslationEntry>,
): Map<string, string> {
  const entries = new Map<string, string>();
  for (const [fileName, raw] of translatedFiles) {
    if (!isParaTranzArray(raw)) {continue;}
    for (const item of raw) {
      const trans = item.translation ?? "";
      if (!trans.trim().length || trans === item.original) {continue;}
      const sep = item.key.lastIndexOf("#");
      const composite = sep > 0
        ? `${item.key.slice(0, sep)}\0${item.key.slice(sep + 1)}`
        : `${fileName}\0${item.key}`;
      if (entryByFileAndId.has(composite)) {entries.set(composite, trans);}
    }
  }
  return entries;
}

function buildEntryIndex(source: VnTranslationDocument): Map<string, VnTranslationEntry> {
  const index = new Map<string, VnTranslationEntry>();
  for (const file of source.files) {
    for (const entry of file.entries) {index.set(`${file.path}\0${entry.id}`, entry);}
  }
  return index;
}

function buildMetaFromGalTranslOriginals(
  origFiles: ReadonlyMap<string, unknown>,
  engine: string,
  filterNoise: boolean,
): ExternalExportMeta {
  const files: VnTranslationFile[] = [];
  const fileMetas: ExternalExportFileMeta[] = [];
  const speakers: Record<string, string> = {};
  const digestChunks: string[] = [engine];
  for (const [relPath, raw] of [...origFiles.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!isGalTranslArray(raw)) {continue;}
    const entries: VnTranslationEntry[] = [];
    const entryIds: string[] = [];
    for (let i = 0; i < raw.length; i++) {
      const item = raw[i];
      const original = item.message;
      const tags = detectProtectedTags(original, engine);
      if (filterNoise && isPureSymbolOrNumber(original, tags)) {continue;}
      const id = String(i + 1);
      const speaker = item.name?.trim() || undefined;
      if (speaker && !(speaker in speakers)) {speakers[speaker] = "";}
      entries.push({
        id,
        kind: "dialogue",
        ...(speaker ? {speaker} : {}),
        original,
        translation: "",
        ...(tags.length ? {tags} : {}),
        origHash: shortOriginalHash(original),
      });
      entryIds.push(id);
      digestChunks.push(`${relPath}#${id}:${original}`);
    }
    if (entries.length > 0) {
      files.push({path: relPath, entries});
      fileMetas.push({exportName: relPath.split("/").pop() || relPath, sourcePath: relPath, entryIds});
    }
  }
  if (files.length === 0) {throw new Error("RUNTIME_TRANSLATION_INVALID");}
  const source = createVnTranslationDocument({
    engine,
    sourceDigest: hashBytes(new TextEncoder().encode(digestChunks.join("\n"))),
    extractedAt: new Date().toISOString(),
    speakers,
    files,
  });
  return {metaVersion: 1, format: "galtransl", tokenized: false, source, files: fileMetas};
}

function buildMetaFromParaTranzOriginals(
  origFiles: ReadonlyMap<string, unknown>,
  engine: string,
  filterNoise: boolean,
): ExternalExportMeta {
  const grouped = new Map<string, VnTranslationEntry[]>();
  const digestChunks: string[] = [engine];
  for (const [relPath, raw] of [...origFiles.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!isParaTranzArray(raw)) {continue;}
    for (const item of raw) {
      const tags = detectProtectedTags(item.original, engine);
      if (filterNoise && isPureSymbolOrNumber(item.original, tags)) {continue;}
      const sep = item.key.lastIndexOf("#");
      const filePath = sep > 0 ? item.key.slice(0, sep) : relPath;
      const id = sep > 0 ? item.key.slice(sep + 1) : item.key;
      const list = grouped.get(filePath) ?? [];
      list.push({
        id,
        kind: "dialogue",
        original: item.original,
        translation: "",
        ...(tags.length ? {tags} : {}),
        origHash: shortOriginalHash(item.original),
      });
      grouped.set(filePath, list);
      digestChunks.push(`${filePath}#${id}:${item.original}`);
    }
  }
  if (grouped.size === 0) {throw new Error("RUNTIME_TRANSLATION_INVALID");}
  const files: VnTranslationFile[] = [];
  const fileMetas: ExternalExportFileMeta[] = [];
  for (const [path, entries] of grouped) {
    files.push({path, entries});
    fileMetas.push({exportName: path.split("/").pop() || path, sourcePath: path, entryIds: entries.map(e => e.id)});
  }
  const source = createVnTranslationDocument({
    engine,
    sourceDigest: hashBytes(new TextEncoder().encode(digestChunks.join("\n"))),
    extractedAt: new Date().toISOString(),
    speakers: {},
    files,
  });
  return {metaVersion: 1, format: "paratranz", tokenized: false, source, files: fileMetas};
}

function buildMetaFromMtoolOriginals(
  dict: Readonly<Record<string, string>>,
  engine: string,
  filterNoise: boolean,
): ExternalExportMeta {
  const entries: VnTranslationEntry[] = [];
  const digestChunks: string[] = [engine];
  let idx = 1;
  for (const original of Object.keys(dict)) {
    if (!original.trim().length) {continue;}
    const tags = detectProtectedTags(original);
    if (filterNoise && isPureSymbolOrNumber(original, tags)) {continue;}
    const id = String(idx++);
    entries.push({
      id,
      kind: "dialogue",
      original,
      translation: "",
      ...(tags.length ? {tags} : {}),
      origHash: shortOriginalHash(original),
    });
    digestChunks.push(`${id}:${original}`);
  }
  if (entries.length === 0) {throw new Error("RUNTIME_TRANSLATION_INVALID");}
  const source = createVnTranslationDocument({
    engine,
    sourceDigest: hashBytes(new TextEncoder().encode(digestChunks.join("\n"))),
    extractedAt: new Date().toISOString(),
    speakers: {},
    files: [{path: "ManualTransFile.json", entries}],
  });
  return {
    metaVersion: 1,
    format: "mtool",
    tokenized: false,
    source,
    files: [{exportName: "ManualTransFile.json", sourcePath: "ManualTransFile.json", entryIds: entries.map(e => e.id)}],
  };
}

/**
 * Synthesize ExternalExportMeta directly from files dumped by third-party tools
 * (VNTextPatch, SExtractor, rpatool, MTool, ParaTranz, etc.) without requiring
 * an internal `.retrom-meta.json` sidecar.
 */
export function buildMetaFromExternalOriginals(
  origFiles: ReadonlyMap<string, unknown>,
  engine: string,
  options?: {filterNoise?: boolean},
): ExternalExportMeta {
  if (!engineIdPattern.test(engine)) {throw new Error("RUNTIME_TRANSLATION_INVALID");}
  const filterNoise = options?.filterNoise === true;
  if ([...origFiles.values()].some(isParaTranzArray)) {
    return buildMetaFromParaTranzOriginals(origFiles, engine, filterNoise);
  }
  if ([...origFiles.values()].some(isGalTranslArray)) {
    return buildMetaFromGalTranslOriginals(origFiles, engine, filterNoise);
  }
  for (const value of origFiles.values()) {
    if (object(value) && isFlatTranslationDictionary(value)) {
      return buildMetaFromMtoolOriginals(value, engine, filterNoise);
    }
  }
  throw new Error("RUNTIME_TRANSLATION_INVALID");
}

export function importExternalTranslations(
  source: VnTranslationDocument,
  meta: ExternalExportMeta,
  translatedFiles: ReadonlyMap<string, unknown>,
  options?: {base?: VnTranslationDocument; existingIssues?: readonly VnTranslationIssue[]},
): VnTranslationMergeResult {
  const apply = (upload: unknown) => options?.base
    ? patchTranslationWithSource(source, options.base, options.existingIssues ?? [], upload)
    : mergeTranslationWithSource(source, upload);

  if (translatedFiles.size === 1) {
    const single = translatedFiles.values().next().value;
    if (object(single) && single.format === VN_TRANSLATION_FORMAT) {return apply(single);}
    if (object(single) && isFlatTranslationDictionary(single)) {return apply(single);}
  }
  const flatCandidate = translatedFiles.get("ManualTransFile.json");
  if (object(flatCandidate) && isFlatTranslationDictionary(flatCandidate)) {return apply(flatCandidate);}

  const entryIndex = buildEntryIndex(source);
  const hasParaTranz = [...translatedFiles.values()].some(isParaTranzArray);
  if (hasParaTranz) {
    const lookup = collectParaTranzLookup(translatedFiles, entryIndex);
    return apply(buildStructuredFromLookup(source, lookup, {}));
  }

  const hasGalTransl = [...translatedFiles.values()].some(isGalTranslArray);
  if (hasGalTransl) {
    const {entries, speakers} = collectGalTranslLookup(meta, translatedFiles, entryIndex);
    return apply(buildStructuredFromLookup(source, entries, speakers));
  }

  throw new Error("RUNTIME_TRANSLATION_INVALID");
}

export {validateStandaloneTranslationPack} from "./standalone.js";
