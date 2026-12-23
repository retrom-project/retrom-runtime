import {hashBytes} from "../runtime/identity.js";
import {object} from "../runtime/validation.js";
import {
  VN_TRANSLATION_FORMAT,
  VN_TRANSLATION_MAX_ENTRIES,
  VN_TRANSLATION_MAX_FILES,
  VN_TRANSLATION_SCHEMA_VERSION,
  buildMergeResult,
  createVnTranslationDocument,
  createWarningCollector,
  isFlatTranslationDictionary,
  isValidTranslationText,
  mergeTranslationWithSource,
  shortOriginalHash,
  validateAndRepairEntryTranslation,
  type VnTranslationDocument,
  type VnTranslationEntry,
  type VnTranslationFile,
  type VnTranslationIssue,
  type VnTranslationMergeResult,
} from "./schema.js";
import {printfSpecifiers, tokenizeProtectedText} from "./tokens.js";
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

const FLAT_KV_SOURCE_DIGEST = hashBytes(new TextEncoder().encode("retrom-flat-kv-v1"));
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
    translatedFiles.get(`gt_output/${fileMeta.exportName}`) ??
    translatedFiles.get(`gt_input/${fileMeta.exportName}`);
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
  for (const raw of translatedFiles.values()) {
    if (!isParaTranzArray(raw)) {continue;}
    for (const item of raw) {
      const trans = item.translation ?? "";
      if (!trans.trim().length || trans === item.original) {continue;}
      const sep = item.key.lastIndexOf("#");
      if (sep <= 0) {continue;}
      const filePath = item.key.slice(0, sep);
      const id = item.key.slice(sep + 1);
      const composite = `${filePath}\0${id}`;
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

function inferTags(existingTags?: unknown): string[] | undefined {
  if (Array.isArray(existingTags)) {
    const valid = existingTags.filter((item): item is string => isValidTranslationText(item, 512) && item.length > 0);
    return valid.length > 0 ? valid : undefined;
  }
  return undefined;
}

function validateStandaloneFlatKv(
  raw: Readonly<Record<string, string>>,
  expectedEngine: string,
): VnTranslationMergeResult {
  const warnings = createWarningCollector();
  const entries: VnTranslationEntry[] = [];
  let translatedEntries = 0;
  let autoFixedEntries = 0;
  let index = 1;
  for (const [original, value] of Object.entries(raw)) {
    if (!original.trim().length || !value.trim().length || value === original) {continue;}
    if (entries.length >= VN_TRANSLATION_MAX_ENTRIES) {throw new Error("RUNTIME_TRANSLATION_INVALID");}
    const baseEntry: VnTranslationEntry = {
      id: String(index++),
      kind: "dialogue",
      original,
      translation: "",
      origHash: shortOriginalHash(original),
    };
    const checked = validateAndRepairEntryTranslation("dictionary.json", baseEntry, value, warnings);
    if (checked.translation.trim().length > 0) {
      translatedEntries++;
      if (checked.autoFixed) {autoFixedEntries++;}
      entries.push({...baseEntry, translation: checked.translation});
    } else if (printfSpecifiers(original).length > 0) {
      entries.push(baseEntry);
    }
  }
  if (translatedEntries === 0 && warnings.count === 0) {throw new Error("RUNTIME_TRANSLATION_INVALID");}
  const source = createVnTranslationDocument({
    engine: expectedEngine,
    sourceDigest: FLAT_KV_SOURCE_DIGEST,
    extractedAt: new Date().toISOString(),
    speakers: {},
    files: entries.length > 0 ? [{path: "dictionary.json", entries}] : [],
  });
  return buildMergeResult({
    source, inputMode: "flat-kv", speakers: {}, files: source.files,
    translatedEntries, autoFixedEntries, translatedSpeakers: 0,
    unmatchedEntries: 0, hashMismatches: 0, warnings,
  });
}

const standaloneKinds = new Set(["dialogue", "speaker", "choice", "ui", "title", "ruby_base"]);

function parseStandaloneEntryBase(rawEntry: unknown, seenIds: Set<string>): {entry: VnTranslationEntry; rawTrans: string} {
  if (!object(rawEntry) || !isValidTranslationText(rawEntry.id, 256) || !rawEntry.id.length || seenIds.has(rawEntry.id)) {
    throw new Error("RUNTIME_TRANSLATION_INVALID");
  }
  seenIds.add(rawEntry.id);
  if (!isValidTranslationText(rawEntry.original) || !rawEntry.original.length) {
    throw new Error("RUNTIME_TRANSLATION_INVALID");
  }
  const rawTrans = rawEntry.translation === undefined ? "" : rawEntry.translation;
  if (!isValidTranslationText(rawTrans)) {throw new Error("RUNTIME_TRANSLATION_INVALID");}
  const tags = inferTags(rawEntry.tags);
  const kind = typeof rawEntry.kind === "string" && standaloneKinds.has(rawEntry.kind)
    ? (rawEntry.kind as VnTranslationEntry["kind"]) : "dialogue";
  const speaker = typeof rawEntry.speaker === "string" && isValidTranslationText(rawEntry.speaker, 512) &&
    rawEntry.speaker.length > 0 ? rawEntry.speaker : undefined;
  const origHash = typeof rawEntry.origHash === "string" && /^[0-9a-f]{8}$/u.test(rawEntry.origHash)
    ? rawEntry.origHash : shortOriginalHash(rawEntry.original);
  return {
    rawTrans,
    entry: {
      id: rawEntry.id,
      kind,
      ...(speaker ? {speaker} : {}),
      original: rawEntry.original,
      translation: "",
      ...(tags ? {tags} : {}),
      origHash,
    },
  };
}

function normalizeStandaloneEntry(
  filePath: string,
  rawEntry: unknown,
  seenIds: Set<string>,
  warnings: ReturnType<typeof createWarningCollector>,
  counters: {translatedEntries: number; autoFixedEntries: number},
): VnTranslationEntry {
  const {entry: baseEntry, rawTrans} = parseStandaloneEntryBase(rawEntry, seenIds);
  const checked = validateAndRepairEntryTranslation(filePath, baseEntry, rawTrans, warnings);
  if (checked.translation.trim().length > 0) {
    counters.translatedEntries++;
    if (checked.autoFixed) {counters.autoFixedEntries++;}
  }
  return {...baseEntry, translation: checked.translation};
}

function readStandaloneSpeakers(rawSpeakers: unknown): {speakers: Record<string, string>; translatedSpeakers: number} {
  const speakers: Record<string, string> = {};
  let translatedSpeakers = 0;
  if (rawSpeakers === undefined) {return {speakers, translatedSpeakers};}
  if (!object(rawSpeakers)) {throw new Error("RUNTIME_TRANSLATION_INVALID");}
  for (const [k, v] of Object.entries(rawSpeakers)) {
    if (!k.length || !isValidTranslationText(k, 512) || !isValidTranslationText(v, 512)) {
      throw new Error("RUNTIME_TRANSLATION_INVALID");
    }
    speakers[k] = v;
    if (v.trim().length > 0) {translatedSpeakers++;}
  }
  return {speakers, translatedSpeakers};
}

function readStandaloneFiles(
  rawFiles: unknown[],
  warnings: ReturnType<typeof createWarningCollector>,
): {files: VnTranslationFile[]; translatedEntries: number; autoFixedEntries: number} {
  const counters = {translatedEntries: 0, autoFixedEntries: 0};
  const files: VnTranslationFile[] = [];
  let totalEntries = 0;
  for (const fileItem of rawFiles) {
    if (!object(fileItem) || typeof fileItem.path !== "string" || !fileItem.path.length || !Array.isArray(fileItem.entries)) {
      throw new Error("RUNTIME_TRANSLATION_INVALID");
    }
    if (totalEntries + fileItem.entries.length > VN_TRANSLATION_MAX_ENTRIES) {
      throw new Error("RUNTIME_TRANSLATION_INVALID");
    }
    const seenIds = new Set<string>();
    const entries = fileItem.entries.map(item =>
      normalizeStandaloneEntry(fileItem.path as string, item, seenIds, warnings, counters));
    totalEntries += entries.length;
    files.push({path: fileItem.path, entries});
  }
  return {files, ...counters};
}

/**
 * Self-contained validation of a finished translation JSON (canonical
 * retrom-vn-translation-v1 or direct MTool flat-kv dictionary) with zero
 * dependency on reading or unpacking game files on the server.
 */
export function validateStandaloneTranslationPack(
  raw: unknown,
  expectedEngine?: string,
): VnTranslationMergeResult {
  if (!object(raw)) {throw new Error("RUNTIME_TRANSLATION_INVALID");}
  if (expectedEngine !== undefined && !engineIdPattern.test(expectedEngine)) {
    throw new Error("RUNTIME_TRANSLATION_INVALID");
  }
  if (isFlatTranslationDictionary(raw)) {
    if (!expectedEngine) {throw new Error("RUNTIME_TRANSLATION_ENGINE_MISMATCH");}
    return validateStandaloneFlatKv(raw, expectedEngine);
  }
  if (raw.schemaVersion !== VN_TRANSLATION_SCHEMA_VERSION || raw.format !== VN_TRANSLATION_FORMAT) {
    throw new Error("RUNTIME_TRANSLATION_INVALID");
  }
  if (typeof raw.engine !== "string" || !engineIdPattern.test(raw.engine)) {
    throw new Error("RUNTIME_TRANSLATION_INVALID");
  }
  if (expectedEngine && raw.engine !== expectedEngine) {
    throw new Error("RUNTIME_TRANSLATION_ENGINE_MISMATCH");
  }
  if (!Array.isArray(raw.files) || raw.files.length > VN_TRANSLATION_MAX_FILES) {
    throw new Error("RUNTIME_TRANSLATION_INVALID");
  }
  const {speakers, translatedSpeakers} = readStandaloneSpeakers(raw.speakers);
  const warnings = createWarningCollector();
  const {files, translatedEntries, autoFixedEntries} = readStandaloneFiles(raw.files, warnings);
  const sourceDigest = typeof raw.sourceDigest === "string" && /^[0-9a-f]{64}$/u.test(raw.sourceDigest)
    ? raw.sourceDigest : FLAT_KV_SOURCE_DIGEST;
  const extractedAt = typeof raw.extractedAt === "string" && raw.extractedAt.length > 0
    ? raw.extractedAt : new Date().toISOString();
  const source = createVnTranslationDocument({
    engine: raw.engine,
    sourceDigest,
    extractedAt,
    speakers,
    files,
  });
  return buildMergeResult({
    source, inputMode: "structured", speakers, files,
    translatedEntries, autoFixedEntries, translatedSpeakers,
    unmatchedEntries: 0, hashMismatches: 0, warnings,
  });
}
