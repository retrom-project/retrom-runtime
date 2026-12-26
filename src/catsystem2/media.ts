import {createContentHasher} from "../content-io/bounded-stream.js";
import {checkSignal} from "../content-io/abort.js";
import {BLOCK_BYTES, canonicalPath, integer, isDigest, record} from "../content-io/source.js";
import {hashBytes} from "../runtime/identity.js";
import type {CatSystem2File, MountedCatSystem2File} from "./content.js";

export const catSystem2DerivedMediaDir = ".retrom/media/catsystem2/";
export const catSystem2DerivedMediaManifestPath = `${catSystem2DerivedMediaDir}manifest.json`;
export const catSystem2DerivedMediaKind = "CATSYSTEM2_DERIVED_MEDIA";

export type PreparedMovie = {blob: Blob; release(): void};
export type MovieRange = {file: CatSystem2File; offset: number; size: number};
export type MovieStream = {bytes: Uint8Array; sha256: string};
export type ConvertedMovie = (name: string, hit: MovieRange | null, stream: MovieStream | null,
    canPlayType: (mime: string) => string) => Promise<PreparedMovie | null>;
type Clip = {path: string; mime: string; output: MountedCatSystem2File};

export function mountedMovieSource(files: WeakMap<CatSystem2File, MountedCatSystem2File>, prepared?: ConvertedMovie): ConvertedMovie {
  return async (name, hit, stream, canPlayType) => {
    const converted = await prepared?.(name, hit, stream, canPlayType);
    if (converted || stream || !hit || hit.offset !== 0 || hit.size !== hit.file.size) {return converted ?? null;}
    const original = files.get(hit.file);
    const mime = name.endsWith(".webm") ? "video/webm" : /\.(mp4|m4v)$/u.test(name) ? "video/mp4" : null;
    return original && mime && canPlayType(mime) ? original.movieBlob(mime) : null;
  };
}

export async function preparedMovies(files: ReadonlyMap<string, MountedCatSystem2File>, signal?: AbortSignal): Promise<ConvertedMovie | undefined> {
  const paths = [...files.keys()].filter(path => path.startsWith(catSystem2DerivedMediaDir));
  if (!paths.length) {return undefined;}
  const records = await readManifest(files.get(catSystem2DerivedMediaManifestPath), signal);
  const {aliases, clips} = indexClips(records, files, paths);
  const verified = new WeakMap<CatSystem2File, Map<string, Promise<string>>>();
  return async (name, hit, stream, canPlayType) => {
    checkSignal(signal);
    const named = aliases.get(name);
    const key = stream ? sourceKey(stream.bytes.length, stream.sha256) :
      named && hit ? sourceKey(hit.size, await retainedDigest(verified, hit, signal)) : null;
    if (key === null) {return null;}
    const match = named?.get(key);
    if (!stream && !match) {invalid();}
    const clip = match ?? clips.get(key)?.find(candidate => canPlayType(candidate.mime));
    return clip && canPlayType(clip.mime) ? clip.output.movieBlob(clip.mime) : null;
  };
}

async function readManifest(metadata: MountedCatSystem2File | undefined, signal?: AbortSignal): Promise<unknown[]> {
  if (!metadata || metadata.size <= 0 || metadata.size > 1024 * 1024) {invalid();}
  const bytes = await metadata.read(0, metadata.size, signal);
  if (hashBytes(bytes) !== metadata.sha256) {invalid();}
  let value: unknown;
  try {value = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(bytes));} catch {invalid();}
  if (!record(value) || value.kind !== catSystem2DerivedMediaKind || value.schemaVersion !== 1 ||
      !isDigest(value.sourceIdentity) || !Array.isArray(value.records) || !value.records.length) {invalid();}
  return value.records;
}

function indexClips(records: readonly unknown[], files: ReadonlyMap<string, MountedCatSystem2File>, paths: readonly string[]) {
  const aliases = new Map<string, Map<string, Clip>>(), clips = new Map<string, Clip[]>();
  const sourceByOutput = new Map<string, string>();
  const unused = new Set(paths.filter(path => path !== catSystem2DerivedMediaManifestPath));
  for (const value of records) {
    const {path, sourceSize, sourceSha256, sizeBytes, sha256, mime, sources} = parseClip(value);
    const output = files.get(path);
    const key = sourceKey(sourceSize, sourceSha256), previousKey = sourceByOutput.get(path);
    if (!output || output.size !== sizeBytes || output.sha256 !== sha256 || (previousKey !== undefined && previousKey !== key)) {invalid();}
    unused.delete(path);
    const clip = {path, mime, output};
    registerAliases(aliases, sources, key, clip);
    if (previousKey === undefined) {
      const group = clips.get(key) ?? [];
      group.push(clip);
      clips.set(key, group);
      sourceByOutput.set(path, key);
    }
  }
  if (unused.size) {invalid();}
  for (const group of clips.values()) {group.sort((left, right) => left.path < right.path ? -1 : 1);}
  return {aliases, clips};
}

function registerAliases(aliases: Map<string, Map<string, Clip>>, names: readonly unknown[], source: string, clip: Clip) {
  for (const name of names) {
    if (!canonicalPath(name) || name !== name.toLowerCase()) {invalid();}
    const mappings = aliases.get(name) ?? new Map<string, Clip>();
    const previous = mappings.get(source);
    if (previous && (previous.mime !== clip.mime || previous.output.sha256 !== clip.output.sha256)) {invalid();}
    if (!previous) {mappings.set(source, clip);}
    aliases.set(name, mappings);
  }
}

function validOutputPath(output: unknown, mime: unknown): output is string {
  if (typeof output !== "string" || !output.startsWith(catSystem2DerivedMediaDir) || !canonicalPath(output)) {return false;}
  const leaf = output.slice(catSystem2DerivedMediaDir.length);
  if (!leaf || leaf.includes("/")) {return false;}
  return (mime === "video/mp4" && leaf.endsWith(".mp4")) || (mime === "video/webm" && leaf.endsWith(".webm"));
}

function validClipMetadata(row: Record<string, unknown>): boolean {
  return integer(row.width, 1) && integer(row.height, 1) && integer(row.durationMs, 0) &&
    typeof row.hasAudio === "boolean" && integer(row.sizeBytes, 1) && isDigest(row.sha256);
}

function parseClip(row: unknown) {
  if (!record(row) || !Array.isArray(row.sources) || !row.sources.length || !integer(row.sourceSize, 1) ||
      !isDigest(row.sourceSha256) || !validOutputPath(row.output, row.mime) || !validClipMetadata(row)) {invalid();}
  return {
    path: row.output,
    sourceSize: row.sourceSize as number,
    sourceSha256: row.sourceSha256 as string,
    sizeBytes: row.sizeBytes as number,
    sha256: row.sha256 as string,
    mime: row.mime as string,
    sources: row.sources as unknown[],
  };
}

function sourceKey(size: number, sha256: string) {return `${size}:${sha256}`;}

function retainedDigest(cache: WeakMap<CatSystem2File, Map<string, Promise<string>>>, hit: MovieRange, signal?: AbortSignal) {
  let file = cache.get(hit.file);
  if (!file) {file = new Map(); cache.set(hit.file, file);}
  const key = `${hit.offset}:${hit.size}`;
  const digest = file.get(key) ?? hashRange(hit, signal).catch(error => {file.delete(key); throw error;});
  file.set(key, digest);
  return digest;
}

async function hashRange(hit: MovieRange, signal?: AbortSignal) {
  const hash = createContentHasher();
  try {
    for (let consumed = 0; consumed < hit.size; consumed += BLOCK_BYTES) {
      checkSignal(signal);
      const size = Math.min(BLOCK_BYTES, hit.size - consumed);
      hash.update(await hit.file.read(hit.offset + consumed, size, signal));
    }
    return hash.digest();
  } finally {hash.destroy();}
}

function invalid(): never {throw new Error("RUNTIME_CATSYSTEM2_MEDIA_INVALID");}
