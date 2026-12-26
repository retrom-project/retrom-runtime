import {hashBytes} from "../runtime/identity.js";
import {digest, exact, logicalPath, object} from "../runtime/validation.js";
import {
  autoRepairTranslation,
  countOccurrences,
  detokenizeProtectedText,
  positionalPlaceholders,
  printfSpecifiers,
  samePlaceholderMultiset,
  tokenizeProtectedText,
} from "./tokens.js";

export const VN_TRANSLATION_FORMAT = "retrom-vn-translation-v1" as const;
export const VN_TRANSLATION_SCHEMA_VERSION = 1 as const;
export const VN_TRANSLATION_MAX_BYTES = 64 * 1024 * 1024;
export const VN_TRANSLATION_MAX_FILES = 10_000;
export const VN_TRANSLATION_MAX_ENTRIES = 500_000;
export const VN_TRANSLATION_MAX_SPEAKERS = 10_000;
export const VN_TRANSLATION_MAX_TEXT_LENGTH = 65_536;
export const VN_TRANSLATION_MAX_WARNINGS = 200;
export const VN_TRANSLATION_MAX_ISSUES = 2_000;

export const VN_TRANSLATION_ENTRY_KINDS = [
  "dialogue", "speaker", "choice", "ui", "title", "ruby_base",
] as const;
export type VnTranslationEntryKind = typeof VN_TRANSLATION_ENTRY_KINDS[number];

export type VnTranslationEntry = {
  id: string;
  kind: VnTranslationEntryKind;
  speaker?: string;
  original: string;
  translation: string;
  tags?: string[];
  origHash: string;
};

export type VnTranslationFile = {
  path: string;
  entries: VnTranslationEntry[];
};

export type VnTranslationStats = {
  files: number;
  entries: number;
  speakers: number;
};

export type VnTranslationDocument = {
  schemaVersion: typeof VN_TRANSLATION_SCHEMA_VERSION;
  format: typeof VN_TRANSLATION_FORMAT;
  engine: string;
  sourceDigest: string;
  extractedAt: string;
  stats: VnTranslationStats;
  speakers: Record<string, string>;
  files: VnTranslationFile[];
};

export type VnTranslationIssueCode =
  "HASH_MISMATCH" | "TAG_MISMATCH_FALLBACK" | "FORMAT_MISMATCH_FALLBACK";

export type VnTranslationWarning = {
  code: VnTranslationIssueCode | "UNMATCHED_ENTRY";
  file: string;
  id: string;
  message: string;
  speaker?: string;
  original?: string;
  rejectedTranslation?: string;
  tags?: string[];
};

export type VnTranslationIssue = {
  code: VnTranslationIssueCode;
  file: string;
  id: string;
  speaker?: string;
  original: string;
  rejectedTranslation: string;
  tags?: string[];
  message: string;
};

export type VnTranslationValidationReport = {
  inputMode: "structured" | "flat-kv";
  totalEntries: number;
  translatedEntries: number;
  untranslatedEntries: number;
  autoFixedEntries: number;
  totalSpeakers: number;
  translatedSpeakers: number;
  unmatchedEntries: number;
  hashMismatches: number;
  warningCount: number;
  warnings: VnTranslationWarning[];
};

export type VnTranslationMergeResult = {
  document: VnTranslationDocument;
  report: VnTranslationValidationReport;
  issues: VnTranslationIssue[];
};

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true});
const entryKindSet = new Set<string>(VN_TRANSLATION_ENTRY_KINDS);
const engineIdPattern = /^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$/u;
const shortHashPattern = /^[0-9a-f]{8}$/u;

export function shortOriginalHash(original: string): string {
  return hashBytes(utf8Encoder.encode(original)).slice(0, 8);
}

export function createVnTranslationDocument(input: {
  engine: string;
  sourceDigest: string;
  extractedAt: string;
  speakers: Readonly<Record<string, string>>;
  files: readonly VnTranslationFile[];
}): VnTranslationDocument {
  let entryCount = 0;
  const files = input.files.map(file => {
    entryCount += file.entries.length;
    return {
      path: file.path,
      entries: file.entries.map(entry => ({
        id: entry.id,
        kind: entry.kind,
        ...(entry.speaker ? {speaker: entry.speaker} : {}),
        original: entry.original,
        translation: entry.translation,
        ...(entry.tags?.length ? {tags: [...entry.tags]} : {}),
        origHash: entry.origHash,
      })),
    };
  });
  const sortedSpeakers: Record<string, string> = {};
  for (const key of Object.keys(input.speakers).sort()) {
    sortedSpeakers[key] = input.speakers[key] ?? "";
  }
  return {
    schemaVersion: VN_TRANSLATION_SCHEMA_VERSION,
    format: VN_TRANSLATION_FORMAT,
    engine: input.engine,
    sourceDigest: input.sourceDigest,
    extractedAt: input.extractedAt,
    stats: {
      files: files.length,
      entries: entryCount,
      speakers: Object.keys(sortedSpeakers).length,
    },
    speakers: sortedSpeakers,
    files,
  };
}

function fail(code = "VN_TRANSLATION_INVALID"): never {
  throw new Error(code);
}

export function isValidTranslationText(value: unknown, maxLength = VN_TRANSLATION_MAX_TEXT_LENGTH): value is string {
  return typeof value === "string" && value.length <= maxLength && !value.includes("\0");
}

function validText(value: unknown, maxLength = VN_TRANSLATION_MAX_TEXT_LENGTH): value is string {
  return isValidTranslationText(value, maxLength);
}

function validateSpeakers(raw: unknown, code: string): Record<string, string> {
  if (!object(raw)) {fail(code);}
  const keys = Object.keys(raw);
  if (keys.length > VN_TRANSLATION_MAX_SPEAKERS) {fail(code);}
  const out: Record<string, string> = {};
  for (const key of keys) {
    const value = raw[key];
    if (!key.length || !validText(key, 512) || !validText(value, 512)) {fail(code);}
    out[key] = value;
  }
  return out;
}

function validateTags(raw: unknown, code: string): string[] | undefined {
  if (raw === undefined) {return undefined;}
  if (!Array.isArray(raw) || raw.length > 256) {fail(code);}
  const out: string[] = [];
  for (const item of raw) {
    if (!validText(item, 512) || !item.length) {fail(code);}
    out.push(item);
  }
  return out.length ? out : undefined;
}

function validateEntry(raw: unknown, seenIds: Set<string>, code: string): VnTranslationEntry {
  if (!object(raw) || !exact(raw, ["id", "kind", "original", "translation", "origHash"], ["speaker", "tags"])) {
    fail(code);
  }
  if (!validText(raw.id, 256) || !raw.id.length || seenIds.has(raw.id)) {fail(code);}
  if (typeof raw.kind !== "string" || !entryKindSet.has(raw.kind)) {fail(code);}
  if (!validText(raw.original) || !validText(raw.translation)) {fail(code);}
  if (typeof raw.origHash !== "string" || !shortHashPattern.test(raw.origHash)) {fail(code);}
  if (raw.speaker !== undefined && (!validText(raw.speaker, 512) || !raw.speaker.length)) {fail(code);}
  const tags = validateTags(raw.tags, code);
  seenIds.add(raw.id);
  return {
    id: raw.id,
    kind: raw.kind as VnTranslationEntryKind,
    ...(typeof raw.speaker === "string" ? {speaker: raw.speaker} : {}),
    original: raw.original,
    translation: raw.translation,
    ...(tags ? {tags} : {}),
    origHash: raw.origHash,
  };
}

function validateFile(raw: unknown, seenPaths: Set<string>, totalEntries: {count: number}, code: string): VnTranslationFile {
  if (!object(raw) || !exact(raw, ["path", "entries"])) {fail(code);}
  if (!logicalPath(raw.path) || seenPaths.has(raw.path) || !Array.isArray(raw.entries)) {fail(code);}
  if (totalEntries.count + raw.entries.length > VN_TRANSLATION_MAX_ENTRIES) {fail(code);}
  seenPaths.add(raw.path);
  const seenIds = new Set<string>();
  const entries = raw.entries.map(item => validateEntry(item, seenIds, code));
  totalEntries.count += entries.length;
  return {path: raw.path, entries};
}

export function parseVnTranslationObject(raw: unknown, code = "VN_TRANSLATION_INVALID"): VnTranslationDocument {
  if (!object(raw) || !exact(raw, [
    "schemaVersion", "format", "engine", "sourceDigest", "extractedAt", "stats", "speakers", "files",
  ])) {fail(code);}
  if (raw.schemaVersion !== VN_TRANSLATION_SCHEMA_VERSION || raw.format !== VN_TRANSLATION_FORMAT) {fail(code);}
  if (typeof raw.engine !== "string" || !engineIdPattern.test(raw.engine)) {fail(code);}
  if (!digest(raw.sourceDigest) || typeof raw.extractedAt !== "string" || raw.extractedAt.length > 64) {fail(code);}
  if (!Array.isArray(raw.files) || raw.files.length > VN_TRANSLATION_MAX_FILES) {fail(code);}
  const speakers = validateSpeakers(raw.speakers, code);
  const seenPaths = new Set<string>();
  const totalEntries = {count: 0};
  const files = raw.files.map(item => validateFile(item, seenPaths, totalEntries, code));
  if (!object(raw.stats) || !exact(raw.stats, ["files", "entries", "speakers"])) {fail(code);}
  if (raw.stats.files !== files.length || raw.stats.entries !== totalEntries.count ||
    raw.stats.speakers !== Object.keys(speakers).length) {fail(code);}
  return {
    schemaVersion: VN_TRANSLATION_SCHEMA_VERSION,
    format: VN_TRANSLATION_FORMAT,
    engine: raw.engine,
    sourceDigest: raw.sourceDigest,
    extractedAt: raw.extractedAt,
    stats: {files: files.length, entries: totalEntries.count, speakers: Object.keys(speakers).length},
    speakers,
    files,
  };
}

function isUint8Array(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array || Object.prototype.toString.call(value) === "[object Uint8Array]";
}

export function parseVnTranslationBytes(bytes: Uint8Array, code = "VN_TRANSLATION_INVALID"): VnTranslationDocument {
  if (!isUint8Array(bytes) || !bytes.byteLength || bytes.byteLength > VN_TRANSLATION_MAX_BYTES) {
    fail(code);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8Decoder.decode(bytes));
  } catch {
    fail(code);
  }
  return parseVnTranslationObject(parsed, code);
}

export type WarningCollector = {
  count: number;
  items: VnTranslationWarning[];
  issues: VnTranslationIssue[];
  push(warning: VnTranslationWarning): void;
  pushIssue(issue: VnTranslationIssue): void;
};

export function createWarningCollector(): WarningCollector {
  return {
    count: 0,
    items: [],
    issues: [],
    push(warning) {
      this.count++;
      if (this.items.length < VN_TRANSLATION_MAX_WARNINGS) {
        this.items.push(warning);
      }
    },
    pushIssue(issue) {
      this.push(issue);
      if (this.issues.length < VN_TRANSLATION_MAX_ISSUES) {
        this.issues.push(issue);
      }
    },
  };
}

function formatMismatchMessage(original: string, candidate: string): string | null {
  const origPrintf = printfSpecifiers(original);
  const transPrintf = printfSpecifiers(candidate);
  if (origPrintf.length !== transPrintf.length || origPrintf.some((spec, idx) => spec !== transPrintf[idx])) {
    return `译文格式化占位符与原文不一致（原文：${origPrintf.join(" ") || "无"}，译文：${transPrintf.join(" ") || "无"}），该条已自动回退保留原文`;
  }
  const origPositional = positionalPlaceholders(original);
  const transPositional = positionalPlaceholders(candidate);
  if (!samePlaceholderMultiset(origPositional, transPositional)) {
    return `译文位置占位符与原文不一致（原文：${origPositional.join(" ") || "无"}，译文：${transPositional.join(" ") || "无"}），该条已自动回退保留原文`;
  }
  return null;
}

export function validateAndRepairEntryTranslation(
  filePath: string,
  entry: VnTranslationEntry,
  rawTranslation: string,
  warnings: WarningCollector,
): {translation: string; autoFixed: boolean; rejected: boolean} {
  if (!rawTranslation.trim().length) {
    return {translation: "", autoFixed: false, rejected: false};
  }
  const detok = detokenizeProtectedText(entry.original, entry.tags, rawTranslation);
  const repaired = autoRepairTranslation(entry.original, entry.tags, detok.text);
  const candidate = repaired.text;
  const autoFixed = detok.fuzzyFixed || repaired.autoFixed;

  const formatMessage = formatMismatchMessage(entry.original, candidate);
  if (formatMessage) {
    warnings.pushIssue({
      code: "FORMAT_MISMATCH_FALLBACK",
      file: filePath,
      id: entry.id,
      ...(entry.speaker ? {speaker: entry.speaker} : {}),
      original: entry.original,
      rejectedTranslation: rawTranslation,
      ...(entry.tags?.length ? {tags: [...entry.tags]} : {}),
      message: formatMessage,
    });
    return {translation: "", autoFixed: false, rejected: true};
  }
  for (const tag of entry.tags ?? []) {
    const expected = countOccurrences(entry.original, tag);
    const actual = countOccurrences(candidate, tag);
    if (actual !== expected) {
      warnings.pushIssue({
        code: "TAG_MISMATCH_FALLBACK",
        file: filePath,
        id: entry.id,
        ...(entry.speaker ? {speaker: entry.speaker} : {}),
        original: entry.original,
        rejectedTranslation: rawTranslation,
        ...(entry.tags?.length ? {tags: [...entry.tags]} : {}),
        message: `译文排版/控制标签 ${tag} 数量与原文不一致（期望 ${expected} 处，实际 ${actual} 处），该条已自动回退保留原文`,
      });
      return {translation: "", autoFixed: false, rejected: true};
    }
  }
  return {translation: candidate, autoFixed, rejected: false};
}

export function isFlatTranslationDictionary(value: Record<string, unknown>): value is Record<string, string> {
  if ("schemaVersion" in value || "format" in value || "files" in value) {return false;}
  const keys = Object.keys(value);
  if (keys.length === 0 || keys.length > VN_TRANSLATION_MAX_ENTRIES) {return false;}
  for (const key of keys) {
    const item = value[key];
    if (!validText(key) || !validText(item)) {return false;}
  }
  return true;
}

export function lookupFlatDictionaryEntry(
  entry: VnTranslationEntry,
  dict: Readonly<Record<string, string>>,
): {key: string; value: string} | null {
  const candidates = [entry.original, entry.original.trim()];
  if (entry.tags?.length || printfSpecifiers(entry.original).length > 0 || positionalPlaceholders(entry.original).length > 0) {
    const tokenized = tokenizeProtectedText(entry.original, entry.tags).tokenized;
    if (tokenized !== entry.original) {
      candidates.push(tokenized, tokenized.trim());
    }
  }
  for (const key of candidates) {
    const value = dict[key];
    if (typeof value === "string" && value.trim().length > 0 && value !== entry.original && value !== key) {
      return {key, value};
    }
  }
  return null;
}

export function buildMergeResult(input: {
  source: VnTranslationDocument;
  inputMode: "structured" | "flat-kv";
  speakers: Record<string, string>;
  files: VnTranslationFile[];
  translatedEntries: number;
  autoFixedEntries: number;
  translatedSpeakers: number;
  unmatchedEntries: number;
  hashMismatches: number;
  warnings: WarningCollector;
}): VnTranslationMergeResult {
  const document = createVnTranslationDocument({
    engine: input.source.engine,
    sourceDigest: input.source.sourceDigest,
    extractedAt: input.source.extractedAt,
    speakers: input.speakers,
    files: input.files,
  });
  return {
    document,
    issues: input.warnings.issues,
    report: {
      inputMode: input.inputMode,
      totalEntries: document.stats.entries,
      translatedEntries: input.translatedEntries,
      untranslatedEntries: document.stats.entries - input.translatedEntries,
      autoFixedEntries: input.autoFixedEntries,
      totalSpeakers: document.stats.speakers,
      translatedSpeakers: input.translatedSpeakers,
      unmatchedEntries: input.unmatchedEntries,
      hashMismatches: input.hashMismatches,
      warningCount: input.warnings.count,
      warnings: input.warnings.items,
    },
  };
}

export function applyStructuredEntry(
  filePath: string,
  entry: VnTranslationEntry,
  incoming: UploadedEntry,
  baseValue: string,
  warnings: WarningCollector,
  counters: {translatedEntries: number; autoFixedEntries: number; hashMismatches: number},
): VnTranslationEntry {
  if (incoming.origHash && incoming.origHash !== entry.origHash) {
    counters.hashMismatches++;
    warnings.pushIssue({
      code: "HASH_MISMATCH",
      file: filePath,
      id: entry.id,
      ...(entry.speaker ? {speaker: entry.speaker} : {}),
      original: entry.original,
      rejectedTranslation: incoming.translation,
      ...(entry.tags?.length ? {tags: [...entry.tags]} : {}),
      message: "原文摘要与当前游戏版本不一致，已忽略该条译文",
    });
    if (baseValue.trim().length > 0) {counters.translatedEntries++;}
    return {...entry, translation: baseValue};
  }
  const checked = validateAndRepairEntryTranslation(filePath, entry, incoming.translation, warnings);
  const finalValue = checked.rejected ? baseValue : checked.translation;
  if (finalValue.trim().length > 0) {
    counters.translatedEntries++;
    if (checked.autoFixed) {counters.autoFixedEntries++;}
  }
  return {...entry, translation: finalValue};
}

function mergeFlatDictionary(
  source: VnTranslationDocument,
  dict: Readonly<Record<string, string>>,
): VnTranslationMergeResult {
  const warnings = createWarningCollector();
  const speakers: Record<string, string> = {};
  let translatedSpeakers = 0;
  for (const name of Object.keys(source.speakers)) {
    const mapped = dict[name];
    const value = typeof mapped === "string" && mapped !== name ? mapped : "";
    speakers[name] = value;
    if (value.trim().length > 0) {translatedSpeakers++;}
  }
  let translatedEntries = 0;
  let autoFixedEntries = 0;
  const usedKeys = new Set<string>(Object.keys(speakers).filter(key => speakers[key].length > 0));
  const files = source.files.map(file => ({
    path: file.path,
    entries: file.entries.map(entry => {
      const hit = lookupFlatDictionaryEntry(entry, dict);
      if (hit) {usedKeys.add(hit.key);}
      const checked = validateAndRepairEntryTranslation(file.path, entry, hit?.value ?? "", warnings);
      if (checked.translation.trim().length > 0) {
        translatedEntries++;
        if (checked.autoFixed) {autoFixedEntries++;}
      }
      return {...entry, translation: checked.translation};
    }),
  }));
  const unmatchedEntries = Object.keys(dict).filter(key => !usedKeys.has(key) && dict[key].trim().length > 0).length;
  return buildMergeResult({
    source, inputMode: "flat-kv", speakers, files,
    translatedEntries, autoFixedEntries, translatedSpeakers,
    unmatchedEntries, hashMismatches: 0, warnings,
  });
}

export type UploadedEntry = {translation: string; origHash?: string; file: string; id: string};

function collectUploadedFileEntries(fileItem: unknown, byKey: Map<string, UploadedEntry>, total: {count: number}) {
  if (!object(fileItem) || !logicalPath(fileItem.path) || !Array.isArray(fileItem.entries)) {
    fail("RUNTIME_TRANSLATION_INVALID");
  }
  if (total.count + fileItem.entries.length > VN_TRANSLATION_MAX_ENTRIES) {
    fail("RUNTIME_TRANSLATION_INVALID");
  }
  for (const entryItem of fileItem.entries) {
    if (!object(entryItem) || !validText(entryItem.id, 256) || !entryItem.id.length) {
      fail("RUNTIME_TRANSLATION_INVALID");
    }
    const translation = entryItem.translation === undefined ? "" : entryItem.translation;
    if (!validText(translation)) {fail("RUNTIME_TRANSLATION_INVALID");}
    const origHash = typeof entryItem.origHash === "string" && shortHashPattern.test(entryItem.origHash)
      ? entryItem.origHash : undefined;
    const key = `${fileItem.path}\0${entryItem.id}`;
    if (byKey.has(key)) {fail("RUNTIME_TRANSLATION_INVALID");}
    byKey.set(key, {translation, origHash, file: fileItem.path, id: entryItem.id});
    total.count++;
  }
}

export function readUploadedStructured(raw: Record<string, unknown>) {
  if (raw.schemaVersion !== VN_TRANSLATION_SCHEMA_VERSION || raw.format !== VN_TRANSLATION_FORMAT) {
    fail("RUNTIME_TRANSLATION_INVALID");
  }
  if (typeof raw.engine !== "string" || !engineIdPattern.test(raw.engine)) {
    fail("RUNTIME_TRANSLATION_INVALID");
  }
  if (!Array.isArray(raw.files) || raw.files.length > VN_TRANSLATION_MAX_FILES) {
    fail("RUNTIME_TRANSLATION_INVALID");
  }
  const speakers = raw.speakers === undefined ? {} : validateSpeakers(raw.speakers, "RUNTIME_TRANSLATION_INVALID");
  const byKey = new Map<string, UploadedEntry>();
  const total = {count: 0};
  for (const fileItem of raw.files) {collectUploadedFileEntries(fileItem, byKey, total);}
  const sourceDigest = typeof raw.sourceDigest === "string" && digest(raw.sourceDigest) ? raw.sourceDigest : undefined;
  return {engine: raw.engine, sourceDigest, speakers, byKey};
}

export function finalizeStructuredMerge(input: {
  source: VnTranslationDocument;
  parsed: ReturnType<typeof readUploadedStructured>;
  speakers: Record<string, string>;
  files: VnTranslationFile[];
  matchedKeys: ReadonlySet<string>;
  translatedEntries: number;
  autoFixedEntries: number;
  translatedSpeakers: number;
  hashMismatches: number;
  warnings: WarningCollector;
}): VnTranslationMergeResult {
  let unmatchedEntries = 0;
  for (const [key, item] of input.parsed.byKey) {
    if (input.matchedKeys.has(key)) {continue;}
    unmatchedEntries++;
    if (item.translation.trim().length > 0) {
      input.warnings.push({
        code: "UNMATCHED_ENTRY",
        file: item.file,
        id: item.id,
        message: "翻译条目未在当前游戏原文中找到对应位置",
      });
    }
  }
  if (input.parsed.sourceDigest && input.parsed.sourceDigest !== input.source.sourceDigest &&
    input.matchedKeys.size === 0 && input.parsed.byKey.size > 0) {
    fail("RUNTIME_TRANSLATION_SOURCE_MISMATCH");
  }
  return buildMergeResult({
    source: input.source,
    inputMode: "structured",
    speakers: input.speakers,
    files: input.files,
    translatedEntries: input.translatedEntries,
    autoFixedEntries: input.autoFixedEntries,
    translatedSpeakers: input.translatedSpeakers,
    unmatchedEntries,
    hashMismatches: input.hashMismatches,
    warnings: input.warnings,
  });
}

export function mergeTranslationWithSource(
  source: VnTranslationDocument,
  uploaded: unknown,
): VnTranslationMergeResult {
  if (!object(uploaded)) {fail("RUNTIME_TRANSLATION_INVALID");}
  if (isFlatTranslationDictionary(uploaded)) {return mergeFlatDictionary(source, uploaded);}
  const parsed = readUploadedStructured(uploaded);
  if (parsed.engine !== source.engine) {fail("RUNTIME_TRANSLATION_ENGINE_MISMATCH");}
  const warnings = createWarningCollector();
  const speakers: Record<string, string> = {};
  let translatedSpeakers = 0;
  for (const name of Object.keys(source.speakers)) {
    const value = parsed.speakers[name] ?? "";
    speakers[name] = value;
    if (value.trim().length > 0) {translatedSpeakers++;}
  }
  const matchedKeys = new Set<string>();
  const counters = {translatedEntries: 0, autoFixedEntries: 0, hashMismatches: 0};
  const files = source.files.map(file => ({
    path: file.path,
    entries: file.entries.map(entry => {
      const key = `${file.path}\0${entry.id}`;
      const incoming = parsed.byKey.get(key);
      if (!incoming) {return {...entry, translation: ""};}
      matchedKeys.add(key);
      return applyStructuredEntry(file.path, entry, incoming, "", warnings, counters);
    }),
  }));
  return finalizeStructuredMerge({
    source, parsed, speakers, files, matchedKeys,
    translatedEntries: counters.translatedEntries,
    autoFixedEntries: counters.autoFixedEntries,
    translatedSpeakers,
    hashMismatches: counters.hashMismatches,
    warnings,
  });
}
