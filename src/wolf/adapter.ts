import {ContentIOError} from "../content-io/errors.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {loadCoreAsset} from "../provider/core-assets.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {touchGamepadProfiles} from "../provider/touch-gamepad-layout.js";
import {loadOptionalTextHook, type TranslationBlobSource} from "../provider/translation-hook.js";
import {decodeWolfSave, encodeWolfSave, wolfSaveFormat} from "./checkpoint.js";
import distribution from "./distribution.json" with {type: "json"};
import {wolfTextEncodings, type WolfTextEncoding} from "./encodings.js";

export {wolfTextEncodings, type WolfTextEncoding};

export type WolfParameters = {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  textEncoding: WolfTextEncoding;
  overlayRoot?: string | null;
  overlayFontPath?: string | null;
  translation?: TranslationBlobSource | null;
};

const wolfFontAsset = "font.ttf";
const wolfFontPath = `assets/wolf_web/${wolfFontAsset}`;
const wolfFontMaxBytes = 32 * 1024 * 1024;
const wolfSoundfontAsset = "soundfont.sf2";
const wolfSoundfontPath = `assets/wolf_web/${wolfSoundfontAsset}`;
const wolfSoundfontMaxBytes = 32 * 1024 * 1024;
const wolfOgvDecoderAsset = "wolf-ogv.wasm";
const wolfOgvDecoderPath = `assets/wolf_web/${wolfOgvDecoderAsset}`;
const wolfOgvDecoderMaxBytes = 4 * 1024 * 1024;
const wolfLazyAssets = new Set([wolfFontAsset, wolfSoundfontAsset, wolfOgvDecoderAsset]);

export const wolfBrowserAssets: readonly string[] = distribution.browser;
export const wolfStartupAssets: readonly string[] = wolfBrowserAssets.filter(name => !wolfLazyAssets.has(name));

function createLazyCoreAssetLoader(
  runtimeBaseURL: string,
  assetName: string,
  assetPath: string,
  maxBytes: number,
  content: AdapterContentOptions,
): {load: () => Promise<Uint8Array>; abort: () => void} {
  const abortController = new AbortController();
  let pending: Promise<Uint8Array> | null = null;
  const load = async (): Promise<Uint8Array> => {
    if (abortController.signal.aborted) {throw new ContentIOError("ABORTED");}
    if (!pending) {
      const url = new URL(assetName, new URL(runtimeBaseURL, location.href)).href;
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

export async function mountWolf(
  parameters: WolfParameters,
  target: HTMLElement,
  frameWindow: Window,
  restore: Uint8Array | null,
  content: AdapterContentOptions,
  reportExit: RuntimeExitReporter,
) {
  const overlayRoot = parameters.overlayRoot ?? null;
  const overlayFontPath = parameters.overlayFontPath ?? null;
  const overlayRoots = overlayRoot ? [overlayRoot] : [];
  const fontLoader = createLazyCoreAssetLoader(
    parameters.runtimeBaseURL, wolfFontAsset, wolfFontPath, wolfFontMaxBytes, content,
  );
  const soundfontLoader = createLazyCoreAssetLoader(
    parameters.runtimeBaseURL, wolfSoundfontAsset, wolfSoundfontPath, wolfSoundfontMaxBytes, content,
  );
  const ogvDecoderLoader = createLazyCoreAssetLoader(
    parameters.runtimeBaseURL, wolfOgvDecoderAsset, wolfOgvDecoderPath, wolfOgvDecoderMaxBytes, content,
  );
  const abortLazyLoaders = () => {
    fontLoader.abort();
    soundfontLoader.abort();
    ogvDecoderLoader.abort();
  };
  try {
    const textHook = await loadOptionalTextHook(content, parameters.translation, overlayRoot);
    const mounted = await mountFileSaveCore({
      parameters,
      target,
      frameWindow,
      restore,
      content,
      reportExit,
      identity: overlayRoot ? `${parameters.contentDigest}:${overlayRoot}` : parameters.contentDigest,
      project: new IndexedProjectContent(content, "WOLF_PROJECT_INDEX_INVALID", {overlayRoots}),
      abi: "wolf-host-v1",
      prefix: "WOLF",
      displayName: "WOLF RPG Editor",
      assetDirectory: "assets/wolf_web/",
      entry: "wolf.mjs",
      registration: "retromWolf",
      assets: [...wolfStartupAssets],
      assetArguments: {
        wasmURL: "wolf_bg.wasm",
        workerURL: "wolf-worker.mjs",
        audioWorkletURL: "audio-worklet.mjs",
      },
      coreOptions: {
        textEncoding: parameters.textEncoding,
        executionMode: "compat",
        renderer: "auto",
        virtualKeys: false,
        overlayRoots,
        overlayFontPath,
        ...(textHook ? {textHook: textHook.binary} : {}),
        loadFont: fontLoader.load,
        loadSoundfont: soundfontLoader.load,
        loadOgvDecoder: ogvDecoderLoader.load,
      },
      gamepadProtocol: null,
      touchGamepad: touchGamepadProfiles.action,
      initialSize: {width: 640, height: 480},
      codec: {format: wolfSaveFormat, encode: encodeWolfSave, decode: decodeWolfSave},
    });
    return {
      ...mounted,
      exit: async () => {
        abortLazyLoaders();
        await mounted.exit();
      },
    };
  } catch (error) {
    abortLazyLoaders();
    throw error;
  }
}
