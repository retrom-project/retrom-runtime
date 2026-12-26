import {object} from "../runtime/validation.js";
import {
  VN_TRANSLATION_FORMAT,
  VN_TRANSLATION_SCHEMA_VERSION,
  applyStructuredEntry,
  buildMergeResult,
  createWarningCollector,
  finalizeStructuredMerge,
  isFlatTranslationDictionary,
  isValidTranslationText,
  lookupFlatDictionaryEntry,
  readUploadedStructured,
  validateAndRepairEntryTranslation,
  type VnTranslationDocument,
  type VnTranslationEntry,
  type VnTranslationIssue,
  type VnTranslationMergeResult,
} from "./schema.js";
import {tokenizeProtectedText} from "./tokens.js";

export type VnTranslationDeltaScope = "pending" | "issues" | "untranslated";

export type VnTranslationExportEntry = VnTranslationEntry & {
  tokenMap?: Record<string, string>;
  issue?: {
    code: VnTranslationIssue["code"];
    rejectedTranslation: string;
    message: string;
  };
};

export type VnTranslationExportDocument = {
  schemaVersion: typeof VN_TRANSLATION_SCHEMA_VERSION;
  format: typeof VN_TRANSLATION_FORMAT;
  engine: string;
  sourceDigest: string;
  extractedAt: string;
  tokenized?: boolean;
  deltaScope?: VnTranslationDeltaScope;
  stats: {files: number; entries: number; speakers: number};
  speakers: Record<string, string>;
  files: Array<{path: string; entries: VnTranslationExportEntry[]}>;
};

export type VnTranslationInlineEdit = {
  file: string;
  id: string;
  translation: string;
  dismiss?: boolean;
};

function formatExportEntry(
  entry: VnTranslationEntry,
  tokenized: boolean,
  issue?: VnTranslationIssue,
): VnTranslationExportEntry {
  const tok = tokenized ? tokenizeProtectedText(entry.original, entry.tags) : null;
  const hasTokenMap = Boolean(tok && Object.keys(tok.tokenMap).length > 0);
  return {
    id: entry.id,
    kind: entry.kind,
    ...(entry.speaker ? {speaker: entry.speaker} : {}),
    original: tok ? tok.tokenized : entry.original,
    translation: entry.translation,
    ...(entry.tags?.length ? {tags: [...entry.tags]} : {}),
    ...(hasTokenMap ? {tokenMap: tok!.tokenMap} : {}),
    origHash: entry.origHash,
    ...(issue ? {
      issue: {
        code: issue.code,
        rejectedTranslation: issue.rejectedTranslation,
        message: issue.message,
      },
    } : {}),
  };
}

/**
 * Produce an export-ready source document, optionally wrapping protected tags
 * and printf specifiers into neutral `⟦T1⟧`..`⟦TN⟧` tokens for safer LLM translation.
 */
export function buildExportSourceDocument(
  source: VnTranslationDocument,
  options: {tokenized?: boolean} = {},
): VnTranslationExportDocument {
  const tokenized = options.tokenized === true;
  const files = source.files.map(file => ({
    path: file.path,
    entries: file.entries.map(entry => formatExportEntry(entry, tokenized)),
  }));
  return {
    schemaVersion: VN_TRANSLATION_SCHEMA_VERSION,
    format: VN_TRANSLATION_FORMAT,
    engine: source.engine,
    sourceDigest: source.sourceDigest,
    extractedAt: source.extractedAt,
    ...(tokenized ? {tokenized: true} : {}),
    stats: {...source.stats},
    speakers: {...source.speakers},
    files,
  };
}

function shouldIncludeDeltaEntry(
  scope: VnTranslationDeltaScope,
  hasIssue: boolean,
  isUntranslated: boolean,
): boolean {
  if (scope === "issues") {return hasIssue;}
  if (scope === "untranslated") {return isUntranslated && !hasIssue;}
  return hasIssue || isUntranslated;
}

function collectPendingSpeakers(
  source: VnTranslationDocument,
  current: VnTranslationDocument,
  scope: VnTranslationDeltaScope,
): Record<string, string> {
  if (scope === "issues") {return {};}
  const speakers: Record<string, string> = {};
  for (const name of Object.keys(source.speakers).sort()) {
    if (!(current.speakers[name] ?? "").trim().length) {
      speakers[name] = "";
    }
  }
  return speakers;
}

/**
 * Export a compact delta JSON containing only pending (issues + untranslated),
 * issue-only, or untranslated-only entries so admins can rework a tiny file
 * instead of touching a multi-megabyte full translation.
 */
export function buildTranslationDeltaDocument(
  source: VnTranslationDocument,
  current: VnTranslationDocument,
  issues: readonly VnTranslationIssue[],
  options: {scope?: VnTranslationDeltaScope; tokenized?: boolean} = {},
): {document: VnTranslationExportDocument; issueCount: number; untranslatedCount: number} {
  const scope = options.scope ?? "pending";
  const tokenized = options.tokenized === true;
  const currentByKey = indexExistingEntries(current);
  const issueByKey = indexExistingIssues(issues);
  const speakers = collectPendingSpeakers(source, current, scope);

  let entryCount = 0;
  let issueCount = 0;
  let untranslatedCount = 0;
  const files: Array<{path: string; entries: VnTranslationExportEntry[]}> = [];

  for (const file of source.files) {
    const picked: VnTranslationExportEntry[] = [];
    for (const entry of file.entries) {
      const key = `${file.path}\0${entry.id}`;
      const isUntranslated = !(currentByKey.get(key) ?? "").trim().length;
      const issue = issueByKey.get(key);
      if (!shouldIncludeDeltaEntry(scope, Boolean(issue), isUntranslated)) {continue;}
      if (issue) {issueCount++;}
      else {untranslatedCount++;}
      picked.push(formatExportEntry({...entry, translation: ""}, tokenized, issue));
      entryCount++;
    }
    if (picked.length > 0) {
      files.push({path: file.path, entries: picked});
    }
  }

  return {
    issueCount,
    untranslatedCount,
    document: {
      schemaVersion: VN_TRANSLATION_SCHEMA_VERSION,
      format: VN_TRANSLATION_FORMAT,
      engine: source.engine,
      sourceDigest: source.sourceDigest,
      extractedAt: source.extractedAt,
      ...(tokenized ? {tokenized: true} : {}),
      deltaScope: scope,
      stats: {files: files.length, entries: entryCount, speakers: Object.keys(speakers).length},
      speakers,
      files,
    },
  };
}

function indexExistingEntries(doc: VnTranslationDocument): Map<string, string> {
  const map = new Map<string, string>();
  for (const file of doc.files) {
    for (const entry of file.entries) {
      map.set(`${file.path}\0${entry.id}`, entry.translation);
    }
  }
  return map;
}

function indexExistingIssues(issues: readonly VnTranslationIssue[]): Map<string, VnTranslationIssue> {
  const map = new Map<string, VnTranslationIssue>();
  for (const issue of issues) {
    map.set(`${issue.file}\0${issue.id}`, issue);
  }
  return map;
}

/**
 * Incrementally merge a patch upload (structured partial/full JSON or flat KV)
 * into an existing stored translation, preserving untouched valid entries and
 * updating/clearing per-entry issues cleanly.
 */
export function patchTranslationWithSource(
  source: VnTranslationDocument,
  existing: VnTranslationDocument,
  existingIssues: readonly VnTranslationIssue[],
  patchUpload: unknown,
): VnTranslationMergeResult {
  if (!object(patchUpload)) {throw new Error("RUNTIME_TRANSLATION_INVALID");}
  const existingMap = indexExistingEntries(existing);
  const priorIssues = indexExistingIssues(existingIssues);
  const warnings = createWarningCollector();

  if (isFlatTranslationDictionary(patchUpload)) {
    return patchFlatDictionary(source, existing, existingMap, priorIssues, patchUpload, warnings);
  }
  return patchStructuredUpload(source, existing, existingMap, priorIssues, patchUpload, warnings);
}

function patchFlatDictionary(
  source: VnTranslationDocument,
  existing: VnTranslationDocument,
  existingMap: ReadonlyMap<string, string>,
  priorIssues: ReadonlyMap<string, VnTranslationIssue>,
  dict: Readonly<Record<string, string>>,
  warnings: ReturnType<typeof createWarningCollector>,
): VnTranslationMergeResult {
  const speakers: Record<string, string> = {};
  let translatedSpeakers = 0;
  const usedKeys = new Set<string>();
  for (const name of Object.keys(source.speakers)) {
    const incoming = dict[name];
    const value = typeof incoming === "string" && incoming.trim().length > 0 && incoming !== name
      ? (usedKeys.add(name), incoming)
      : (existing.speakers[name] ?? "");
    speakers[name] = value;
    if (value.trim().length > 0) {translatedSpeakers++;}
  }
  let translatedEntries = 0;
  let autoFixedEntries = 0;
  const files = source.files.map(file => ({
    path: file.path,
    entries: file.entries.map(entry => {
      const key = `${file.path}\0${entry.id}`;
      const baseValue = existingMap.get(key) ?? "";
      const hit = lookupFlatDictionaryEntry(entry, dict);
      if (!hit) {
        const carried = priorIssues.get(key);
        if (carried && !baseValue.trim().length) {warnings.pushIssue(carried);}
        if (baseValue.trim().length > 0) {translatedEntries++;}
        return {...entry, translation: baseValue};
      }
      usedKeys.add(hit.key);
      const checked = validateAndRepairEntryTranslation(file.path, entry, hit.value, warnings);
      const finalValue = checked.rejected ? baseValue : checked.translation;
      if (finalValue.trim().length > 0) {
        translatedEntries++;
        if (checked.autoFixed) {autoFixedEntries++;}
      }
      return {...entry, translation: finalValue};
    }),
  }));
  const unmatchedEntries = Object.keys(dict).filter(key => !usedKeys.has(key) && dict[key].trim().length > 0).length;
  return buildMergeResult({
    source, inputMode: "flat-kv", speakers, files,
    translatedEntries, autoFixedEntries, translatedSpeakers,
    unmatchedEntries, hashMismatches: 0, warnings,
  });
}

function patchStructuredUpload(
  source: VnTranslationDocument,
  existing: VnTranslationDocument,
  existingMap: ReadonlyMap<string, string>,
  priorIssues: ReadonlyMap<string, VnTranslationIssue>,
  rawUpload: Record<string, unknown>,
  warnings: ReturnType<typeof createWarningCollector>,
): VnTranslationMergeResult {
  const parsed = readUploadedStructured(rawUpload);
  if (parsed.engine !== source.engine) {throw new Error("RUNTIME_TRANSLATION_ENGINE_MISMATCH");}
  const speakers: Record<string, string> = {};
  let translatedSpeakers = 0;
  for (const name of Object.keys(source.speakers)) {
    const incoming = parsed.speakers[name];
    const value = typeof incoming === "string" && incoming.trim().length > 0
      ? incoming : (existing.speakers[name] ?? "");
    speakers[name] = value;
    if (value.trim().length > 0) {translatedSpeakers++;}
  }
  const matchedKeys = new Set<string>();
  const counters = {translatedEntries: 0, autoFixedEntries: 0, hashMismatches: 0};
  const files = source.files.map(file => ({
    path: file.path,
    entries: file.entries.map(entry => {
      const key = `${file.path}\0${entry.id}`;
      const baseValue = existingMap.get(key) ?? "";
      const incoming = parsed.byKey.get(key);
      if (!incoming || !incoming.translation.trim().length) {
        if (incoming) {matchedKeys.add(key);}
        const carried = priorIssues.get(key);
        if (carried && !baseValue.trim().length) {warnings.pushIssue(carried);}
        if (baseValue.trim().length > 0) {counters.translatedEntries++;}
        return {...entry, translation: baseValue};
      }
      matchedKeys.add(key);
      return applyStructuredEntry(file.path, entry, incoming, baseValue, warnings, counters);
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

/**
 * Apply targeted inline edits from the Admin Issue Editor directly onto an
 * existing translation, validating tags/printf specifiers and clearing resolved
 * or explicitly dismissed issues.
 */
export function applyInlineTranslationEdits(
  source: VnTranslationDocument,
  existing: VnTranslationDocument,
  existingIssues: readonly VnTranslationIssue[],
  edits: readonly VnTranslationInlineEdit[],
): VnTranslationMergeResult {
  if (!Array.isArray(edits) || edits.length === 0 || edits.length > 200) {
    throw new Error("RUNTIME_TRANSLATION_INVALID");
  }
  const editByKey = new Map<string, VnTranslationInlineEdit>();
  for (const item of edits) {
    if (!item || typeof item.file !== "string" || typeof item.id !== "string" ||
      !isValidTranslationText(item.translation)) {
      throw new Error("RUNTIME_TRANSLATION_INVALID");
    }
    editByKey.set(`${item.file}\0${item.id}`, item);
  }

  const existingMap = indexExistingEntries(existing);
  const priorIssues = indexExistingIssues(existingIssues);
  const warnings = createWarningCollector();
  const matched = new Set<string>();
  let translatedEntries = 0;
  let autoFixedEntries = 0;

  const files = source.files.map(file => ({
    path: file.path,
    entries: file.entries.map(entry => {
      const key = `${file.path}\0${entry.id}`;
      const baseValue = existingMap.get(key) ?? "";
      const edit = editByKey.get(key);
      if (!edit) {
        const carried = priorIssues.get(key);
        if (carried && !baseValue.trim().length) {warnings.pushIssue(carried);}
        if (baseValue.trim().length > 0) {translatedEntries++;}
        return {...entry, translation: baseValue};
      }
      matched.add(key);
      if (edit.dismiss === true || !edit.translation.trim().length) {
        return {...entry, translation: ""};
      }
      const checked = validateAndRepairEntryTranslation(file.path, entry, edit.translation, warnings);
      const finalValue = checked.rejected ? baseValue : checked.translation;
      if (finalValue.trim().length > 0) {
        translatedEntries++;
        if (checked.autoFixed) {autoFixedEntries++;}
      }
      return {...entry, translation: finalValue};
    }),
  }));

  if (matched.size === 0) {throw new Error("RUNTIME_TRANSLATION_INVALID");}
  const translatedSpeakers = Object.values(existing.speakers).filter(v => v.trim().length > 0).length;
  return buildMergeResult({
    source, inputMode: "structured", speakers: existing.speakers, files,
    translatedEntries, autoFixedEntries, translatedSpeakers,
    unmatchedEntries: editByKey.size - matched.size, hashMismatches: 0, warnings,
  });
}
