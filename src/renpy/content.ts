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
import type {RenpyManifestEntry, ResolvedRenpyEngine} from "./engine-detect.js";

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
  private readonly urls = new Set<string>();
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
      this.files.set(file.path, handle);
      entries.push({path: file.path, size: file.sizeBytes});
    }
    checkSignal(signal);
    this.manifestList = entries;
    return entries;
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
    for (const url of this.urls) {URL.revokeObjectURL(url);}
    this.urls.clear();
    const results = await Promise.allSettled([...this.readers].map(reader => reader.close()));
    this.readers.clear();
    const failure = results.find(result => result.status === "rejected");
    if (failure) {throw failure.reason;}
  }
}
