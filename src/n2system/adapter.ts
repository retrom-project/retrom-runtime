import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {loadOptionalTextHook, type TranslationBlobSource} from "../provider/translation-hook.js";
import {decodeN2SystemSave, encodeN2SystemSave, n2systemSaveFormat} from "./checkpoint.js";
import {n2systemTextEncodings, type N2SystemTextEncoding} from "./encodings.js";

export {n2systemTextEncodings, type N2SystemTextEncoding};

export const n2systemBrowserAssets = [
  "n2system.mjs",
  "n2system-worker.mjs",
  "n2system_bg.wasm",
  "audio-worklet.mjs",
  "font.ttf",
] as const;

export type N2SystemParameters = {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  textEncoding: N2SystemTextEncoding;
  overlayRoot?: string | null;
  overlayFontPath?: string | null;
  translation?: TranslationBlobSource | null;
};

export async function mountN2System(
  parameters: N2SystemParameters,
  target: HTMLElement,
  frameWindow: Window,
  restore: Uint8Array | null,
  content: AdapterContentOptions,
  reportExit: RuntimeExitReporter,
) {
  const overlayRoot = parameters.overlayRoot ?? null;
  const overlayRoots = overlayRoot ? [overlayRoot] : [];
  const textHook = (await loadOptionalTextHook(content, parameters.translation, overlayRoot))?.binary;
  const coreOptions = {
    textEncoding: parameters.textEncoding,
    overlayRoots,
    overlayFontPath: parameters.overlayFontPath ?? null,
    ...(textHook ? {textHook} : {}),
  };
  return mountFileSaveCore({
    parameters,
    target,
    frameWindow,
    restore,
    content,
    reportExit,
    identity: overlayRoot ? `${parameters.contentDigest}:${overlayRoot}` : parameters.contentDigest,
    project: new IndexedProjectContent(content, "N2SYSTEM_PROJECT_INDEX_INVALID", {overlayRoots}),
    abi: "n2system-host-v1",
    prefix: "N2SYSTEM",
    displayName: "N2System (CrySirror)",
    assetDirectory: "assets/crysirror/",
    entry: "n2system.mjs",
    registration: "retromN2System",
    assets: [...n2systemBrowserAssets],
    assetArguments: {
      wasmURL: "n2system_bg.wasm",
      workerURL: "n2system-worker.mjs",
      audioWorkletURL: "audio-worklet.mjs",
      fontURL: "font.ttf",
    },
    coreOptions,
    gamepadProtocol: "pointer",
    codec: {format: n2systemSaveFormat, encode: encodeN2SystemSave, decode: decodeN2SystemSave},
  });
}
