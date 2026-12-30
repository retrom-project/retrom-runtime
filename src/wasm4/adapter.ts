import {fetchCart} from "./content.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";
import {loadCoreAsset} from "../provider/core-assets.js";
import type { CheckpointAvailability } from "../contract.js";
import type { MountedRuntimeAdapter, RuntimeProgressReporter } from "../internal-adapter.js";
import type {Wasm4Parameters} from "./parameters.js";
import {touchGamepadProfiles} from "../provider/touch-gamepad-layout.js";

type Wasm4CoreInstance = {
  canvas: HTMLCanvasElement;
  checkpoint(): Uint8Array;
  frameCount(): number;
  pause(): Promise<void>;
  resume(): Promise<void>;
  screenshot(): Promise<Blob>;
  stop(): Promise<void>;
};

export type Wasm4CoreModule = {
  RETROM_WASM4_ADAPTER_ABI: string;
  RETROM_WASM4_CHECKPOINT_MAX_BYTES: number;
  createRetromWasm4(options: {
    cartBytes: Uint8Array;
    contentDigest: string;
    restorePayload: Uint8Array | null;
    target: HTMLElement;
  }): Promise<unknown>;
};

export type Wasm4ModuleLoader = (url: string, frameWindow: Window) => Promise<unknown>;

const adapterAbi = "wasm4-state-v1";
const checkpointFormat = "wasm4-state-v1";
const maximumCheckpointBytes = 132144;
const frameModuleRegistration = "__RETROM_WASM4_CORE_MODULE_V1__";
const wasm4AssetPath = "assets/wasm4/wasm4-retrom.mjs";
const wasm4MaxBytes = 8 * 1024 * 1024;

export async function mountWasm4(
  config: Wasm4Parameters,
  target: HTMLElement,
  frameWindow: Window,
  restorePayload: Uint8Array | null,
  reportProgress: RuntimeProgressReporter = () => undefined,
  loadModule: Wasm4ModuleLoader = defaultModuleLoader,
  content?: AdapterContentOptions & {signal?: AbortSignal},
): Promise<MountedRuntimeAdapter> {
  if (target.ownerDocument !== frameWindow.document || restorePayload &&
    (restorePayload.byteLength < 1 || restorePayload.byteLength > maximumCheckpointBytes)) {
    throw new Error("WASM4_RUNTIME_CONFIG_INVALID");
  }
  const cartBytes = await fetchCart(config, reportProgress, content);
  const runtimeBaseUrl = new URL(normalizedBase(config.runtimeBaseUrl), window.location.href);
  const moduleUrl = new URL("wasm4-retrom.mjs", runtimeBaseUrl).href;
  let module: unknown;
  try {
    module = loadModule === defaultModuleLoader
      ? await loadDefaultWasm4Module(moduleUrl, frameWindow, content)
      : await loadModule(moduleUrl, frameWindow);
  } catch (error) {
    console.error("[wasm4] core module load failed", error);
    throw stableError(error);
  }
  if (!validCoreModule(module)) {throw new Error("WASM4_CORE_ABI_MISMATCH");}

  let instance: Wasm4CoreInstance;
  try {
    const created = await module.createRetromWasm4({
      cartBytes: cartBytes.slice(),
      contentDigest: config.contentDigest,
      restorePayload: restorePayload?.slice() ?? null,
      target,
    });
    if (!validCoreInstance(created, frameWindow)) {
      throw new Error("WASM4_CORE_ABI_MISMATCH");
    }
    instance = created;
  } catch (error) {
    target.replaceChildren();
    throw stableError(error);
  }

  let exited = false;
  return {
    touchGamepad: touchGamepadProfiles.twoButton,
    checkpoint: async () => {
      if (exited) {throw new Error("WASM4_RUNTIME_INVALID_STATE");}
      const raw = instance.checkpoint();
      if (!isUint8Array(raw) || raw.byteLength < 1 || raw.byteLength > maximumCheckpointBytes) {
        throw new Error("WASM4_CHECKPOINT_CREATE_FAILED");
      }
      const bytes = new Uint8Array(raw.byteLength);
      bytes.set(raw);
      return {bytes, format: checkpointFormat};
    },
    exit: async () => {
      if (exited) {return;}
      exited = true;
      await instance.stop();
    },
    getCanvas: () => exited ? null : instance.canvas,
    getCheckpointAvailability: (): CheckpointAvailability => exited
      ? {available: false, blocker: "NOT_READY"}
      : {available: true, blocker: null},
    getFrameCount: () => {
      const value = instance.frameCount();
      return Number.isSafeInteger(value) && value >= 0 ? value : null;
    },
    pause: async () => {
      if (exited) {throw new Error("WASM4_RUNTIME_INVALID_STATE");}
      await instance.pause();
    },
    resume: async () => {
      if (exited) {throw new Error("WASM4_RUNTIME_INVALID_STATE");}
      await instance.resume();
    },
    screenshot: async () => {
      if (exited) {throw new Error("WASM4_RUNTIME_INVALID_STATE");}
      const blob = await instance.screenshot();
      if (!isBlob(blob) || !blob.size) {throw new Error("PLAYER_SCREENSHOT_UNAVAILABLE");}
      return new Blob([await blob.arrayBuffer()], {type: blob.type});
    },
    setVolume: null,
  };
}

function validCoreModule(value: unknown): value is Wasm4CoreModule {
  if (!value || typeof value !== "object") {return false;}
  const module = value as Partial<Wasm4CoreModule>;
  return module.RETROM_WASM4_ADAPTER_ABI === adapterAbi &&
    module.RETROM_WASM4_CHECKPOINT_MAX_BYTES === maximumCheckpointBytes &&
    typeof module.createRetromWasm4 === "function";
}

function validCoreInstance(value: unknown, frameWindow: Window): value is Wasm4CoreInstance {
  if (!value || typeof value !== "object") {return false;}
  const instance = value as Partial<Wasm4CoreInstance>;
  const CanvasConstructor = (frameWindow as unknown as typeof globalThis).HTMLCanvasElement;
  return instance.canvas instanceof CanvasConstructor && [
    instance.checkpoint, instance.frameCount, instance.pause, instance.resume,
    instance.screenshot, instance.stop,
  ].every((method) => typeof method === "function");
}

function normalizedBase(value: string) {return value.endsWith("/") ? value : `${value}/`;}

async function loadDefaultWasm4Module(url: string, frameWindow: Window, content?: AdapterContentOptions & {signal?: AbortSignal}) {
  if (content?.assetIndex[wasm4AssetPath]) {
    const bytes = await loadCoreAsset(content, url, wasm4AssetPath, wasm4MaxBytes, content.signal, () => {
      content.startupActivity?.touch();
    });
    content.signal?.throwIfAborted();
    const blobUrl = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], {type: "text/javascript"}));
    try {return await loadWasm4ScriptModule(blobUrl, frameWindow, content.signal);}
    finally {URL.revokeObjectURL(blobUrl);}
  }
  return loadWasm4ScriptModule(url, frameWindow, content?.signal);
}

function defaultModuleLoader(url: string, frameWindow: Window) {
  return loadWasm4ScriptModule(url, frameWindow);
}

function loadWasm4ScriptModule(url: string, frameWindow: Window, signal?: AbortSignal) {
  if (frameWindow === window) {
    return import(/* webpackIgnore: true */ /* @vite-ignore */ url) as Promise<unknown>;
  }
  const frameGlobal = frameWindow as unknown as Record<string, unknown>;
  const registered = frameGlobal[frameModuleRegistration];
  if (registered) {return Promise.resolve(registered);}
  return new Promise<unknown>((resolve, reject) => {
    signal?.throwIfAborted();
    const script = frameWindow.document.createElement("script");
    script.type = "module";
    script.src = url;
    let settled = false;
    const aborted = () => finish(new DOMException("Aborted", "AbortError"));
    const finish = (error: Error | null) => {
      if (settled) {return;}
      settled = true;
      signal?.removeEventListener("abort", aborted);
      script.remove();
      const module = frameGlobal[frameModuleRegistration];
      if (error) {reject(error); return;}
      if (!module) {reject(new Error("WASM4_CORE_ABI_MISMATCH")); return;}
      resolve(module);
    };
    signal?.addEventListener("abort", aborted, {once: true});
    script.addEventListener("load", () => finish(null), {once: true});
    script.addEventListener("error", () => finish(new Error("WASM4_CORE_LOAD_FAILED")), {once: true});
    (frameWindow.document.head ?? frameWindow.document.documentElement).append(script);
  });
}

function isUint8Array(value: unknown): value is Uint8Array {
  return ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === "[object Uint8Array]";
}

function isBlob(value: unknown): value is Blob {
  if (!value || typeof value !== "object") {return false;}
  const blob = value as Partial<Blob>;
  return Number.isSafeInteger(blob.size) && (blob.size ?? -1) >= 0 && typeof blob.type === "string" &&
    typeof blob.arrayBuffer === "function";
}

function stableError(error: unknown) {
  const message = error && typeof error === "object" && "message" in error
    ? (error as {message?: unknown}).message
    : null;
  return typeof message === "string" && /^WASM4_[A-Z0-9_]+$/u.test(message)
    ? new Error(message)
    : new Error("WASM4_RUNTIME_FAILED");
}
