import {contentLimits} from "../content-io/limits.js";
import {ContentIOError} from "../content-io/errors.js";
import {materializeFileBytes, type AdapterContentSession} from "../provider/content-inputs.js";
import {eagerPolicy} from "../provider/content-policies.js";
import {importVerifiedFrameModule} from "../provider/verified-module.js";
import type {AssetIndexV1} from "../provider/module-api.js";
import type {RuntimeProgressReporter} from "../internal-adapter.js";
import type {Eka2l1FS} from "./native-saves.js";

export const eka2l1CoreAssetFiles = [
  "eka2l1.data",
  "eka2l1.mjs",
  "eka2l1.wasm",
] as const;

export const eka2l1Rotations = [0, 90, 180, 270] as const;
export type Eka2l1Rotation = typeof eka2l1Rotations[number];

export type Eka2l1FileSource = {url: string; sha256: string; sizeBytes: number};
export type Eka2l1BiosFile = Eka2l1FileSource & {logicalName: string};

export type Eka2l1Parameters = {
  game: Eka2l1FileSource;
  bios: Eka2l1BiosFile[];
  runtimeBaseUrl: string;
  assetIndex: AssetIndexV1;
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
  _eka2l1_web_audio_read(outPtr: number, maxFrames: number): number;
  _eka2l1_web_set_master_volume(volume: number): void;
  _eka2l1_web_frame_count(): number;
  _eka2l1_web_screen_width(): number;
  _eka2l1_web_screen_height(): number;
};

export type Eka2l1ModuleFactory = (options: Record<string, unknown>) => Promise<unknown>;
export type Eka2l1ModuleLoader = (win: Window, bytes: Uint8Array, signal?: AbortSignal) => Promise<unknown>;

export type LoadedEka2l1 = {
  core: Eka2l1Core;
  gameBytes: Uint8Array;
  gameExtension: "sis" | "sisx" | "ngage";
  romBytes: Uint8Array;
  rpkgBytes: Uint8Array | null;
  sendCommand(invoke: () => number, label: string, timeoutMs?: number, signal?: AbortSignal): Promise<Record<string, unknown>>;
  onEvent(listener: (event: Eka2l1CoreEvent) => void): () => void;
  dispose(): void;
};

function parseGameExtension(url: string, base: URL): "sis" | "sisx" | "ngage" {
  const match = /\.(sisx|sis|ngage)$/iu.exec(decodeURIComponent(new URL(url, base).pathname));
  if (!match) {throw new Error("EKA2L1_GAME_FORMAT_UNSUPPORTED");}
  return match[1].toLowerCase() as "sis" | "sisx" | "ngage";
}

function selectFirmwareFiles(bios: readonly Eka2l1BiosFile[]): {rom: Eka2l1BiosFile; rpkg: Eka2l1BiosFile | null} {
  const rom = bios.find(f => f.logicalName.toLowerCase() === "symbian.rom")
    ?? bios.find(f => f.logicalName.toLowerCase().endsWith(".rom"));
  if (!rom) {throw new Error("EKA2L1_BIOS_MISSING");}
  const rpkg = bios.find(f => f.logicalName.toLowerCase() === "symbian.rpkg")
    ?? bios.find(f => f.logicalName.toLowerCase().endsWith(".rpkg"))
    ?? null;
  return {rom, rpkg};
}

async function fetchSource(
  source: Eka2l1FileSource,
  purpose: "GAME" | "FIRMWARE" | "CORE_ASSET",
  maximum: number,
  onProgress: (loaded: number) => void,
  signal?: AbortSignal,
  session?: AdapterContentSession,
): Promise<Uint8Array> {
  if (!Number.isSafeInteger(source.sizeBytes) || source.sizeBytes < 1 || source.sizeBytes > maximum
      || !/^[0-9a-f]{64}$/u.test(source.sha256)) {
    throw new Error("EKA2L1_FILE_INVALID");
  }
  if (!session) {throw new ContentIOError("ABI_MISMATCH");}
  const policy = purpose === "CORE_ASSET"
    ? eagerPolicy(maximum)
    : session.inputPolicy(purpose === "FIRMWARE" ? "external" : "game");
  return materializeFileBytes(session, source, policy, purpose, signal, value => onProgress(value.readyBytes));
}

function validEka2l1Core(value: unknown): value is Eka2l1Core {
  if (!value || typeof value !== "object") {return false;}
  const core = value as Partial<Eka2l1Core>;
  const fns: (keyof Eka2l1Core)[] = [
    "ccall", "_malloc", "_free", "_eka2l1_web_abi_version", "_eka2l1_web_init", "_eka2l1_web_shutdown",
    "_eka2l1_web_key", "_eka2l1_web_touch", "_eka2l1_web_set_paused", "_eka2l1_web_set_rotation",
    "_eka2l1_web_audio_read", "_eka2l1_web_set_master_volume", "_eka2l1_web_frame_count",
    "_eka2l1_web_screen_width", "_eka2l1_web_screen_height",
  ];
  return ArrayBuffer.isView(core.HEAPU8) && ArrayBuffer.isView(core.HEAPF32) && Boolean(core.FS)
    && [core.FS?.mkdirTree, core.FS?.writeFile, core.FS?.readFile, core.FS?.readdir, core.FS?.stat, core.FS?.isDir, core.FS?.isFile]
      .every(fn => typeof fn === "function")
    && fns.every(key => typeof core[key] === "function")
    && core._eka2l1_web_abi_version?.() === 1;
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
  const {rom, rpkg} = selectFirmwareFiles(config.bios);
  const assets = eka2l1CoreAssetFiles.map(name => {
    const path = `assets/eka2l1/${name}`;
    const info = config.assetIndex[path];
    if (!info) {throw new Error("EKA2L1_ASSET_MISSING");}
    return {name, url: new URL(name, base).href, sha256: info.sha256, sizeBytes: info.sizeBytes};
  });

  const downloads: {source: Eka2l1FileSource; purpose: "GAME" | "FIRMWARE" | "CORE_ASSET"; max: number}[] = [
    {source: config.game, purpose: "GAME", max: contentLimits.symbianPackage},
    {source: rom, purpose: "FIRMWARE", max: contentLimits.symbianFirmware},
    ...(rpkg ? [{source: rpkg, purpose: "FIRMWARE" as const, max: contentLimits.symbianFirmware}] : []),
    ...assets.map(a => ({source: a, purpose: "CORE_ASSET" as const, max: 64 * 1024 * 1024})),
  ];
  const loaded = downloads.map(() => 0);
  const totalBytes = downloads.reduce((sum, item) => sum + item.source.sizeBytes, 0);
  reportProgress({phase: "PROJECT_CONTENT", loadedBytes: 0, totalBytes});

  const bytes = await Promise.all(downloads.map((item, idx) =>
    fetchSource(item.source, item.purpose, item.max, n => {
      loaded[idx] = n;
      reportProgress({phase: "PROJECT_CONTENT", loadedBytes: loaded.reduce((a, b) => a + b, 0), totalBytes});
    }, signal, session)));
  signal?.throwIfAborted();

  let cursor = 0;
  const gameBytes = bytes[cursor++];
  const romBytes = bytes[cursor++];
  const rpkgBytes = rpkg ? bytes[cursor++] : null;
  const assetBytes = new Map<string, Uint8Array>();
  for (const asset of assets) {
    assetBytes.set(asset.name, bytes[cursor++]);
  }
  const mjsBytes = assetBytes.get("eka2l1.mjs")!;
  const wasmBytes = assetBytes.get("eka2l1.wasm")!;
  const dataBytes = assetBytes.get("eka2l1.data")!;

  const imported = await loader(frameWindow, mjsBytes, signal);
  if (!imported || typeof imported !== "object" || !("default" in imported) || typeof imported.default !== "function") {
    throw new Error("EKA2L1_CORE_ABI_MISMATCH");
  }
  const factory = imported.default as Eka2l1ModuleFactory;
  const mjsBlobUrl = URL.createObjectURL(new Blob([mjsBytes as Uint8Array<ArrayBuffer>], {type: "text/javascript"}));
  const listeners = new Set<(event: Eka2l1CoreEvent) => void>();
  const pending = new Map<number, {
    resolve: (payload: Record<string, unknown>) => void;
    reject: (err: Error) => void;
    timer: number;
    label: string;
  }>();

  let value: unknown;
  try {
    value = await factory({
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
  } catch (err) {
    URL.revokeObjectURL(mjsBlobUrl);
    throw err;
  }

  if (!validEka2l1Core(value)) {
    URL.revokeObjectURL(mjsBlobUrl);
    throw new Error("EKA2L1_CORE_ABI_MISMATCH");
  }
  const core = value;

  const sendCommand = (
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

  const dispose = () => {
    for (const [id, entry] of pending) {
      frameWindow.clearTimeout(entry.timer);
      entry.reject(new Error("EKA2L1_DISPOSED"));
      pending.delete(id);
    }
    listeners.clear();
    URL.revokeObjectURL(mjsBlobUrl);
  };

  return {
    core,
    gameBytes,
    gameExtension,
    romBytes,
    rpkgBytes,
    sendCommand,
    onEvent: listener => {
      listeners.add(listener);
      return () => {listeners.delete(listener);};
    },
    dispose,
  };
}
