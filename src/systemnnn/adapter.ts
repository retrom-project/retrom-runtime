import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {sharedVnCjkFontAsset} from "../provider/lazy-core-asset.js";
import {loadOptionalTextHook, type TranslationBlobSource} from "../provider/translation-hook.js";
import {decodeSystemNnnSave, encodeSystemNnnSave, systemnnnSaveFormat} from "./checkpoint.js";

export const systemnnnTextEncodings = ["auto", "big5", "cp932", "gbk", "utf8"] as const;
export type SystemNnnTextEncoding = (typeof systemnnnTextEncodings)[number];

export type SystemNnnParameters = {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  textEncoding: SystemNnnTextEncoding;
  translation?: TranslationBlobSource | null;
};

export async function mountSystemNnn(
  parameters: SystemNnnParameters,
  target: HTMLElement,
  frameWindow: Window,
  restore: Uint8Array | null,
  content: AdapterContentOptions,
  reportExit: RuntimeExitReporter,
) {
  const textHook = (await loadOptionalTextHook(content, parameters.translation))?.binary;
  return mountFileSaveCore({
    parameters,
    target,
    frameWindow,
    restore,
    content,
    reportExit,
    identity: parameters.contentDigest,
    project: new IndexedProjectContent(content, "SYSTEMNNN_PROJECT_INDEX_INVALID"),
    abi: "systemnnn-host-v1",
    prefix: "SYSTEMNNN",
    displayName: "SystemNNN",
    assetDirectory: "assets/systemnnn/",
    entry: "systemnnn.mjs",
    registration: "retromSystemNnn",
    assets: ["systemnnn.mjs", "systemnnn-worker.mjs", "systemnnn.wasm", "audio-worklet.mjs", "font.ttf"],
    sharedAssets: sharedVnCjkFontAsset,
    assetArguments: {
      wasmURL: "systemnnn.wasm",
      workerURL: "systemnnn-worker.mjs",
      fontURL: "font.ttf",
      audioWorkletURL: "audio-worklet.mjs",
    },
    coreOptions: {
      textEncoding: parameters.textEncoding,
      ...(textHook ? {textHook} : {}),
    },
    codec: {format: systemnnnSaveFormat, encode: encodeSystemNnnSave, decode: decodeSystemNnnSave},
  });
}
