import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {sharedVnCjkFontAsset} from "../provider/lazy-core-asset.js";
import {TextDiagnosticsCollector} from "../provider/text-diagnostics.js";
import {loadOptionalTextHook, type TranslationBlobSource} from "../provider/translation-hook.js";
import {decodeNexasSave, encodeNexasSave, nexasSaveFormat} from "./checkpoint.js";
import {nexasTextEncodings, type NexasTextEncoding} from "./encodings.js";

export {nexasTextEncodings, type NexasTextEncoding};

export const nexasBrowserAssets = [
  "opennexas.mjs",
  "opennexas-worker.mjs",
  "opennexas.wasm",
  "audio-worklet.mjs",
  "font.ttf",
] as const;

export type NexasParameters = {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  textEncoding: NexasTextEncoding;
  overlayRoot?: string | null;
  overlayFontPath?: string | null;
  translation?: TranslationBlobSource | null;
};

const nexasSaveCodec = {
  format: nexasSaveFormat,
  encode: encodeNexasSave,
  decode: decodeNexasSave,
};

async function prepareNexasLaunch(parameters: NexasParameters, content: AdapterContentOptions) {
  const overlayRoot = parameters.overlayRoot ?? null;
  const overlayFontPath = parameters.overlayFontPath ?? null;
  const overlayRoots = overlayRoot ? [overlayRoot] : [];
  const loadedHook = await loadOptionalTextHook(content, parameters.translation, overlayRoot);
  const identity = overlayRoot ? `${parameters.contentDigest}:${overlayRoot}` : parameters.contentDigest;
  const coreOptions: Record<string, unknown> = {
    textEncoding: parameters.textEncoding,
    overlayRoots,
    overlayFontPath,
  };
  if (loadedHook?.binary) {coreOptions.textHook = loadedHook.binary;}
  return {identity, overlayRoots, coreOptions};
}

export async function mountOpenNexas(
  parameters: NexasParameters,
  target: HTMLElement,
  frameWindow: Window,
  restore: Uint8Array | null,
  content: AdapterContentOptions,
  reportExit: RuntimeExitReporter,
) {
  const {identity, overlayRoots, coreOptions} = await prepareNexasLaunch(parameters, content);
  const project = new IndexedProjectContent(content, "NEXAS_PROJECT_INDEX_INVALID", {overlayRoots});
  return mountFileSaveCore({
    abi: "nexas-host-v1",
    assetArguments: {
      audioWorkletURL: "audio-worklet.mjs",
      fontURL: "font.ttf",
      wasmURL: "opennexas.wasm",
      workerURL: "opennexas-worker.mjs",
    },
    assetDirectory: "assets/opennexas/",
    assets: [...nexasBrowserAssets],
    codec: nexasSaveCodec,
    content,
    coreOptions,
    displayName: "NeXAS (OpenNeXAS)",
    entry: "opennexas.mjs",
    frameWindow,
    gamepadProtocol: "pointer",
    identity,
    parameters,
    prefix: "NEXAS",
    project,
    registration: "retromOpenNexas",
    reportExit,
    restore,
    sharedAssets: sharedVnCjkFontAsset,
    target,
    textDiagnostics: new TextDiagnosticsCollector({alwaysObservable: true}),
  });
}
