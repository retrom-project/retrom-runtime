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
  shortOriginalHash,
  validateAndRepairEntryTranslation,
  type VnTranslationEntry,
  type VnTranslationFile,
  type VnTranslationMergeResult,
} from "./schema.js";
import {detectProtectedTags, positionalPlaceholders, printfSpecifiers} from "./tokens.js";

const FLAT_KV_SOURCE_DIGEST = hashBytes(new TextEncoder().encode("retrom-flat-kv-v1"));
const PARATRANZ_SOURCE_DIGEST = hashBytes(new TextEncoder().encode("retrom-paratranz-v1"));
const engineIdPattern = /^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$/u;
const standaloneKinds = new Set(["dialogue", "speaker", "choice", "ui", "title", "ruby_base"]);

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
    const detectedTags = detectProtectedTags(original, expectedEngine);
    const baseEntry: VnTranslationEntry = {
      id: String(index++),
      kind: "dialogue",
      original,
      translation: "",
      ...(detectedTags.length ? {tags: detectedTags} : {}),
      origHash: shortOriginalHash(original),
    };
    const checked = validateAndRepairEntryTranslation("dictionary.json", baseEntry, value, warnings);
    if (checked.translation.trim().length > 0) {
      translatedEntries++;
      if (checked.autoFixed) {autoFixedEntries++;}
      entries.push({...baseEntry, translation: checked.translation});
    } else if (detectedTags.length > 0 || printfSpecifiers(original).length > 0 || positionalPlaceholders(original).length > 0) {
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

function parseParaTranzKey(rawKey: string): {filePath: string; id: string} {
  const sep = rawKey.lastIndexOf("#");
  if (sep > 0 && sep < rawKey.length - 1) {
    return {filePath: rawKey.slice(0, sep), id: rawKey.slice(sep + 1)};
  }
  return {filePath: "paratranz.json", id: rawKey};
}

function parseParaTranzItem(item: unknown): {filePath: string; id: string; original: string; rawTrans: string} {
  if (!object(item) || !isValidTranslationText(item.key, 512) || !item.key.length ||
    !isValidTranslationText(item.original) || !item.original.length) {
    throw new Error("RUNTIME_TRANSLATION_INVALID");
  }
  const rawTrans = item.translation === undefined ? "" : item.translation;
  if (!isValidTranslationText(rawTrans)) {throw new Error("RUNTIME_TRANSLATION_INVALID");}
  const {filePath, id} = parseParaTranzKey(item.key);
  return {filePath, id, original: item.original, rawTrans};
}

function getOrCreateParaTranzBucket(
  grouped: Map<string, {seenIds: Set<string>; entries: VnTranslationEntry[]}>,
  filePath: string,
  id: string,
) {
  let bucket = grouped.get(filePath);
  if (!bucket) {
    if (grouped.size >= VN_TRANSLATION_MAX_FILES) {throw new Error("RUNTIME_TRANSLATION_INVALID");}
    bucket = {seenIds: new Set(), entries: []};
    grouped.set(filePath, bucket);
  }
  if (bucket.seenIds.has(id)) {throw new Error("RUNTIME_TRANSLATION_INVALID");}
  bucket.seenIds.add(id);
  return bucket;
}

function validateStandaloneParaTranz(
  raw: readonly unknown[],
  expectedEngine: string,
): VnTranslationMergeResult {
  if (raw.length === 0 || raw.length > VN_TRANSLATION_MAX_ENTRIES) {
    throw new Error("RUNTIME_TRANSLATION_INVALID");
  }
  const warnings = createWarningCollector();
  const grouped = new Map<string, {seenIds: Set<string>; entries: VnTranslationEntry[]}>();
  let translatedEntries = 0;
  let autoFixedEntries = 0;

  for (const item of raw) {
    const {filePath, id, original, rawTrans} = parseParaTranzItem(item);
    const bucket = getOrCreateParaTranzBucket(grouped, filePath, id);
    const detectedTags = detectProtectedTags(original, expectedEngine);
    const baseEntry: VnTranslationEntry = {
      id,
      kind: "dialogue",
      original,
      translation: "",
      ...(detectedTags.length ? {tags: detectedTags} : {}),
      origHash: shortOriginalHash(original),
    };
    const effectiveTrans = rawTrans === original ? "" : rawTrans;
    const checked = validateAndRepairEntryTranslation(filePath, baseEntry, effectiveTrans, warnings);
    if (checked.translation.trim().length > 0) {
      translatedEntries++;
      if (checked.autoFixed) {autoFixedEntries++;}
    }
    bucket.entries.push({...baseEntry, translation: checked.translation});
  }

  if (translatedEntries === 0 && warnings.count === 0) {throw new Error("RUNTIME_TRANSLATION_INVALID");}
  const files: VnTranslationFile[] = [...grouped.entries()].map(([path, bucket]) => ({path, entries: bucket.entries}));
  const source = createVnTranslationDocument({
    engine: expectedEngine,
    sourceDigest: PARATRANZ_SOURCE_DIGEST,
    extractedAt: new Date().toISOString(),
    speakers: {},
    files,
  });
  return buildMergeResult({
    source, inputMode: "structured", speakers: {}, files,
    translatedEntries, autoFixedEntries, translatedSpeakers: 0,
    unmatchedEntries: 0, hashMismatches: 0, warnings,
  });
}

function validateStandaloneStructured(
  raw: Record<string, unknown>,
  expectedEngine?: string,
): VnTranslationMergeResult {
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

/**
 * Self-contained validation of a finished translation JSON (canonical
 * retrom-vn-translation-v1, direct MTool flat-kv dictionary, or direct
 * ParaTranz JSON array) with zero dependency on reading or unpacking game
 * files on the server.
 */
export function validateStandaloneTranslationPack(
  raw: unknown,
  expectedEngine?: string,
): VnTranslationMergeResult {
  if (expectedEngine !== undefined && !engineIdPattern.test(expectedEngine)) {
    throw new Error("RUNTIME_TRANSLATION_INVALID");
  }
  if (Array.isArray(raw)) {
    if (!expectedEngine) {throw new Error("RUNTIME_TRANSLATION_ENGINE_MISMATCH");}
    return validateStandaloneParaTranz(raw, expectedEngine);
  }
  if (!object(raw)) {throw new Error("RUNTIME_TRANSLATION_INVALID");}
  if (isFlatTranslationDictionary(raw)) {
    if (!expectedEngine) {throw new Error("RUNTIME_TRANSLATION_ENGINE_MISMATCH");}
    return validateStandaloneFlatKv(raw, expectedEngine);
  }
  return validateStandaloneStructured(raw, expectedEngine);
}
