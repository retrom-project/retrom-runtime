import {checkSignal} from "../content-io/abort.js";

const INDEX_CACHE_NAMESPACE = "retrom-project-index-v1";
const MAX_CACHED_INDEXES = 32;
const RUN_INDEX_PATH_RE = /^\/api\/v1\/runs\/([^/]+)\/resources\/index\/([a-f0-9]{64})$/u;

export type ContentAddressedRunIndex = {
  origin: string;
  runId: string;
  indexId: string;
  resourcePrefix: string;
  cacheKey: string;
};

type RawIndexRecord = {
  schemaVersion: 1;
  files: Array<Record<string, unknown>>;
};

export function parseContentAddressedRunIndex(url: string | URL): ContentAddressedRunIndex | null {
  try {
    const base = typeof globalThis.location?.href === "string" ? globalThis.location.href : "https://runtime.invalid/";
    const parsed = url instanceof URL ? url : new URL(url, base);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.search || parsed.hash) {
      return null;
    }
    const match = RUN_INDEX_PATH_RE.exec(parsed.pathname);
    if (!match) {return null;}
    const [, runId, indexId] = match;
    if (!runId || !indexId) {return null;}
    return {
      origin: parsed.origin,
      runId,
      indexId,
      resourcePrefix: `/api/v1/runs/${runId}/resources/`,
      cacheKey: `${parsed.origin}/__retrom_project_index_v1__/${indexId}`,
    };
  } catch {
    return null;
  }
}

function isRawIndexRecord(value: unknown): value is RawIndexRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {return false;}
  const record = value as Record<string, unknown>;
  return record.schemaVersion === 1 && Array.isArray(record.files) && record.files.length > 0;
}

function openIndexCache(): Promise<Cache | null> {
  const storage = globalThis.caches;
  if (!storage || typeof storage.open !== "function") {return Promise.resolve(null);}
  return storage.open(INDEX_CACHE_NAMESPACE).catch(() => null);
}

function rebindCachedIndex(parsed: unknown, info: ContentAddressedRunIndex): RawIndexRecord | null {
  if (!isRawIndexRecord(parsed)) {return null;}
  const rebound: Array<Record<string, unknown>> = [];
  for (const item of parsed.files) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {return null;}
    const suffix = item.url;
    if (typeof suffix !== "string" || !suffix || suffix.startsWith("/") || suffix.includes("..")) {
      return null;
    }
    rebound.push({...item, url: `${info.resourcePrefix}${suffix}`});
  }
  return {schemaVersion: 1, files: rebound};
}

function normalizeIndexForCache(value: unknown, info: ContentAddressedRunIndex): RawIndexRecord | null {
  if (!isRawIndexRecord(value)) {return null;}
  const normalized: Array<Record<string, unknown>> = [];
  for (const item of value.files) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {return null;}
    const rawUrl = item.url;
    if (typeof rawUrl !== "string" || !rawUrl.startsWith(info.resourcePrefix)) {return null;}
    const suffix = rawUrl.slice(info.resourcePrefix.length);
    if (!suffix || suffix.startsWith("/") || suffix.includes("..")) {return null;}
    normalized.push({...item, url: suffix});
  }
  return {schemaVersion: 1, files: normalized};
}

export async function readCachedRunIndex(
  info: ContentAddressedRunIndex,
  maximum: number,
  signal?: AbortSignal,
): Promise<unknown | null> {
  checkSignal(signal);
  const cache = await openIndexCache();
  if (!cache) {return null;}
  try {
    const response = await cache.match(info.cacheKey);
    checkSignal(signal);
    if (!response) {return null;}
    const text = await response.text();
    checkSignal(signal);
    if (new TextEncoder().encode(text).byteLength > maximum) {
      await cache.delete(info.cacheKey).catch(() => {});
      return null;
    }
    const rebound = rebindCachedIndex(JSON.parse(text) as unknown, info);
    if (!rebound) {
      await cache.delete(info.cacheKey).catch(() => {});
      return null;
    }
    return rebound;
  } catch (error) {
    if (error instanceof Error && error.message === "ABORTED") {throw error;}
    await cache.delete(info.cacheKey).catch(() => {});
    return null;
  }
}

export async function writeCachedRunIndex(info: ContentAddressedRunIndex, value: unknown): Promise<void> {
  const normalized = normalizeIndexForCache(value, info);
  if (!normalized) {return;}
  const cache = await openIndexCache();
  if (!cache) {return;}
  try {
    const keys = await cache.keys();
    const overflow = keys.length - (MAX_CACHED_INDEXES - 1);
    for (let i = 0; i < overflow; i++) {
      const oldest = keys[i];
      if (oldest && oldest.url !== info.cacheKey) {
        await cache.delete(oldest).catch(() => {});
      }
    }
    const body = JSON.stringify(normalized);
    await cache.put(info.cacheKey, new Response(body, {
      headers: {"Content-Type": "application/json; charset=utf-8"},
    }));
  } catch {
    // Persistent index caching is a best-effort optimization; storage failures never block launch.
  }
}
