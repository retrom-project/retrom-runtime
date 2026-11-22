import {checkSignal} from "../content-io/abort.js";
import {ContentIOError} from "../content-io/errors.js";
import {MAX_READ_BYTES, validateReadBounds} from "../content-io/source.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";
import {LazyContentReader} from "../provider/lazy-reader.js";
import {fetchMetadataJson, indexByteBudget} from "../provider/metadata.js";
import {projectContentSource} from "../provider/preload-sources.js";
import {parseProjectIndex} from "../provider/project-index.js";
import {contentHash} from "../runtime/identity.js";
import type {ContentSourceV1, ManagedInputPolicyV1} from "../../contracts/content-io/v1/content-io.js";
import type {PreparedMovie} from "./media.js";

const maximumFiles = 100_000;

export type CatSystem2File = {size: number; read(offset: number, count: number, signal?: AbortSignal): Promise<Uint8Array>};
export type MountedCatSystem2File = CatSystem2File & {sha256: string; movieBlob(mime: string): Promise<PreparedMovie>};

export class CatSystem2Content {
  private readonly controller = new AbortController();
  private readonly signal: AbortSignal;
  private readonly readers = new Set<LazyContentReader>();
  private readonly movies = new Set<() => Promise<void>>();
  private closing?: Promise<void>;

  constructor(private readonly options: AdapterContentOptions) {
    this.signal = options.signal ? AbortSignal.any([this.controller.signal, options.signal]) : this.controller.signal;
  }

  async load(indexURL: string, contentDigest: string): Promise<Map<string, MountedCatSystem2File>> {
    const base = new URL(indexURL, location.href), signal = this.signal;
    const index = parseProjectIndex(await fetchMetadataJson(base, indexByteBudget(maximumFiles, 4096), signal),
      maximumFiles, "UNIQUE_FOLDED");
    if (!index || contentHash(index.files.map(file => ({...file, name: file.path, logicalKey: file.path})), "TREE") !== contentDigest) {
      throw new ContentIOError("SOURCE_INVALID");
    }
    const session = this.options.contentSession, policy = session.inputPolicy("game");
    const files = new Map<string, MountedCatSystem2File>();
    for (const file of index.files) {
      const source = projectContentSource(base, contentDigest, file, policy);
      let reader: LazyContentReader | undefined;
      files.set(file.path, {size: file.sizeBytes, sha256: file.sha256,
        movieBlob: mime => this.openMovie(source, policy, file.sha256, mime), read: async (offset, count, requestSignal) => {
        checkSignal(signal); checkSignal(requestSignal);
        validateReadBounds(file.sizeBytes, offset, count, file.sizeBytes);
        const bytes = new Uint8Array(count);
        if (count === 0) {return bytes;}
        if (!reader) {
          reader = new LazyContentReader(session, source, policy, signal);
          this.readers.add(reader);
        }
        for (let read = 0; read < count; read += MAX_READ_BYTES) {
          const part = bytes.subarray(read, read + MAX_READ_BYTES), at = offset + read;
          const length = reader.tryReadInto(at, part) ?? await reader.readInto(at, part, requestSignal);
          if (length !== part.length) {throw new ContentIOError("LENGTH_MISMATCH");}
          checkSignal(signal); checkSignal(requestSignal);
        }
        return bytes;
      }});
    }
    checkSignal(signal);
    return files;
  }

  close(): Promise<void> {
    this.controller.abort();
    return this.closing ??= this.closeReaders();
  }

  private async closeReaders() {
    const results = await Promise.allSettled([...this.readers].map(reader => reader.close()).concat([...this.movies].map(release => release())));
    this.readers.clear(); this.movies.clear();
    const failure = results.find(result => result.status === "rejected");
    if (failure) {throw failure.reason;}
  }

  private async openMovie(source: ContentSourceV1, policy: ManagedInputPolicyV1, sha256: string, mime: string): Promise<PreparedMovie> {
    const {contentSession} = this.options, signal = this.signal;
    const reader = await contentSession.open(source, policy, signal);
    try {
      const result = await contentSession.materialize(reader.id, {kind: "BLOB", maxBytes: source.sizeBytes}, signal);
      if (result.kind !== "BLOB") {throw new ContentIOError("INTERNAL");}
      if (signal.aborted || result.blob.size !== source.sizeBytes || result.receipt.localSha256 !== sha256) {
        await result.release(); checkSignal(signal); throw new ContentIOError("CHECKSUM_MISMATCH");
      }
      let released: Promise<void> | undefined;
      const release = () => released ??= (async () => {
        try {await result.release();} finally {this.movies.delete(release);}
      })();
      this.movies.add(release);
      return {blob: result.blob.slice(0, result.blob.size, mime),
        release: () => {void release().catch(error => this.options.onFailure?.(error as Error));}};
    } finally {await reader.close();}
  }
}
