import type {AsyncifyRuntime} from "../provider/asyncify-content-read.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";
import {loadCoreAsset} from "../provider/core-assets.js";

export type OpenBORVirtualNode = {
  usedBytes: number;
  stream_ops: {
    read?: (stream: unknown, buffer: Uint8Array, offset: number, length: number, position: number) => number;
    [key: string]: unknown;
  };
};

export type SaveFS = {
  mkdirTree(path: string): void;
  writeFile(path: string, bytes: Uint8Array): void;
  readFile(path: string): Uint8Array;
  readdir(path: string): string[];
  stat(path: string): {size: number; mode: number};
  isFile(mode: number): boolean;
  lookupPath?(path: string): {node: OpenBORVirtualNode};
};

export type OpenBOR = {
  FS: SaveFS; HEAPU8?: Uint8Array; retromAbi: string; retromFrames: number; retromKeys: number[]; retromStopped: boolean;
  retromStop(): void; retromDispose(): Promise<void>;
  retromSetPaused(paused: boolean): Promise<void>;
  retromContentIOAsyncify?: () => AsyncifyRuntime;
  retromWhenAsyncifyDone?: () => Promise<unknown>;
  callMain(args: string[]): unknown;
};

export type Factory = (options: Record<string, unknown>) => Promise<OpenBOR>;
const openborModuleAssetPath = "assets/openbor/openbor.mjs";
const openborModuleMaxBytes = 8 * 1024 * 1024;

function appendOpenBORModule(scriptUrl: string, realm: Window, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const script = realm.document.createElement("script");
    script.type = "module"; script.src = scriptUrl;
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) {return;}
      settled = true;
      signal?.removeEventListener("abort", aborted); script.remove();
      if (error) {reject(error);} else {resolve();}
    };
    const aborted = () => finish(new DOMException("Aborted", "AbortError"));
    script.onload = () => finish(); script.onerror = () => finish(new Error("OPENBOR_CORE_LOAD_FAILED"));
    signal?.addEventListener("abort", aborted, {once: true});
    if (signal?.aborted) {aborted();} else {realm.document.head.append(script);}
  });
}

export async function loadModule(url: string, realm: Window, signal?: AbortSignal, content?: AdapterContentOptions): Promise<Factory> {
  const registered = () => (realm as Window & {__RETROM_OPENBOR_MODULE_V1__?: Factory}).__RETROM_OPENBOR_MODULE_V1__;
  if (content?.assetIndex[openborModuleAssetPath]) {
    const bytes = await loadCoreAsset(content, url, openborModuleAssetPath, openborModuleMaxBytes, signal, () => {
      content.startupActivity?.touch();
    });
    signal?.throwIfAborted();
    const blobUrl = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], {type: "text/javascript"}));
    try {await appendOpenBORModule(blobUrl, realm, signal);}
    finally {URL.revokeObjectURL(blobUrl);}
  } else {
    await appendOpenBORModule(url, realm, signal);
  }
  const factory = registered();
  if (typeof factory !== "function") {throw new Error("OPENBOR_CORE_ABI_MISMATCH");}
  return factory;
}
