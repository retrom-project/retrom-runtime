import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {loadOptionalTextHook, type TranslationBlobSource} from "../provider/translation-hook.js";
import {decodeQlieSave, encodeQlieSave, qlieSaveFormat} from "./checkpoint.js";
import {qlieTextEncodings, type QlieTextEncoding} from "./encodings.js";

export {qlieTextEncodings, type QlieTextEncoding};

export const qlieBrowserAssets = [
  "qlie.mjs",
  "qlie-worker.mjs",
  "qlie_bg.wasm",
  "audio-worklet.mjs",
  "font.ttf",
] as const;

export type QlieCompatOptions = {
  gbkWrappers?: boolean;
  relaxedRuby?: boolean;
};

export type QlieParameters = QlieCompatOptions & {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  textEncoding: QlieTextEncoding;
  overlayRoot?: string | null;
  overlayFontPath?: string | null;
  translation?: TranslationBlobSource | null;
};

export function parseQlieCompatOptions(raw: Readonly<Record<string, unknown>>): QlieCompatOptions {
  const result: QlieCompatOptions = {};
  if (raw.gbkWrappers !== undefined) {
    if (typeof raw.gbkWrappers !== "boolean") {throw new Error("PROVIDER_LAUNCH_REQUEST_INVALID");}
    result.gbkWrappers = raw.gbkWrappers;
  }
  if (raw.relaxedRuby !== undefined) {
    if (typeof raw.relaxedRuby !== "boolean") {throw new Error("PROVIDER_LAUNCH_REQUEST_INVALID");}
    result.relaxedRuby = raw.relaxedRuby;
  }
  return result;
}

export async function mountQlie(
  parameters: QlieParameters,
  target: HTMLElement,
  frameWindow: Window,
  restore: Uint8Array | null,
  content: AdapterContentOptions,
  reportExit: RuntimeExitReporter,
) {
  const overlayRoot = parameters.overlayRoot ?? null;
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
    project: new IndexedProjectContent(content, "QLIE_PROJECT_INDEX_INVALID", {overlayRoots}),
    abi: "qlie-host-v1",
    prefix: "QLIE",
    displayName: "QLIE (CrySirror)",
    assetDirectory: "assets/crysirror/",
    entry: "qlie.mjs",
    registration: "retromQlie",
    assets: [...qlieBrowserAssets],
    assetArguments: {
      wasmURL: "qlie_bg.wasm",
      workerURL: "qlie-worker.mjs",
      audioWorkletURL: "audio-worklet.mjs",
      fontURL: "font.ttf",
    },
    coreOptions: {
      textEncoding: parameters.textEncoding,
      overlayRoots,
      overlayFontPath: parameters.overlayFontPath ?? null,
      ...(parameters.gbkWrappers !== undefined ? {gbkWrappers: parameters.gbkWrappers} : {}),
      ...(parameters.relaxedRuby !== undefined ? {relaxedRuby: parameters.relaxedRuby} : {}),
      ...(textHook ? {textHook} : {}),
    },
    gamepadProtocol: "pointer",
    codec: {format: qlieSaveFormat, encode: encodeQlieSave, decode: decodeQlieSave},
  });
}
