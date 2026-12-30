import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {
  createLazyCoreAssetLoader,
  resolveSharedCoreAssetUrl,
  sharedVnCjkFontAssetPath,
  sharedVnCjkFontMaxBytes,
} from "../provider/lazy-core-asset.js";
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
  const fontLoader = createLazyCoreAssetLoader(
    () => resolveSharedCoreAssetUrl(content, parameters.runtimeBaseURL, sharedVnCjkFontAssetPath, "../ons/cjk-font.otf"),
    sharedVnCjkFontAssetPath,
    sharedVnCjkFontMaxBytes,
    content,
  );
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
    assets: ["systemnnn.mjs", "systemnnn-worker.mjs", "systemnnn.wasm", "audio-worklet.mjs"],
    onDispose: fontLoader.abort,
    assetArguments: {
      wasmURL: "systemnnn.wasm",
      workerURL: "systemnnn-worker.mjs",
      audioWorkletURL: "audio-worklet.mjs",
    },
    coreOptions: {
      textEncoding: parameters.textEncoding,
      loadFont: fontLoader.load,
      ...(textHook ? {textHook} : {}),
    },
    codec: {format: systemnnnSaveFormat, encode: encodeSystemNnnSave, decode: decodeSystemNnnSave},
  });
}
