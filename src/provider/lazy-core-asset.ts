import {ContentIOError} from "../content-io/errors.js";
import type {AdapterContentOptions} from "./content-inputs.js";
import {loadCoreAsset} from "./core-assets.js";

export const generalMidiSoundfontAssetPath = "assets/xsystem35/soundfont.sf2";
export const generalMidiSoundfontMaxBytes = 32 * 1024 * 1024;
export const sharedVnCjkFontAssetPath = "assets/ons/cjk-font.otf";
export const sharedVnCjkFontMaxBytes = 32 * 1024 * 1024;
export const sharedVnCjkFontAsset = {"font.ttf": sharedVnCjkFontAssetPath} as const;

export type LazyCoreAssetLoader = {
  load: () => Promise<Uint8Array>;
  abort: () => void;
};

export function resolveCoreAssetUrl(runtimeBaseURL: string, assetName: string): string {
  return new URL(assetName, new URL(runtimeBaseURL, globalThis.location?.href)).href;
}

export function resolveSharedCoreAssetUrl(
  content: Pick<AdapterContentOptions, "runtimeBaseURL">,
  fallbackBaseUrl: string,
  assetPath: string,
  relativeFallback: string,
): string {
  const baseHref = globalThis.location?.href;
  return content.runtimeBaseURL
    ? new URL(assetPath, new URL(content.runtimeBaseURL, baseHref)).href
    : new URL(relativeFallback, new URL(fallbackBaseUrl, baseHref)).href;
}

/**
 * Lazily materialize and verify a declared Provider asset on demand via Content I/O.
 * Deduplicates concurrent/repeat requests, clears failed promises so callers can retry,
 * returns an isolated Uint8Array copy per call, and rejects with CONTENT_IO_ABORTED after `abort()`.
 */
export function createLazyCoreAssetLoader(
  resolveUrl: string | (() => string),
  assetPath: string,
  maxBytes: number,
  content: AdapterContentOptions,
): LazyCoreAssetLoader {
  const abortController = new AbortController();
  let pending: Promise<Uint8Array> | null = null;
  const load = async (): Promise<Uint8Array> => {
    if (abortController.signal.aborted) {throw new ContentIOError("ABORTED");}
    if (!pending) {
      const url = typeof resolveUrl === "function" ? resolveUrl() : resolveUrl;
      const activeSignal = content.signal
        ? AbortSignal.any([abortController.signal, content.signal])
        : abortController.signal;
      const request = loadCoreAsset(content, url, assetPath, maxBytes, activeSignal);
      pending = request;
      void request.catch(() => {if (pending === request) {pending = null;}});
    }
    const bytes = await pending;
    if (abortController.signal.aborted) {throw new ContentIOError("ABORTED");}
    return bytes.slice();
  };
  return {load, abort: () => abortController.abort()};
}
