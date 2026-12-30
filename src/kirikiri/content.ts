import type {AdapterContentOptions} from "../provider/content-inputs.js";
import {fileContentSource, materializeFileBytes} from "../provider/content-inputs.js";
import {eagerPolicy} from "../provider/content-policies.js";
import {LazyContentReader} from "../provider/lazy-reader.js";
import {abi, contractSha256} from "../content-io/identity.js";
import {ContentIOError} from "../content-io/errors.js";
export class KirikiriContent {
  readonly abi = abi;
  readonly contractSha256 = contractSha256;
  private readonly readers = new Set<LazyContentReader>();
  private readonly releases = new Set<() => Promise<void>>();
  private readonly urls = new Set<string>();
  constructor(private readonly options: AdapterContentOptions, private readonly signal?: AbortSignal) {}
  register(projectDigest: string, path: string, url: string, sizeBytes: number) {
    const policy = this.options.contentSession.inputPolicy("game");
    const reader = new LazyContentReader(this.options.contentSession, {identity: {kind: "INDEX_ENTRY", projectDigest, logicalPath: path},
      url, sizeBytes, purpose: "GAME", transport: "RANGE_REQUIRED", etagPolicy: "PIN_STRONG",
      contentLengthPolicy: policy.contentLengthPolicy, }, policy, this.signal);
    this.readers.add(reader); return reader;
  }
  async assets(base: URL) {
    const scriptFiles = [
      {file: "vlfs.js", type: "text/javascript"},
      {file: "index.js", type: "text/javascript"},
      {file: "index.wasm", type: "application/wasm"},
    ] as const;
    const scriptIdentities = scriptFiles.map(({file}) => this.identity(file));
    const archiveIdentity = this.identity("assets.zip");
    const totalBytes = scriptIdentities.reduce((sum, entry) => sum + entry.sizeBytes, archiveIdentity.sizeBytes);
    const loaded = [0, 0, 0, 0];
    let maxReported = -1;
    const emitProgress = () => {
      this.options.startupActivity?.touch();
      const loadedBytes = loaded[0]! + loaded[1]! + loaded[2]! + loaded[3]!;
      if (loadedBytes > maxReported) {
        maxReported = loadedBytes;
        this.options.reportProgress?.({phase: "RUNTIME_ASSET", loadedBytes, totalBytes});
      }
    };
    emitProgress();
    const loadScript = async (index: number) => {
      const {file} = scriptFiles[index]!;
      const identity = scriptIdentities[index]!;
      const bytes = await materializeFileBytes(this.options.contentSession, {...identity, url: new URL(file, base).href},
        eagerPolicy(64 * 1024 * 1024), "CORE_ASSET", this.signal,
        progress => {loaded[index] = Math.min(identity.sizeBytes, progress.readyBytes); emitProgress();});
      loaded[index] = identity.sizeBytes;
      emitProgress();
      return bytes;
    };
    const loadArchive = async () => {
      const policy = eagerPolicy(16 * 1024 * 1024, {result: "BLOB"});
      const reader = await this.options.contentSession.open(fileContentSource({...archiveIdentity,
        url: new URL("assets.zip", base).href}, policy, "CORE_ASSET"), policy, this.signal);
      try {
        const result = await this.options.contentSession.materialize(
          reader.id,
          {kind: "BLOB", maxBytes: policy.maxFileBytes},
          this.signal,
          progress => {loaded[3] = Math.min(archiveIdentity.sizeBytes, progress.readyBytes); emitProgress();},
        );
        if (result.kind !== "BLOB") {throw new ContentIOError("INTERNAL");}
        loaded[3] = archiveIdentity.sizeBytes;
        emitProgress();
        this.releases.add(result.release);
        return result.blob;
      } finally {await reader.close();}
    };
    const [vlfsBytes, scriptBytes, wasmBytes, archive] = await Promise.all([
      loadScript(0), loadScript(1), loadScript(2), loadArchive(),
    ]);
    const [vlfsUrl, scriptUrl, wasmUrl] = [vlfsBytes, scriptBytes, wasmBytes].map((bytes, index) => {
      const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], {type: scriptFiles[index]!.type}));
      this.urls.add(url);
      return url;
    });
    return {vlfsUrl: vlfsUrl!, scriptUrl: scriptUrl!, wasmUrl: wasmUrl!, archive};
  }
  async close() {
    await Promise.all([...this.readers].map(reader => reader.close())); this.readers.clear();
    await Promise.all([...this.releases].map(release => release())); this.releases.clear();
    for (const url of this.urls) {URL.revokeObjectURL(url);} this.urls.clear();
  }
  private identity(file: string) {
    const identity = this.options.assetIndex[`assets/kirikiri/${file}`];
    if (!identity) {throw new ContentIOError("SOURCE_INVALID");} return identity;
  }
}
