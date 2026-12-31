import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {sharedVnCjkFontAsset} from "../provider/lazy-core-asset.js";
import {loadOptionalTextHook, type TranslationBlobSource} from "../provider/translation-hook.js";
import {decodeFvpSave, encodeFvpSave, fvpSaveFormat} from "./checkpoint.js";

export const fvpTextEncodings = ["auto", "cp932", "gbk", "utf8"] as const;
export type FvpTextEncoding = (typeof fvpTextEncodings)[number];

export type FvpParameters = {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  textEncoding: FvpTextEncoding;
  translation?: TranslationBlobSource | null;
};

export async function mountFvp(
  parameters: FvpParameters,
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
    project: new IndexedProjectContent(content, "RFVP_PROJECT_INDEX_INVALID"),
    abi: "rfvp-host-v1",
    prefix: "RFVP",
    displayName: "FAVORITE FVP",
    assetDirectory: "assets/rfvp/",
    entry: "rfvp.mjs",
    registration: "retromRfvp",
    assets: ["rfvp.mjs", "rfvp-worker.mjs", "rfvp_bg.wasm", "audio-worklet.mjs", "font.ttf"],
    sharedAssets: sharedVnCjkFontAsset,
    assetArguments: {
      wasmURL: "rfvp_bg.wasm",
      workerURL: "rfvp-worker.mjs",
      fontURL: "font.ttf",
      audioWorkletURL: "audio-worklet.mjs",
    },
    coreOptions: {
      textEncoding: parameters.textEncoding,
      ...(textHook ? {textHook} : {}),
    },
    codec: {format: fvpSaveFormat, encode: encodeFvpSave, decode: decodeFvpSave},
  });
}
