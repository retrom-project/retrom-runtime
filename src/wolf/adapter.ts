import {ContentIOError} from "../content-io/errors.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {loadCoreAsset} from "../provider/core-assets.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {touchGamepadProfiles} from "../provider/touch-gamepad-layout.js";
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
};

const wolfFontAsset = "font.ttf";
const wolfFontPath = `assets/wolf_web/${wolfFontAsset}`;
const wolfFontMaxBytes = 32 * 1024 * 1024;
const wolfSoundfontAsset = "soundfont.sf2";
const wolfSoundfontPath = `assets/wolf_web/${wolfSoundfontAsset}`;
const wolfSoundfontMaxBytes = 32 * 1024 * 1024;
const wolfLazyAssets = new Set([wolfFontAsset, wolfSoundfontAsset]);

export const wolfBrowserAssets: readonly string[] = distribution.browser;
export const wolfStartupAssets: readonly string[] = wolfBrowserAssets.filter(name => !wolfLazyAssets.has(name));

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
  const fontAbort = new AbortController();
  let fontPending: Promise<Uint8Array> | null = null;
  const loadFont = async (): Promise<Uint8Array> => {
    if (fontAbort.signal.aborted) {throw new ContentIOError("ABORTED");}
    if (!fontPending) {
      const url = new URL(wolfFontAsset, new URL(parameters.runtimeBaseURL, location.href)).href;
      const activeSignal = content.signal ? AbortSignal.any([fontAbort.signal, content.signal]) : fontAbort.signal;
      const request = loadCoreAsset(content, url, wolfFontPath, wolfFontMaxBytes, activeSignal);
      fontPending = request;
      void request.catch(() => {if (fontPending === request) {fontPending = null;}});
    }
    const bytes = await fontPending;
    if (fontAbort.signal.aborted) {throw new ContentIOError("ABORTED");}
    return bytes.slice();
  };
  const soundfontAbort = new AbortController();
  let soundfontPending: Promise<Uint8Array> | null = null;
  const loadSoundfont = async (): Promise<Uint8Array> => {
    if (soundfontAbort.signal.aborted) {throw new ContentIOError("ABORTED");}
    if (!soundfontPending) {
      const url = new URL(wolfSoundfontAsset, new URL(parameters.runtimeBaseURL, location.href)).href;
      const activeSignal = content.signal ? AbortSignal.any([soundfontAbort.signal, content.signal]) : soundfontAbort.signal;
      const request = loadCoreAsset(content, url, wolfSoundfontPath, wolfSoundfontMaxBytes, activeSignal);
      soundfontPending = request;
      void request.catch(() => {if (soundfontPending === request) {soundfontPending = null;}});
    }
    const bytes = await soundfontPending;
    if (soundfontAbort.signal.aborted) {throw new ContentIOError("ABORTED");}
    return bytes.slice();
  };
  try {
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
        overlayRoots,
        overlayFontPath,
        loadFont,
        loadSoundfont,
      },
      gamepadProtocol: null,
      touchGamepad: touchGamepadProfiles.action,
      initialSize: {width: 640, height: 480},
      codec: {format: wolfSaveFormat, encode: encodeWolfSave, decode: decodeWolfSave},
    });
    return {
      ...mounted,
      exit: async () => {
        fontAbort.abort();
        soundfontAbort.abort();
        await mounted.exit();
      },
    };
  } catch (error) {
    fontAbort.abort();
    soundfontAbort.abort();
    throw error;
  }
}
