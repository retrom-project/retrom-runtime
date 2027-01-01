import type {AdapterContentOptions} from "./content-inputs.js";
import {fetchMetadataJson, indexByteBudget} from "./metadata.js";
import {isRetromMetadataPath, parseProjectIndex} from "./project-index.js";
import {checkSignal, combineSignals} from "../content-io/abort.js";
import {verifiedContentAsset} from "../content-io/bootstrap.js";
import {ContentIOError} from "../content-io/errors.js";
import {LazyContentReader} from "./lazy-reader.js";
import {validateReadBounds} from "../content-io/source.js";

export type IndexedSyncGroup = {
  files: {path: string; fileId: string; objectKey: string; sizeBytes: number}[];
  port: MessagePort;
  buffer: SharedArrayBuffer;
  sessionId: string;
  channelId: string;
  epoch: number;
  l1BudgetBytes: number;
  syncClientURL?: string;
};

export type IndexedAsyncGroup = {
  files: {path: string; fileId: string; objectKey: string; sizeBytes: number}[];
  port: MessagePort;
  sessionId: string;
  channelId: string;
  epoch: number;
  syncClientURL?: string;
};

export class IndexedProjectContent {
  private readonly readers = new Map<string, LazyContentReader>();
  private closed = false;
  private readonly controller = new AbortController();
  private readonly scope: ReturnType<typeof combineSignals>;
  private readonly pending = new Set<Promise<unknown>>();
  private syncClientURL: string | undefined;
  private syncClientPending: Promise<string | undefined> | undefined;
  private readonly allowedRetromPrefixes: readonly string[] | null;
  constructor(
    private readonly options: AdapterContentOptions,
    private readonly indexError = "PROJECT_INDEX_INVALID",
    filter?: {overlayRoots?: readonly string[]; allowedMetadataPrefixes?: readonly string[]},
  ) {
    this.scope = combineSignals([this.controller.signal, ...(options.signal ? [options.signal] : [])]);
    this.allowedRetromPrefixes = filter?.overlayRoots !== undefined || filter?.allowedMetadataPrefixes !== undefined
      ? [
        ...(filter?.overlayRoots ?? []).map(root => `${root}/`),
        ...(filter?.allowedMetadataPrefixes ?? []).map(prefix => prefix.endsWith("/") ? prefix : `${prefix}/`),
      ]
      : null;
  }

  project(indexURL: string, contentDigest: string) {
    return this.track(this.load(indexURL, contentDigest));
  }
  readonly read = (path: string, offset: number, length: number): Uint8Array | Promise<Uint8Array> => {
    this.check(); checkSignal(this.scope.signal);
    const reader = this.readers.get(path);
    if (!reader) {throw new ContentIOError("SOURCE_INVALID");}
    validateReadBounds(reader.sizeBytes, offset, length);
    const bytes = new Uint8Array(length);
    if (reader.tryReadInto(offset, bytes) === length) {return bytes;}
    return this.track(reader.readInto(offset, bytes, this.scope.signal).then(count => {
      if (count !== length) {throw new ContentIOError("LENGTH_MISMATCH");}
      return bytes;
    }));
  };
  readonly openSyncGroup = (paths: readonly string[]): Promise<IndexedSyncGroup> =>
    this.track(this.createChannelGroup(paths, this.options.contentSession.createSyncChannelGroup));
  readonly openAsyncGroup = (paths: readonly string[]): Promise<IndexedAsyncGroup> =>
    this.track(this.createChannelGroup(paths, this.options.contentSession.createAsyncChannelGroup));
  readonly syncClient = (fallbackBaseURL?: string): Promise<string | undefined> => this.track(this.resolveSyncClientURL(fallbackBaseURL));
  private async createChannelGroup<T extends {files: readonly {fileId: string; objectKey: string; sizeBytes: number}[]}>(
    paths: readonly string[],
    createGroup: ((fileIds: readonly string[]) => Promise<T>) | undefined,
  ): Promise<Omit<T, "files"> & {files: {path: string; fileId: string; objectKey: string; sizeBytes: number}[]; syncClientURL?: string}> {
    this.check(); checkSignal(this.scope.signal);
    if (typeof createGroup !== "function") {throw new ContentIOError("ABI_MISMATCH");}
    if (!Array.isArray(paths) || paths.length < 1 || paths.length > 128 || new Set(paths).size !== paths.length) {
      throw new ContentIOError("SOURCE_INVALID");
    }
    const ordered: {path: string; reader: LazyContentReader}[] = [];
    for (const path of paths) {
      const reader = this.readers.get(path);
      if (!reader) {throw new ContentIOError("SOURCE_INVALID");}
      ordered.push({path, reader});
    }
    const opened = await Promise.all(ordered.map(async ({path, reader}) => ({path, id: (await reader.open(this.scope.signal)).id})));
    this.check(); checkSignal(this.scope.signal);
    const syncClientURL = await this.resolveSyncClientURL();
    this.check(); checkSignal(this.scope.signal);
    const group = await createGroup.call(this.options.contentSession, opened.map(entry => entry.id));
    return {
      ...group,
      files: group.files.map((entry, index) => ({...entry, path: opened[index]!.path})),
      ...(syncClientURL ? {syncClientURL} : {}),
    };
  }
  private resolveSyncClientURL(fallbackBaseURL?: string): Promise<string | undefined> {
    if (this.syncClientURL) {return Promise.resolve(this.syncClientURL);}
    const base = this.options.runtimeBaseURL ?? fallbackBaseURL;
    if (!base || !this.options.assetIndex["assets/content-io/sync-client.mjs"]) {return Promise.resolve(undefined);}
    return this.syncClientPending ??= verifiedContentAsset(new URL(base, globalThis.location?.href).href,
      this.options.assetIndex, "sync-client.mjs", this.scope.signal).then(blob => {
      if (this.closed) {return undefined;}
      this.syncClientURL = URL.createObjectURL(blob);
      return this.syncClientURL;
    }).catch(error => {this.syncClientPending = undefined; throw error;});
  }
  private track<T>(operation: Promise<T>): Promise<T> {
    this.pending.add(operation);
    return operation.finally(() => this.pending.delete(operation));
  }
  private async load(indexURL: string, contentDigest: string) {
    const {contentSession: session} = this.options, signal = this.scope.signal;
    const base = new URL(indexURL, location.href);
    const index = parseProjectIndex(await fetchMetadataJson(base, indexByteBudget(100000, 4096), signal), 100000, "UNIQUE_FOLDED");
    if (!index) {throw new Error(this.indexError);}
    const policy = session.inputPolicy("game"), files: {path: string; sizeBytes: number}[] = [];
    for (const file of index.files) {
      checkSignal(signal); this.check();
      if (this.allowedRetromPrefixes !== null && isRetromMetadataPath(file.path) &&
        !this.allowedRetromPrefixes.some(prefix => file.path.startsWith(prefix) && !isRetromMetadataPath(file.path.slice(prefix.length)))) {
        continue;
      }
      const url = new URL(file.url, base);
      if (url.origin !== base.origin || file.sizeBytes > policy.maxFileBytes) {throw new ContentIOError("SOURCE_INVALID");}
      this.readers.set(file.path, new LazyContentReader(session,
        {identity: {kind: "INDEX_ENTRY", projectDigest: contentDigest, logicalPath: file.path},
          sizeBytes: file.sizeBytes, url: url.href, purpose: "GAME", transport: "RANGE_REQUIRED", etagPolicy: "PIN_STRONG",
          contentLengthPolicy: policy.contentLengthPolicy}, policy, signal));
      files.push({path: file.path, sizeBytes: file.sizeBytes});
    }
    return files;
  }
  async close() {
    this.closed = true;
    this.controller.abort();
    await Promise.allSettled([...this.pending]);
    this.scope.dispose();
    if (this.syncClientURL) {URL.revokeObjectURL(this.syncClientURL); this.syncClientURL = undefined;}
    const readers = [...this.readers.values()]; this.readers.clear();
    let failed: {reason: unknown} | undefined;
    for (const reader of readers) {
      try {await reader.close();} catch (reason) {failed ??= {reason};}
    }
    if (failed) {throw failed.reason;}
  }
  private check() {if (this.closed) {throw new ContentIOError("ABORTED");}}
}
