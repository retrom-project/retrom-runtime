import {createContentHasher} from "../content-io/bounded-stream.js";
import {checkSignal} from "../content-io/abort.js";
import {BLOCK_BYTES, canonicalPath, integer, isDigest, record} from "../content-io/source.js";
import {hashBytes} from "../runtime/identity.js";
import type {CatSystem2File, MountedCatSystem2File} from "./content.js";

export const sidecarDirectory = "_retrom/catsystem2-media/";
const provenance = `${sidecarDirectory}provenance.json`;

export type PreparedMovie = {blob: Blob; release(): void};
export type MovieRange = {file: CatSystem2File; offset: number; size: number};
export type MovieStream = {bytes: Uint8Array; sha256: string};
export type ConvertedMovie = (name: string, hit: MovieRange | null, stream: MovieStream | null,
    canPlayType: (mime: string) => string) => Promise<PreparedMovie | null>;
type Clip = {sourceSize: number; sourceSha256: string; mime: string; output: MountedCatSystem2File};

export async function preparedMovies(files: ReadonlyMap<string, MountedCatSystem2File>, signal?: AbortSignal): Promise<ConvertedMovie | undefined> {
  const paths = [...files.keys()].filter(path => path.startsWith(sidecarDirectory));
  if (!paths.length) {return undefined;}
  const records = await readProvenance(files.get(provenance), signal);
  const {aliases, clips} = indexClips(records, files, paths);
  const verified = new WeakMap<CatSystem2File, Map<string, Promise<string>>>();
  return async (name, hit, stream, canPlayType) => {
    checkSignal(signal);
    let clip = aliases.get(name);
    if (stream) {
      clip = clips.get(sourceKey(stream.bytes.length, stream.sha256));
    } else if (clip && hit) {
      if (clip.sourceSize !== hit.size || clip.sourceSha256 !== await retainedDigest(verified, hit, signal)) {invalid();}
    } else {return null;}
    return clip && canPlayType(clip.mime) ? clip.output.movieBlob(clip.mime) : null;
  };
}

async function readProvenance(metadata: MountedCatSystem2File | undefined, signal?: AbortSignal): Promise<unknown[]> {
  if (!metadata || metadata.size > 1024 * 1024) {invalid();}
  const bytes = await metadata.read(0, metadata.size, signal);
  if (hashBytes(bytes) !== metadata.sha256) {invalid();}
  let value: unknown;
  try {value = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(bytes));} catch {invalid();}
  if (!record(value) || !isDigest(value.sourceIdentity) || !Array.isArray(value.records) || !value.records.length) {invalid();}
  return value.records;
}

function indexClips(records: readonly unknown[], files: ReadonlyMap<string, MountedCatSystem2File>, paths: readonly string[]) {
  const aliases = new Map<string, Clip>(), clips = new Map<string, Clip>();
  const unused = new Set(paths.filter(path => path !== provenance));
  for (const value of records) {
    const {path, sourceSize, sourceSha256, outputSha256, mime, sources} = parseClip(value);
    const output = files.get(path);
    if (!output?.size || !unused.delete(path) || output.sha256 !== outputSha256) {invalid();}
    const clip = {sourceSize, sourceSha256, mime, output};
    for (const alias of sources) {
      if (!canonicalPath(alias) || alias !== alias.toLowerCase() || aliases.has(alias)) {invalid();}
      aliases.set(alias, clip);
    }
    const key = sourceKey(clip.sourceSize, clip.sourceSha256);
    if (clips.has(key)) {invalid();}
    clips.set(key, clip);
  }
  if (unused.size) {invalid();}
  return {aliases, clips};
}

function parseClip(row: unknown) {
  if (!record(row) || !Array.isArray(row.sources) || !row.sources.length || !integer(row.sourceSize, 1) ||
      !isDigest(row.sourceSha256) || !isDigest(row.outputSha256) || !canonicalPath(row.output) || row.output.includes("/") ||
      (row.mime !== "video/mp4" && row.mime !== "video/webm") || !row.output.endsWith(row.mime === "video/mp4" ? ".mp4" : ".webm")) {invalid();}
  return {path: `${sidecarDirectory}${row.output}`, sourceSize: row.sourceSize, sourceSha256: row.sourceSha256,
    outputSha256: row.outputSha256, mime: row.mime, sources: row.sources as unknown[]};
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
