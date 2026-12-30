import {abortable, checkSignal, combineSignals} from "../content-io/abort.js";
import {ContentIOError} from "../content-io/errors.js";
import type {AdapterContentOptions} from "./content-inputs.js";
import {loadCoreAsset} from "./core-assets.js";
import {resolveSharedCoreAssetUrl} from "./lazy-core-asset.js";
import type {RuntimeProgressReporter} from "../internal-adapter.js";

export type LoadedCoreModule = {module: unknown; assets: Readonly<Record<string, string>>; close(): void};
type CoreModuleRequest = {
  content: AdapterContentOptions;
  runtimeBaseURL: string;
  assetDirectory: string;
  files: readonly string[];
  entry: string;
  registration: string;
  maximum: number;
  window: Window;
  signal?: AbortSignal;
  report?: RuntimeProgressReporter;
  sharedAssets?: Readonly<Record<string, string>>;
};

/** Core entry points must be self-contained modules. Every URL handed to native code owns verified bytes. */
export async function loadCoreModule(request: CoreModuleRequest): Promise<LoadedCoreModule> {
  const {content, maximum, signal} = request;
  const assets: Record<string, string> = Object.create(null);
  let closed = false;
  const close = () => {
    closed = true;
    for (const name of Object.keys(assets)) {URL.revokeObjectURL(assets[name]); delete assets[name];}
  };
  const resolvedFiles = resolveModuleFiles(request);
  const totalBytes = resolvedFiles.reduce((total, entry) => total + entry.sizeBytes, 0);
  const fileLoaded = new Array<number>(resolvedFiles.length).fill(0);
  let maxReported = -1;
  const emitProgress = () => {
    const loadedBytes = fileLoaded.reduce((sum, value) => sum + value, 0);
    if (loadedBytes > maxReported) {
      maxReported = loadedBytes;
      request.report?.({phase: "RUNTIME_ASSET", loadedBytes, totalBytes});
    }
  };
  const loadAbort = signal ? new AbortController() : null;
  const loadScope = signal && loadAbort ? combineSignals([signal, loadAbort.signal]) : null;
  const activeSignal = loadScope?.signal;
  try {
    checkSignal(signal);
    emitProgress();
    await Promise.all(resolvedFiles.map(async (entry, index) => {
      const bytes = await loadCoreAsset(content, entry.url, entry.assetPath, maximum, activeSignal,
        progress => {fileLoaded[index] = Math.min(entry.sizeBytes, progress.readyBytes); emitProgress();});
      checkSignal(activeSignal);
      fileLoaded[index] = entry.sizeBytes;
      emitProgress();
      const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], {type: entry.type}));
      if (closed) {URL.revokeObjectURL(url); return;}
      assets[entry.name] = url;
    }));
    const url = assets[request.entry];
    if (!url) {throw new ContentIOError("SOURCE_INVALID");}
    const module = await importCoreModule(request.window, url, request.registration, signal);
    checkSignal(signal);
    return {module, assets, close};
  } catch (error) {
    loadAbort?.abort();
    close();
    throw error;
  } finally {
    loadScope?.dispose();
  }
}

function resolveModuleFiles(request: CoreModuleRequest) {
  const {content, runtimeBaseURL, assetDirectory, files, maximum, sharedAssets} = request;
  const baseHref = globalThis.location?.href;
  return files.map(name => {
    const sharedPath = sharedAssets?.[name];
    const assetPath = sharedPath ?? (assetDirectory + name);
    const file = content.assetIndex[assetPath];
    if (!file || !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 1 || file.sizeBytes > maximum) {
      throw new ContentIOError("SOURCE_INVALID");
    }
    const url = sharedPath
      ? resolveSharedCoreAssetUrl(content, runtimeBaseURL, sharedPath, relativeAssetPath(assetDirectory, sharedPath))
      : new URL(name, new URL(runtimeBaseURL, baseHref)).href;
    const type = name.endsWith(".wasm") ? "application/wasm" : /\.m?js$/u.test(name) ? "text/javascript" : "application/octet-stream";
    return {name, assetPath, url, sizeBytes: file.sizeBytes, type};
  });
}

function relativeAssetPath(fromDirectory: string, toPath: string) {
  const fromParts = fromDirectory.split("/").filter(Boolean);
  const toParts = toPath.split("/").filter(Boolean);
  let common = 0;
  while (common < fromParts.length && common < toParts.length && fromParts[common] === toParts[common]) {common++;}
  return [...new Array<string>(fromParts.length - common).fill(".."), ...toParts.slice(common)].join("/");
}

function importCoreModule(win: Window, url: string, registration: string, signal?: AbortSignal): Promise<unknown> {
  checkSignal(signal);
  if (win === window) {return abortable(import(/* webpackIgnore: true */ /* @vite-ignore */ url), signal);}
  return new Promise((resolve, reject) => {
    const script = win.document.createElement("script");
    script.type = "module"; script.src = url;
    const cleanup = () => {win.clearTimeout(timer); signal?.removeEventListener("abort", abort); script.remove();};
    const abort = () => {cleanup(); reject(new ContentIOError("ABORTED"));};
    const fail = () => {cleanup(); reject(new Error("PROVIDER_CORE_MODULE_LOAD_FAILED"));};
    const timer = win.setTimeout(fail, 30000);
    script.addEventListener("error", fail, {once: true});
    script.addEventListener("load", () => {cleanup(); resolve((win as unknown as Record<string, unknown>)[registration]);}, {once: true});
    signal?.addEventListener("abort", abort, {once: true});
    win.document.head.append(script);
  });
}
