import type {AdapterContentOptions} from "../provider/content-inputs.js";
import {loadCoreAsset} from "../provider/core-assets.js";
import type {SaveFs} from "./bridge.js";

export type ScummvmModule = {FS: SaveFs & {mkdirTree(path: string): void; writeFile(path: string, bytes: Uint8Array | string): void};
  callMain(args: string[]): unknown};
export type ScummvmModuleLoader = (url: string, frameWindow: Window, signal?: AbortSignal, content?: AdapterContentOptions) => Promise<unknown>;
export type ScummvmFactory = {adapterAbi: string; createScummVM(options: Record<string, unknown>): Promise<ScummvmModule>};

const scummvmModuleAssetPath = "assets/scummvm/scummvm-retrom.mjs";
const scummvmModuleMaxBytes = 8 * 1024 * 1024;

export function validFactory(value: unknown): value is ScummvmFactory {
  return Boolean(value && typeof value === "object" && (value as ScummvmFactory).adapterAbi === "scummvm-host-v1" &&
    typeof (value as ScummvmFactory).createScummVM === "function");
}

function loadScummvmScriptModule(url: string, frameWindow: Window, signal?: AbortSignal) {
  if (frameWindow === window) {return import(/* webpackIgnore: true */ /* @vite-ignore */ url);}
  const registered = () => (frameWindow as unknown as {__RETROM_SCUMMVM_MODULE_V1__?: unknown}).__RETROM_SCUMMVM_MODULE_V1__;
  if (registered()) {return Promise.resolve(registered());}
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const script = frameWindow.document.createElement("script");
    script.type = "module"; script.src = url;
    let settled = false;
    const aborted = () => finish(new DOMException("Aborted", "AbortError"));
    const finish = (error?: Error) => {
      if (settled) {return;}
      settled = true;
      signal?.removeEventListener("abort", aborted); script.remove();
      if (error) {reject(error);} else if (!registered()) {reject(new Error("SCUMMVM_CORE_ABI_MISMATCH"));}
      else {resolve(registered());}
    };
    signal?.addEventListener("abort", aborted, {once: true});
    script.addEventListener("load", () => finish(), {once: true});
    script.addEventListener("error", () => finish(new Error("SCUMMVM_CORE_LOAD_FAILED")), {once: true});
    frameWindow.document.head.append(script);
  });
}

export const loadScummvmModule: ScummvmModuleLoader = async (url, frameWindow, signal, content) => {
  if (content?.assetIndex[scummvmModuleAssetPath]) {
    const bytes = await loadCoreAsset(content, url, scummvmModuleAssetPath, scummvmModuleMaxBytes, signal, () => {
      content.startupActivity?.touch();
    });
    signal?.throwIfAborted();
    const blobUrl = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], {type: "text/javascript"}));
    try {return await loadScummvmScriptModule(blobUrl, frameWindow, signal);}
    finally {URL.revokeObjectURL(blobUrl);}
  }
  return loadScummvmScriptModule(url, frameWindow, signal);
};
