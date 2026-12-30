import {checkSignal} from "../content-io/abort.js";
import {ContentIOError} from "../content-io/errors.js";
import {MAX_READ_BYTES, validateReadBounds} from "../content-io/source.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";
import {materializeFileBytes} from "../provider/content-inputs.js";
import {eagerPolicy} from "../provider/content-policies.js";
import {LazyContentReader} from "../provider/lazy-reader.js";
import {fetchMetadataJson, indexByteBudget} from "../provider/metadata.js";
import {projectContentSource} from "../provider/preload-sources.js";
import {parseProjectIndex} from "../provider/project-index.js";
import {contentHash} from "../runtime/identity.js";
import type {ContentSourceV1} from "../../contracts/content-io/v1/content-io.js";
import type {RenpyManifestEntry, ResolvedRenpyEngine} from "./engine-detect.js";
import {
  loadRenpyDerivedMedia,
  renpyDerivedMediaDir,
  type PreparedRenpyMovie,
  type RenpyDerivedMediaFile,
  type RenpyDerivedMediaRegistry,
} from "./media.js";

const maximumFiles = 100_000;
const engineAssetMaxBytes = 64 * 1024 * 1024;

export type RenpyEngineAssets =
  | {
      engine: "renpy8";
      jsUrl: string;
      wasmBytes: Uint8Array;
      dataBytes: Uint8Array;
      engineZipBytes: Uint8Array;
    }
  | {
      engine: "renpy7";
      jsUrl: string;
      wasmBytes: Uint8Array;
      pyappDataBytes: Uint8Array;
      pyappDataJsUrl: string;
      pythonHomeDataBytes: Uint8Array;
      pythonHomeDataJsUrl: string;
      engineZipBytes: Uint8Array;
    };

type FileHandle = {
  path: string;
  size: number;
  getReader(): LazyContentReader;
  tryReadSync(offset: number, length: number): Uint8Array | null;
  readRange(offset: number, length: number): Promise<Uint8Array>;
};

export class RenpyContent {
  private readonly controller = new AbortController();
  private readonly signal: AbortSignal;
  private readonly readers = new Set<LazyContentReader>();
  private readonly files = new Map<string, FileHandle>();
  private readonly derivedFiles = new Map<string, RenpyDerivedMediaFile>();
  private readonly movieReleases = new Set<() => Promise<void>>();
  private readonly urls = new Set<string>();
  private derivedMedia: RenpyDerivedMediaRegistry | null = null;
  private manifestList: RenpyManifestEntry[] = [];
  private closing?: Promise<void>;

  constructor(private readonly options: AdapterContentOptions) {
    this.signal = options.signal ? AbortSignal.any([this.controller.signal, options.signal]) : this.controller.signal;
  }

  get manifest(): readonly RenpyManifestEntry[] {
    return this.manifestList;
  }

  async load(indexURL: string, contentDigest: string): Promise<readonly RenpyManifestEntry[]> {
    const base = new URL(indexURL, location.href);
    const signal = this.signal;
    const index = parseProjectIndex(
      await fetchMetadataJson(base, indexByteBudget(maximumFiles, 4096), signal),
      maximumFiles,
      "UNIQUE_FOLDED",
    );
    if (!index || contentHash(index.files.map(file => ({...file, name: file.path, logicalKey: file.path})), "TREE") !== contentDigest) {
      throw new ContentIOError("SOURCE_INVALID");
    }
    const session = this.options.contentSession;
    const policy = session.inputPolicy("game");
    const entries: RenpyManifestEntry[] = [];
    for (const file of index.files) {
      const source = projectContentSource(base, contentDigest, file, policy);
      let reader: LazyContentReader | undefined;
      const getReader = () => {
        if (!reader) {
          reader = new LazyContentReader(session, source, policy, signal);
          this.readers.add(reader);
        }
        return reader;
      };
      const handle: FileHandle = {
        path: file.path,
        size: file.sizeBytes,
        getReader,
        tryReadSync: (offset, length) => {
          checkSignal(signal);
          validateReadBounds(file.sizeBytes, offset, length, file.sizeBytes);
          if (length === 0) {return new Uint8Array(0);}
          if (!reader) {return null;}
          const bytes = new Uint8Array(length);
          for (let read = 0; read < length; read += MAX_READ_BYTES) {
            const part = bytes.subarray(read, read + MAX_READ_BYTES);
            const got = reader.tryReadInto(offset + read, part);
            if (got !== part.length) {return null;}
          }
          return bytes;
        },
        readRange: async (offset, length) => {
          checkSignal(signal);
          validateReadBounds(file.sizeBytes, offset, length, file.sizeBytes);
          const bytes = new Uint8Array(length);
          if (length === 0) {return bytes;}
          const active = getReader();
          for (let read = 0; read < length; read += MAX_READ_BYTES) {
            const part = bytes.subarray(read, read + MAX_READ_BYTES);
            const at = offset + read;
            const got = active.tryReadInto(at, part) ?? await active.readInto(at, part, signal);
            if (got !== part.length) {throw new ContentIOError("LENGTH_MISMATCH");}
            checkSignal(signal);
          }
          return bytes;
        },
      };
      if (file.path.startsWith(renpyDerivedMediaDir)) {
        this.derivedFiles.set(file.path, {
          size: file.sizeBytes,
          sha256: file.sha256,
          read: (offset, length) => handle.readRange(offset, length),
          movieBlob: mime => this.materializeDerivedMovie(source, file.sha256, mime),
        });
        continue;
      }
      if (file.path.startsWith(".retrom/") || file.path.includes("/.retrom/")) {
        continue;
      }
      this.files.set(file.path, handle);
      entries.push({path: file.path, size: file.sizeBytes});
    }
    checkSignal(signal);
    this.manifestList = entries;
    return entries;
  }

  async loadDerivedMedia(): Promise<RenpyDerivedMediaRegistry | null> {
    this.derivedMedia = await loadRenpyDerivedMedia(this.derivedFiles, this.signal);
    return this.derivedMedia;
  }

  private async materializeDerivedMovie(
    source: ContentSourceV1,
    expectedSha256: string,
    mime: string,
  ): Promise<PreparedRenpyMovie> {
    const {contentSession} = this.options;
    const signal = this.signal;
    const reader = await contentSession.open(source, contentSession.inputPolicy("game", "movie"), signal);
    try {
      const result = await contentSession.materialize(reader.id, {kind: "BLOB", maxBytes: source.sizeBytes}, signal);
      if (result.kind !== "BLOB") {throw new ContentIOError("INTERNAL");}
      if (signal.aborted || result.blob.size !== source.sizeBytes || result.receipt.localSha256 !== expectedSha256) {
        await result.release();
        checkSignal(signal);
        throw new ContentIOError("CHECKSUM_MISMATCH");
      }
      const url = URL.createObjectURL(result.blob.slice(0, result.blob.size, mime));
      let releaseTask: Promise<void> | undefined;
      const release = () => releaseTask ??= (async () => {
        URL.revokeObjectURL(url);
        try {await result.release();} finally {this.movieReleases.delete(release);}
      })();
      this.movieReleases.add(release);
      return {
        url,
        release: () => {void release().catch(error => this.options.onFailure?.(error as Error));},
      };
    } finally {
      await reader.close();
    }
  }

  tryReadSync(path: string, offset: number, length: number): Uint8Array | null {
    const file = this.files.get(path);
    if (!file) {throw new ContentIOError("SOURCE_INVALID");}
    return file.tryReadSync(offset, length);
  }

  readRange(path: string, offset: number, length: number): Promise<Uint8Array> {
    const file = this.files.get(path);
    if (!file) {return Promise.reject(new ContentIOError("SOURCE_INVALID"));}
    return file.readRange(offset, length);
  }

  async loadEngineAssets(runtimeBaseURL: string, engine: ResolvedRenpyEngine): Promise<RenpyEngineAssets> {
    const base = new URL(runtimeBaseURL, location.href);
    const loadFile = async (rel: string) => {
      const assetPath = `assets/renpy_web/${rel}`;
      const identity = this.options.assetIndex[assetPath];
      if (!identity) {throw new ContentIOError("SOURCE_INVALID");}
      return materializeFileBytes(
        this.options.contentSession,
        {...identity, url: new URL(rel, base).href},
        eagerPolicy(engineAssetMaxBytes),
        "CORE_ASSET",
        this.signal,
      );
    };
    const toBlobUrl = (bytes: Uint8Array, type: string) => {
      const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], {type}));
      this.urls.add(url);
      return url;
    };

    if (engine === "renpy8") {
      const [jsBytes, wasmBytes, dataBytes, engineZipBytes] = await Promise.all([
        loadFile("renpy8/renpy.js"),
        loadFile("renpy8/renpy.wasm"),
        loadFile("renpy8/renpy.data"),
        loadFile("renpy8/engine8.zip"),
      ]);
      return {
        engine: "renpy8",
        jsUrl: toBlobUrl(jsBytes, "text/javascript"),
        wasmBytes,
        dataBytes,
        engineZipBytes,
      };
    }

    const [jsBytes, wasmBytes, pyappDataBytes, pyappDataJsBytes, pythonHomeDataBytes, pythonHomeDataJsBytes, engineZipBytes] =
      await Promise.all([
        loadFile("renpy7/index.js"),
        loadFile("renpy7/index.wasm"),
        loadFile("renpy7/pyapp.data"),
        loadFile("renpy7/pyapp-data.js"),
        loadFile("renpy7/pythonhome.data"),
        loadFile("renpy7/pythonhome-data.js"),
        loadFile("renpy7/engine7.zip"),
      ]);
    return {
      engine: "renpy7",
      jsUrl: toBlobUrl(jsBytes, "text/javascript"),
      wasmBytes,
      pyappDataBytes,
      pyappDataJsUrl: toBlobUrl(pyappDataJsBytes, "text/javascript"),
      pythonHomeDataBytes,
      pythonHomeDataJsUrl: toBlobUrl(pythonHomeDataJsBytes, "text/javascript"),
      engineZipBytes,
    };
  }

  close(): Promise<void> {
    this.controller.abort();
    return this.closing ??= this.closeAll();
  }

  private async closeAll() {
    this.derivedMedia?.close();
    this.derivedMedia = null;
    for (const url of this.urls) {URL.revokeObjectURL(url);}
    this.urls.clear();
    const results = await Promise.allSettled([
      ...[...this.readers].map(reader => reader.close()),
      ...[...this.movieReleases].map(release => release()),
    ]);
    this.readers.clear();
    this.movieReleases.clear();
    const failure = results.find(result => result.status === "rejected");
    if (failure) {throw failure.reason;}
  }
}
