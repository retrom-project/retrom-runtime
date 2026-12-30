import type {AdapterContentOptions} from "../provider/content-inputs.js";
import {loadCoreAsset} from "../provider/core-assets.js";
import type {SaveFs} from "./bridge.js";

export type ScummvmModule = {FS: SaveFs & {mkdirTree(path: string): void; writeFile(path: string, bytes: Uint8Array | string): void};
  callMain(args: string[]): unknown};
export type ScummvmModuleLoader = (url: string, frameWindow: Window, signal?: AbortSignal, content?: AdapterContentOptions) => Promise<unknown>;
export type ScummvmFactory = {adapterAbi: string; createScummVM(options: Record<string, unknown>): Promise<ScummvmModule>};

const scummvmModuleAssetPath = "assets/scummvm/scummvm-retrom.mjs";
const scummvmRuntimeAssetPath = "assets/scummvm/scummvm.mjs";
const scummvmModuleMaxBytes = 8 * 1024 * 1024;
const scummvmRuntimeMaxBytes = 16 * 1024 * 1024;

function rewriteRelativeModuleImports(
  source: string,
  baseUrl: string,
  overrides: Readonly<Record<string, string>>,
): string {
  return source.replace(
    /(\bfrom\s*)(["'])(\.\.?\/[^"']+)\2/gu,
    (_match, prefix: string, quote: string, specifier: string) =>
      `${prefix}${quote}${overrides[specifier] ?? new URL(specifier, baseUrl).href}${quote}`,
  );
}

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
    const resolvedEntryUrl = new URL(url, globalThis.location?.href).href;
    const runtimeUrl = new URL("./scummvm.mjs", resolvedEntryUrl).href;
    const hasRuntimeAsset = Boolean(content.assetIndex[scummvmRuntimeAssetPath]);
    const [entryBytes, runtimeBytes] = await Promise.all([
      loadCoreAsset(content, resolvedEntryUrl, scummvmModuleAssetPath, scummvmModuleMaxBytes, signal),
      hasRuntimeAsset
        ? loadCoreAsset(content, runtimeUrl, scummvmRuntimeAssetPath, scummvmRuntimeMaxBytes, signal)
        : Promise.resolve(null),
    ]);
    signal?.throwIfAborted();
    let runtimeBlobUrl: string | null = null;
    let entryBlobUrl: string | null = null;
    try {
      runtimeBlobUrl = runtimeBytes
        ? URL.createObjectURL(new Blob([runtimeBytes as Uint8Array<ArrayBuffer>], {type: "text/javascript"}))
        : null;
      const rewrittenEntry = rewriteRelativeModuleImports(
        new TextDecoder("utf-8", {fatal: true}).decode(entryBytes),
        resolvedEntryUrl,
        runtimeBlobUrl ? {"./scummvm.mjs": runtimeBlobUrl} : {},
      );
      entryBlobUrl = URL.createObjectURL(new Blob([rewrittenEntry], {type: "text/javascript"}));
      return await loadScummvmScriptModule(entryBlobUrl, frameWindow, signal);
    } finally {
      if (entryBlobUrl) {URL.revokeObjectURL(entryBlobUrl);}
      if (runtimeBlobUrl) {URL.revokeObjectURL(runtimeBlobUrl);}
    }
  }
  return loadScummvmScriptModule(url, frameWindow, signal);
};
