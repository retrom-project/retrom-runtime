import type {AdapterContentOptions} from "../provider/content-inputs.js";
import {loadCoreAsset} from "../provider/core-assets.js";

export type WebMSXCore = {
  canvas: HTMLCanvasElement;
  checkpoint(): Uint8Array;
  pause(): void;
  resume(): void;
  stop(): void;
};
export type WebMSXModule = {
  abi: "webmsx-host-v1";
  create(options: {target: HTMLElement; bytes: Uint8Array; digest: string; restore: Uint8Array | null}): Promise<WebMSXCore>;
};
export type WebMSXLoader = (url: string, realm: Window, signal?: AbortSignal, content?: AdapterContentOptions) => Promise<WebMSXModule>;

const webmsxAssetPath = "assets/webmsx/webmsx.js";
const webmsxMaxBytes = 16 * 1024 * 1024;

function loadWebMSXScript(scriptUrl: string, realm: Window, signal?: AbortSignal): Promise<WebMSXModule> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const script = realm.document.createElement("script");
    script.src = scriptUrl;
    let settled = false;
    const abort = () => finish(new Error("WEBMSX_LOAD_ABORTED"));
    function finish(error: Error | null) {
      if (settled) {return;}
      settled = true;
      signal?.removeEventListener("abort", abort);
      script.remove();
      const module = (realm as Window & {__RETROM_WEBMSX_CORE_V1__?: WebMSXModule}).__RETROM_WEBMSX_CORE_V1__;
      if (error) {reject(error);}
      else if (!module || module.abi !== "webmsx-host-v1" || typeof module.create !== "function") {
        reject(new Error("WEBMSX_CORE_ABI_MISMATCH"));
      } else {resolve(module);}
    }
    signal?.addEventListener("abort", abort, {once: true});
    script.onload = () => finish(null);
    script.onerror = () => finish(new Error("WEBMSX_CORE_LOAD_FAILED"));
    realm.document.head.append(script);
  });
}

export const loadWebMSX: WebMSXLoader = async (url, realm, signal, content) => {
  signal?.throwIfAborted();
  if (content?.assetIndex[webmsxAssetPath]) {
    const bytes = await loadCoreAsset(content, url, webmsxAssetPath, webmsxMaxBytes, signal, () => {
      content.startupActivity?.touch();
    });
    signal?.throwIfAborted();
    const blobUrl = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], {type: "text/javascript"}));
    try {return await loadWebMSXScript(blobUrl, realm, signal);}
    finally {URL.revokeObjectURL(blobUrl);}
  }
  return loadWebMSXScript(url, realm, signal);
};
