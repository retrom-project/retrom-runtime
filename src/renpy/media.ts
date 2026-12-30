import {checkSignal} from "../content-io/abort.js";
import {canonicalPath, integer, isDigest, record} from "../content-io/source.js";
import {hashBytes} from "../runtime/identity.js";

export const renpyDerivedMediaDir = ".retrom/media/renpy/";
export const renpyDerivedMediaManifestPath = `${renpyDerivedMediaDir}manifest.json`;
export const renpyDerivedMediaKind = "RENPY_DERIVED_MEDIA";

const maxManifestBytes = 1024 * 1024;
const maxDerivedClips = 512;
const maxCachedMovies = 4;

export type PreparedRenpyMovie = {
  url: string;
  release(): void;
};

export type RenpyDerivedMediaFile = {
  size: number;
  sha256: string;
  read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array>;
  movieBlob(mime: string): Promise<PreparedRenpyMovie>;
};

export type RenpyDerivedMediaRegistry = {
  keys(): readonly string[];
  has(key: string): boolean;
  request(key: string): number;
  poll(reqId: number): number;
  getReadyUrl(key: string): string | null;
  close(): void;
};

type DerivedClipEntry = {
  key: string;
  mime: string;
  file: RenpyDerivedMediaFile;
};

type CachedMovie = {
  url: string;
  movie: PreparedRenpyMovie;
};

function failInvalid(): never {
  throw new Error("RUNTIME_RENPY_MEDIA_INVALID");
}

function normalizeLookupKey(raw: string): string {
  return raw.replaceAll("\\", "/").replace(/^\/+/u, "").normalize("NFC").toLowerCase();
}

function isValidOutputPath(output: unknown, mime: unknown): output is string {
  if (typeof output !== "string" || !output.startsWith(renpyDerivedMediaDir) || !canonicalPath(output)) {
    return false;
  }
  const leaf = output.slice(renpyDerivedMediaDir.length);
  return Boolean(leaf) && !leaf.includes("/") && mime === "video/mp4" && leaf.endsWith(".mp4");
}

function parseManifestRecord(row: unknown): {
  key: string;
  output: string;
  mime: string;
  sizeBytes: number;
  sha256: string;
} {
  if (!record(row) ||
      typeof row.key !== "string" || !row.key || !canonicalPath(row.key) ||
      row.key !== row.key.normalize("NFC").toLowerCase() ||
      !integer(row.sourceSize, 1) || !isDigest(row.sourceSha256) ||
      !isValidOutputPath(row.output, row.mime) ||
      !integer(row.width, 1) || !integer(row.height, 1) ||
      !integer(row.durationMs, 0) || typeof row.hasAudio !== "boolean" ||
      !integer(row.sizeBytes, 1) || !isDigest(row.sha256)) {
    failInvalid();
  }
  return {
    key: row.key,
    output: row.output,
    mime: row.mime as string,
    sizeBytes: row.sizeBytes as number,
    sha256: row.sha256 as string,
  };
}

function indexValidatedClips(
  rows: readonly unknown[],
  files: ReadonlyMap<string, RenpyDerivedMediaFile>,
): Map<string, DerivedClipEntry> {
  const clips = new Map<string, DerivedClipEntry>();
  const remaining = new Set([...files.keys()].filter(path => path !== renpyDerivedMediaManifestPath));
  const usedOutputs = new Set<string>();
  for (const row of rows) {
    const parsed = parseManifestRecord(row);
    if (clips.has(parsed.key) || usedOutputs.has(parsed.output)) {failInvalid();}
    const file = files.get(parsed.output);
    if (!file || file.size !== parsed.sizeBytes || file.sha256 !== parsed.sha256) {failInvalid();}
    usedOutputs.add(parsed.output);
    remaining.delete(parsed.output);
    clips.set(parsed.key, {key: parsed.key, mime: parsed.mime, file});
  }
  if (remaining.size > 0) {failInvalid();}
  return clips;
}

export type RenpyDerivedMediaHost = {
  __retromGetDerivedVideoKeys?: () => string | null;
  __retromRequestDerivedVideo?: (key: string) => number;
  __retromPollDerivedVideo?: (id: number) => number;
  __retromGetDerivedVideoUrl?: (key: string) => string;
};

export function attachRenpyDerivedMediaBridge(
  host: RenpyDerivedMediaHost,
  registry: RenpyDerivedMediaRegistry | null,
): void {
  const keysJson = registry ? JSON.stringify(registry.keys()) : null;
  host.__retromGetDerivedVideoKeys = () => keysJson;
  host.__retromRequestDerivedVideo = key => registry ? registry.request(key) : -1;
  host.__retromPollDerivedVideo = id => registry ? registry.poll(id) : -1;
  host.__retromGetDerivedVideoUrl = key => registry?.getReadyUrl(key) ?? "";
}

export function detachRenpyDerivedMediaBridge(host: RenpyDerivedMediaHost): void {
  delete host.__retromGetDerivedVideoKeys;
  delete host.__retromRequestDerivedVideo;
  delete host.__retromPollDerivedVideo;
  delete host.__retromGetDerivedVideoUrl;
}

export async function loadRenpyDerivedMedia(
  files: ReadonlyMap<string, RenpyDerivedMediaFile>,
  signal?: AbortSignal,
): Promise<RenpyDerivedMediaRegistry | null> {
  if (files.size === 0) {return null;}
  checkSignal(signal);
  const manifest = files.get(renpyDerivedMediaManifestPath);
  if (!manifest || manifest.size <= 0 || manifest.size > maxManifestBytes) {failInvalid();}
  const bytes = await manifest.read(0, manifest.size, signal);
  checkSignal(signal);
  if (hashBytes(bytes) !== manifest.sha256) {failInvalid();}
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(bytes));
  } catch {
    failInvalid();
  }
  if (!record(parsed) ||
      parsed.kind !== renpyDerivedMediaKind ||
      parsed.schemaVersion !== 1 ||
      !isDigest(parsed.sourceIdentity) ||
      !Array.isArray(parsed.records) ||
      parsed.records.length === 0 ||
      parsed.records.length > maxDerivedClips) {
    failInvalid();
  }
  const clips = indexValidatedClips(parsed.records, files);
  return createDerivedMediaRegistry(clips);
}

function createDerivedMediaRegistry(clips: Map<string, DerivedClipEntry>): RenpyDerivedMediaRegistry {
  const ready = new Map<string, CachedMovie>();
  const inFlight = new Map<string, number>();
  const statuses = new Map<number, number>();
  let nextReqId = 1;
  let closed = false;

  const touchLru = (key: string, entry: CachedMovie) => {
    ready.delete(key);
    ready.set(key, entry);
    while (ready.size > maxCachedMovies) {
      const oldest = ready.keys().next().value;
      if (oldest === undefined) {break;}
      const evicted = ready.get(oldest);
      ready.delete(oldest);
      evicted?.movie.release();
    }
  };

  return {
    keys: () => [...clips.keys()],
    has: rawKey => clips.has(normalizeLookupKey(rawKey)),
    getReadyUrl: rawKey => {
      if (closed) {return null;}
      const key = normalizeLookupKey(rawKey);
      const hit = ready.get(key);
      if (!hit) {return null;}
      touchLru(key, hit);
      return hit.url;
    },
    request: rawKey => {
      if (closed) {return -1;}
      const key = normalizeLookupKey(rawKey);
      const entry = clips.get(key);
      if (!entry) {return -1;}
      const cached = ready.get(key);
      if (cached) {
        touchLru(key, cached);
        return 0;
      }
      const existingReq = inFlight.get(key);
      if (existingReq !== undefined) {return existingReq;}
      const reqId = nextReqId++;
      inFlight.set(key, reqId);
      statuses.set(reqId, 0);
      void entry.file.movieBlob(entry.mime)
        .then(movie => {
          inFlight.delete(key);
          if (closed) {
            movie.release();
            statuses.set(reqId, -1);
            return;
          }
          touchLru(key, {movie, url: `url:${movie.url}`});
          statuses.set(reqId, 1);
        })
        .catch(() => {
          inFlight.delete(key);
          statuses.set(reqId, -1);
        });
      return reqId;
    },
    poll: reqId => {
      const st = statuses.get(reqId);
      if (st === undefined) {return -1;}
      if (st !== 0) {statuses.delete(reqId);}
      return st;
    },
    close: () => {
      if (closed) {return;}
      closed = true;
      inFlight.clear();
      statuses.clear();
      for (const item of ready.values()) {item.movie.release();}
      ready.clear();
    },
  };
}
