import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {sharedVnCjkFontAsset} from "../provider/lazy-core-asset.js";
import {loadOptionalTextHook, type TranslationBlobSource} from "../provider/translation-hook.js";
import {decodeOpenShiinaSave, encodeOpenShiinaSave, openshiinaSaveFormat} from "./checkpoint.js";
import {openshiinaTextEncodings, type OpenShiinaTextEncoding} from "./encodings.js";

export {openshiinaTextEncodings, type OpenShiinaTextEncoding};

export type OpenShiinaParameters = {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  textEncoding: OpenShiinaTextEncoding;
  overlayRoot?: string | null;
  overlayFontPath?: string | null;
  translation?: TranslationBlobSource | null;
};

export const openshiinaBrowserAssets = [
  "openshiina.mjs",
  "openshiina-worker.mjs",
  "openshiina.wasm",
  "audio-worklet.mjs",
  "font.ttf",
] as const;

export async function mountOpenShiina(
  parameters: OpenShiinaParameters,
  target: HTMLElement,
  frameWindow: Window,
  restore: Uint8Array | null,
  content: AdapterContentOptions,
  reportExit: RuntimeExitReporter,
) {
  const overlayRoot = parameters.overlayRoot ?? null;
  const overlayFontPath = parameters.overlayFontPath ?? null;
  const overlayRoots = overlayRoot ? [overlayRoot] : [];
  const textHook = (await loadOptionalTextHook(content, parameters.translation, overlayRoot))?.binary;
  return mountFileSaveCore({
    parameters,
    target,
    frameWindow,
    restore,
    content,
    reportExit,
    identity: overlayRoot ? `${parameters.contentDigest}:${overlayRoot}` : parameters.contentDigest,
    project: new IndexedProjectContent(content, "OPENSHIINA_PROJECT_INDEX_INVALID", {overlayRoots}),
    abi: "openshiina-host-v1",
    prefix: "OPENSHIINA",
    displayName: "ShiinaRio (OpenShiina)",
    assetDirectory: "assets/openshiina/",
    entry: "openshiina.mjs",
    registration: "retromOpenShiina",
    assets: [...openshiinaBrowserAssets],
    sharedAssets: sharedVnCjkFontAsset,
    assetArguments: {
      wasmURL: "openshiina.wasm",
      workerURL: "openshiina-worker.mjs",
      audioWorkletURL: "audio-worklet.mjs",
      fontURL: "font.ttf",
    },
    coreOptions: {
      textEncoding: parameters.textEncoding,
      overlayRoots,
      overlayFontPath,
      ...(textHook ? {textHook} : {}),
    },
    gamepadProtocol: "pointer",
    codec: {format: openshiinaSaveFormat, encode: encodeOpenShiinaSave, decode: decodeOpenShiinaSave},
  });
}
