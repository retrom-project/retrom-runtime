import type {SeekableBlobSource} from "../contract.js";
import type {ContentReaderV1} from "../../contracts/content-io/v1/content-io.js";
import {contentLimits} from "../content-io/limits.js";
import {ContentIOError} from "../content-io/errors.js";
import {fileContentSource, materializeFileBytes, type AdapterContentSession} from "../provider/content-inputs.js";
import {eagerPolicy} from "../provider/content-policies.js";
import {LazyContentReader} from "../provider/lazy-reader.js";
import {importVerifiedFrameModule} from "../provider/verified-module.js";
import type {AssetIndexV1} from "../provider/module-api.js";
import type {RuntimeProgressReporter} from "../internal-adapter.js";
import type {Eka2l1FS} from "./native-saves.js";
import {selectEka2l1ExternalFiles} from "./runtime-packs.js";

export const eka2l1CoreAssetFiles = [
  "eka2l1.data",
  "eka2l1.mjs",
  "eka2l1.wasm",
] as const;

export const eka2l1Rotations = [0, 90, 180, 270] as const;
export type Eka2l1Rotation = typeof eka2l1Rotations[number];

export type Eka2l1FileSource = {url: string; sha256: string; sizeBytes: number};
export type Eka2l1BiosFile = Eka2l1FileSource & {logicalName: string};

export type Eka2l1DeviceProfile = "s60v3" | "s60v5";

export type Eka2l1Parameters = {
  game: Eka2l1FileSource;
  bios: Eka2l1BiosFile[];
  rom?: SeekableBlobSource;
  rofs?: SeekableBlobSource;
  runtimeBaseUrl: string;
  assetIndex: AssetIndexV1;
  deviceProfile?: Eka2l1DeviceProfile;
  rotation: Eka2l1Rotation;
};

export type Eka2l1CoreEvent = {
  type: string;
  payload: Record<string, unknown>;
  at: number;
};

export type Eka2l1Core = {
  HEAPU8: Uint8Array;
  HEAPF32: Float32Array;
  FS: Eka2l1FS;
  ccall: (name: string, returnType: string | null, argTypes: string[], args: unknown[]) => unknown;
  onCoreEvent?: (event: Eka2l1CoreEvent) => void;
  onCommandResult?: (id: number, ok: boolean, payload: Record<string, unknown>) => void;
  _malloc(size: number): number;
  _free(ptr: number): void;
  _eka2l1_web_abi_version(): number;
  _eka2l1_web_init(): number;
  _eka2l1_web_shutdown(): void;
  _eka2l1_web_key(code: number, pressed: number): void;
  _eka2l1_web_touch(pointerId: number, x: number, y: number, action: number): void;
  _eka2l1_web_set_paused(paused: number): void;
  _eka2l1_web_set_rotation(degrees: number): void;
  _eka2l1_web_set_video_mode(mode: number): void;
  _eka2l1_web_set_render_surface_size(maxWidth: number, maxHeight: number): void;
  _eka2l1_web_audio_read(outPtr: number, maxFrames: number): number;
  _eka2l1_web_set_master_volume(volume: number): void;
  _eka2l1_web_frame_count(): number;
  _eka2l1_web_screen_width(): number;
  _eka2l1_web_screen_height(): number;
  _eka2l1_web_fs_write_seq?(): number;
  _eka2l1_web_get_content_read_slot?(): number;
};

export type Eka2l1ModuleFactory = (options: Record<string, unknown>) => Promise<unknown>;
export type Eka2l1ModuleLoader = (win: Window, bytes: Uint8Array, signal?: AbortSignal) => Promise<unknown>;

export type Eka2l1BinaryPayload = Uint8Array | Blob;

export type LoadedEka2l1 = {
  core: Eka2l1Core;
  gameBytes: Uint8Array;
  gameExtension: "sis" | "sisx" | "ngage";
  romBytes: Eka2l1BinaryPayload | null;
  romReader: ContentReaderV1 | null;
  rpkgBytes: Eka2l1BinaryPayload | null;
  rofsReader: ContentReaderV1 | null;
  runtimePacks: {logicalName: string; bytes: Uint8Array}[];
  releaseFirmware(): Promise<void>;
  sendCommand(invoke: () => number, label: string, timeoutMs?: number, signal?: AbortSignal): Promise<Record<string, unknown>>;
  onEvent(listener: (event: Eka2l1CoreEvent) => void): () => void;
  dispose(): Promise<void>;
};

function parseGameExtension(url: string, base: URL): "sis" | "sisx" | "ngage" {
  const match = /\.(sisx|sis|ngage)$/iu.exec(decodeURIComponent(new URL(url, base).pathname));
  if (!match) {throw new Error("EKA2L1_GAME_FORMAT_UNSUPPORTED");}
  return match[1].toLowerCase() as "sis" | "sisx" | "ngage";
}

function validateSource(source: Eka2l1FileSource, maximum: number): void {
  if (!Number.isSafeInteger(source.sizeBytes) || source.sizeBytes < 1 || source.sizeBytes > maximum
      || !/^[0-9a-f]{64}$/u.test(source.sha256)) {
    throw new Error("EKA2L1_FILE_INVALID");
  }
}

async function fetchSource(
  source: Eka2l1FileSource,
  purpose: "GAME" | "FIRMWARE" | "CORE_ASSET",
  maximum: number,
  onProgress: (loaded: number) => void,
  signal?: AbortSignal,
  session?: AdapterContentSession,
): Promise<Uint8Array> {
  validateSource(source, maximum);
  if (!session) {throw new ContentIOError("ABI_MISMATCH");}
  const policy = purpose === "CORE_ASSET"
    ? eagerPolicy(maximum)
    : session.inputPolicy(purpose === "FIRMWARE" ? "external" : "game");
  return materializeFileBytes(session, source, policy, purpose, signal, value => onProgress(value.readyBytes));
}

type FirmwareMaterialized = {
  payload: Eka2l1BinaryPayload;
  release: () => Promise<void>;
};

/**
 * Large Symbian firmware files (40-135MB ROM/RPKG) materialize as a persistent OPFS Blob
 * with zero-copy adoption on warm cache, avoiding 256KB-at-a-time block copying.
 */
async function fetchFirmwarePayload(
  source: Eka2l1FileSource,
  maximum: number,
  onProgress: (loaded: number) => void,
  signal?: AbortSignal,
  session?: AdapterContentSession,
): Promise<FirmwareMaterialized> {
  validateSource(source, maximum);
  if (!session) {throw new ContentIOError("ABI_MISMATCH");}
  const policy = session.inputPolicy("external");
  const requestKind = policy.result === "BLOB" ? "BLOB" : "BYTES";
  const reader = await session.open(fileContentSource(source, policy, "FIRMWARE"), policy, signal);
  try {
    const result = await session.materialize(
      reader.id,
      {kind: requestKind, maxBytes: policy.maxFileBytes},
      signal,
      value => onProgress(value.readyBytes),
    );
    if (result.kind === "BLOB") {
      return {payload: result.blob, release: result.release};
    }
    if (result.kind === "BYTES") {
      return {payload: result.bytes, release: async () => undefined};
    }
    throw new ContentIOError("INTERNAL");
  } finally {
    await reader.close();
  }
}

async function fetchFirmwareBytes(
  source: Eka2l1FileSource,
  maximum: number,
  onProgress: (loaded: number) => void,
  signal?: AbortSignal,
  session?: AdapterContentSession,
): Promise<Uint8Array> {
  const {payload, release} = await fetchFirmwarePayload(source, maximum, onProgress, signal, session);
  try {
    return payload instanceof Uint8Array ? payload : new Uint8Array(await payload.arrayBuffer());
  } finally {
    await release();
  }
}

function validEka2l1Core(value: unknown): value is Eka2l1Core {
  if (!value || typeof value !== "object") {return false;}
  const core = value as Partial<Eka2l1Core>;
  const fns: (keyof Eka2l1Core)[] = [
    "ccall", "_malloc", "_free", "_eka2l1_web_abi_version", "_eka2l1_web_init", "_eka2l1_web_shutdown",
    "_eka2l1_web_key", "_eka2l1_web_touch", "_eka2l1_web_set_paused", "_eka2l1_web_set_rotation",
    "_eka2l1_web_set_video_mode", "_eka2l1_web_set_render_surface_size",
    "_eka2l1_web_audio_read", "_eka2l1_web_set_master_volume", "_eka2l1_web_frame_count",
    "_eka2l1_web_screen_width", "_eka2l1_web_screen_height",
  ];
  return ArrayBuffer.isView(core.HEAPU8) && ArrayBuffer.isView(core.HEAPF32) && Boolean(core.FS)
    && [core.FS?.mkdirTree, core.FS?.writeFile, core.FS?.readFile, core.FS?.readdir, core.FS?.stat, core.FS?.isDir, core.FS?.isFile]
      .every(fn => typeof fn === "function")
    && fns.every(key => typeof core[key] === "function")
    && core._eka2l1_web_abi_version?.() === 1;
}

function openSeekableFirmwareReader(
  source: SeekableBlobSource | undefined,
  role: "rom" | "rofs",
  session: AdapterContentSession | undefined,
  signal?: AbortSignal,
): ContentReaderV1 | null {
  if (!source) {return null;}
  validateSource(source, contentLimits.symbianFirmware);
  if (!session) {throw new ContentIOError("ABI_MISMATCH");}
  const policy = session.inputPolicy(role);
  return new LazyContentReader(session, fileContentSource(source, policy, "FIRMWARE"), policy, signal);
}

function closeReaders(readers: (ContentReaderV1 | null)[]): Promise<PromiseSettledResult<void>[]> {
  return Promise.allSettled(readers.filter((reader): reader is ContentReaderV1 => reader !== null).map(reader => reader.close()));
}

function releasePayloads(items: (FirmwareMaterialized | null | undefined)[]): Promise<PromiseSettledResult<void>[]> {
  return Promise.allSettled(items.filter((item): item is FirmwareMaterialized => item != null).map(item => item.release()));
}

function resolveEka2l1Inputs(
  config: Eka2l1Parameters,
  base: URL,
  session?: AdapterContentSession,
  signal?: AbortSignal,
) {
  const selected = selectEka2l1ExternalFiles(config.bios, {requireRom: !config.rom});
  const rom = config.rom ? null : selected.rom;
  const rpkg = config.rofs ? null : selected.rpkg;
  if (!config.rom && !rom) {throw new Error("EKA2L1_BIOS_MISSING");}
  const assets = eka2l1CoreAssetFiles.map(name => {
    const info = config.assetIndex[`assets/eka2l1/${name}`];
    if (!info) {throw new Error("EKA2L1_ASSET_MISSING");}
    return {name, url: new URL(name, base).href, sha256: info.sha256, sizeBytes: info.sizeBytes};
  });
  return {
    assets,
    rom,
    rpkg,
    packSources: selected.runtimePacks,
    romReader: openSeekableFirmwareReader(config.rom, "rom", session, signal),
    rofsReader: openSeekableFirmwareReader(config.rofs, "rofs", session, signal),
  };
}

function createCommandSender(
  frameWindow: Window,
  pending: Map<number, {resolve: (payload: Record<string, unknown>) => void; reject: (err: Error) => void; timer: number; label: string}>,
) {
  return (
    invoke: () => number,
    label: string,
    timeoutMs = 120000,
    cmdSignal?: AbortSignal,
  ): Promise<Record<string, unknown>> => new Promise((resolve, reject) => {
    if (cmdSignal?.aborted) {reject(new Error("EKA2L1_ABORTED")); return;}
    const id = invoke() >>> 0;
    if (!id) {reject(new Error(`EKA2L1_COMMAND_REJECTED:${label}`)); return;}
    const onAbort = () => {
      const entry = pending.get(id);
      if (!entry) {return;}
      pending.delete(id);
      frameWindow.clearTimeout(entry.timer);
      reject(new Error("EKA2L1_ABORTED"));
    };
    cmdSignal?.addEventListener("abort", onAbort, {once: true});
    const timer = frameWindow.setTimeout(() => {
      pending.delete(id);
      cmdSignal?.removeEventListener("abort", onAbort);
      reject(new Error(`EKA2L1_COMMAND_TIMEOUT:${label}`));
    }, timeoutMs);
    pending.set(id, {
      label,
      timer,
      resolve: payload => {cmdSignal?.removeEventListener("abort", onAbort); resolve(payload);},
      reject: err => {cmdSignal?.removeEventListener("abort", onAbort); reject(err);},
    });
  });
}

export async function loadEka2l1Core(
  config: Eka2l1Parameters,
  frameWindow: Window,
  canvas: HTMLCanvasElement,
  reportProgress: RuntimeProgressReporter,
  signal?: AbortSignal,
  loader: Eka2l1ModuleLoader = importVerifiedFrameModule,
  session?: AdapterContentSession,
): Promise<LoadedEka2l1> {
  const base = new URL(config.runtimeBaseUrl, frameWindow.document.baseURI);
  const gameExtension = parseGameExtension(config.game.url, base);
  const {assets, rom, rpkg, packSources, romReader, rofsReader} = resolveEka2l1Inputs(config, base, session, signal);
  const firmwareReaders = [romReader, rofsReader];

  // On-demand Range ROM and ROFS are never included in startup PROJECT_CONTENT totalBytes.
  const allSources: Eka2l1FileSource[] = [
    ...assets,
    config.game,
    ...(rom ? [rom] : []),
    ...(rpkg ? [rpkg] : []),
    ...packSources,
  ];
  const loaded = allSources.map(() => 0);
  const totalBytes = allSources.reduce((sum, item) => sum + item.sizeBytes, 0);
  reportProgress({phase: "PROJECT_CONTENT", loadedBytes: 0, totalBytes});
  const bumpProgress = (idx: number, n: number) => {
    loaded[idx] = n;
    reportProgress({phase: "PROJECT_CONTENT", loadedBytes: loaded.reduce((a, b) => a + b, 0), totalBytes});
  };

  const listeners = new Set<(event: Eka2l1CoreEvent) => void>();
  const pending = new Map<number, {
    resolve: (payload: Record<string, unknown>) => void;
    reject: (err: Error) => void;
    timer: number;
    label: string;
  }>();

  // Overlap small WASM/data asset load + module instantiation with large ROM/RPKG/game materialization.
  const coreInitPromise = (async () => {
    const assetPayloads = await Promise.all(assets.map((asset, idx) =>
      fetchSource(asset, "CORE_ASSET", 64 * 1024 * 1024, n => bumpProgress(idx, n), signal, session)));
    signal?.throwIfAborted();
    const assetBytes = new Map<string, Uint8Array>();
    assets.forEach((asset, idx) => assetBytes.set(asset.name, assetPayloads[idx]));
    const mjsBytes = assetBytes.get("eka2l1.mjs")!;
    const wasmBytes = assetBytes.get("eka2l1.wasm")!;
    const dataBytes = assetBytes.get("eka2l1.data")!;

    const imported = await loader(frameWindow, mjsBytes, signal);
    if (!imported || typeof imported !== "object" || !("default" in imported) || typeof imported.default !== "function") {
      throw new Error("EKA2L1_CORE_ABI_MISMATCH");
    }
    const factory = imported.default as Eka2l1ModuleFactory;
    const mjsBlobUrl = URL.createObjectURL(new Blob([mjsBytes as Uint8Array<ArrayBuffer>], {type: "text/javascript"}));
    try {
      const value = await factory({
        canvas,
        wasmBinary: wasmBytes,
        mainScriptUrlOrBlob: mjsBlobUrl,
        getPreloadedPackage: () => dataBytes.buffer.slice(dataBytes.byteOffset, dataBytes.byteOffset + dataBytes.byteLength),
        locateFile: (file: string) => new URL(file, base).href,
        print: () => undefined,
        printErr: () => undefined,
        onCoreEvent: (event: Eka2l1CoreEvent) => {
          for (const fn of [...listeners]) {fn(event);}
        },
        onCommandResult: (id: number, ok: boolean, payload: Record<string, unknown>) => {
          const entry = pending.get(id);
          if (!entry) {return;}
          pending.delete(id);
          frameWindow.clearTimeout(entry.timer);
          if (ok) {entry.resolve(payload);}
          else {entry.reject(new Error(typeof payload.error === "string" ? payload.error : `${entry.label} failed`));}
        },
      });
      if (!validEka2l1Core(value)) {
        URL.revokeObjectURL(mjsBlobUrl);
        throw new Error("EKA2L1_CORE_ABI_MISMATCH");
      }
      return {core: value, mjsBlobUrl};
    } catch (err) {
      URL.revokeObjectURL(mjsBlobUrl);
      throw err;
    }
  })();

  let pIdx = assets.length;
  const gameIdx = pIdx++;
  const romIdx = rom ? pIdx++ : -1;
  const rpkgIdx = rpkg ? pIdx++ : -1;
  const packIdxs = packSources.map(() => pIdx++);

  const contentPromise = Promise.all([
    fetchSource(config.game, "GAME", contentLimits.symbianPackage, n => bumpProgress(gameIdx, n), signal, session),
    rom ? fetchFirmwarePayload(rom, contentLimits.symbianFirmware, n => bumpProgress(romIdx, n), signal, session) : Promise.resolve(null),
    rpkg ? fetchFirmwarePayload(rpkg, contentLimits.symbianFirmware, n => bumpProgress(rpkgIdx, n), signal, session) : Promise.resolve(null),
    ...packSources.map((p, i) => fetchFirmwareBytes(p, contentLimits.symbianFirmware, n => bumpProgress(packIdxs[i], n), signal, session)),
  ]);

  let coreInit: {core: Eka2l1Core; mjsBlobUrl: string} | null = null;
  let content: [Uint8Array, FirmwareMaterialized | null, FirmwareMaterialized | null, ...Uint8Array[]];
  try {
    [coreInit, content] = await Promise.all([coreInitPromise, contentPromise]);
  } catch (err) {
    // Ensure blob URL, on-demand ROM/ROFS readers and any materialized firmware leases are cleaned up on failure.
    void closeReaders(firmwareReaders);
    coreInitPromise.then(res => URL.revokeObjectURL(res.mjsBlobUrl), () => undefined);
    contentPromise.then(([, romRes, rpkgRes]) => releasePayloads([romRes, rpkgRes]), () => undefined);
    throw err;
  }

  const {core, mjsBlobUrl} = coreInit;
  const [gameBytes, romRes, rpkgRes, ...packBytesList] = content;
  let firmwareReleased = false;
  const releaseFirmware = async () => {
    if (firmwareReleased) {return;}
    firmwareReleased = true;
    await releasePayloads([romRes, rpkgRes]);
  };

  if (signal?.aborted) {
    URL.revokeObjectURL(mjsBlobUrl);
    await Promise.allSettled([closeReaders(firmwareReaders), releaseFirmware()]);
    signal.throwIfAborted();
  }
  const runtimePacks = packSources.map((p, i) => ({logicalName: p.logicalName, bytes: packBytesList[i]}));
  const sendCommand = createCommandSender(frameWindow, pending);

  const dispose = async () => {
    for (const [id, entry] of pending) {
      frameWindow.clearTimeout(entry.timer);
      entry.reject(new Error("EKA2L1_DISPOSED"));
      pending.delete(id);
    }
    listeners.clear();
    URL.revokeObjectURL(mjsBlobUrl);
    await Promise.allSettled([closeReaders(firmwareReaders), releaseFirmware()]);
  };

  return {
    core,
    gameBytes,
    gameExtension,
    romBytes: romRes?.payload ?? null,
    romReader,
    rpkgBytes: rpkgRes?.payload ?? null,
    rofsReader,
    runtimePacks,
    releaseFirmware,
    sendCommand,
    onEvent: listener => {
      listeners.add(listener);
      return () => {listeners.delete(listener);};
    },
    dispose,
  };
}
