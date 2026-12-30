import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {sharedVnCjkFontAsset} from "../provider/lazy-core-asset.js";
import {loadOptionalTextHook, type TranslationBlobSource} from "../provider/translation-hook.js";
import {decodeYurisSave, encodeYurisSave, yurisSaveFormat} from "./checkpoint.js";

export const yurisTextEncodings = ["auto", "big5", "cp1252", "cp949", "gbk", "original", "tunnel", "utf8"] as const;
export type YurisTextEncoding = (typeof yurisTextEncodings)[number];

export type YurisParameters = {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  textEncoding: YurisTextEncoding;
  overlayRoot?: string | null;
  overlayFontPath?: string | null;
  translation?: TranslationBlobSource | null;
};

export async function mountYuris(
  parameters: YurisParameters,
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
    project: new IndexedProjectContent(content, "YURIS_PROJECT_INDEX_INVALID", {overlayRoots}),
    abi: "yuris-host-v1",
    prefix: "YURIS",
    displayName: "YU-RIS",
    assetDirectory: "assets/yuris/",
    entry: "yuris.mjs",
    registration: "retromYuris",
    assets: ["yuris.mjs", "yuris-worker.mjs", "yuris_bg.wasm", "audio-worklet.mjs", "font.ttf"],
    sharedAssets: sharedVnCjkFontAsset,
    assetArguments: {
      wasmURL: "yuris_bg.wasm",
      workerURL: "yuris-worker.mjs",
      fontURL: "font.ttf",
      audioWorkletURL: "audio-worklet.mjs",
    },
    coreOptions: {
      textEncoding: parameters.textEncoding,
      overlayRoots,
      overlayFontPath,
      ...(textHook ? {textHook} : {}),
    },
    codec: {format: yurisSaveFormat, encode: encodeYurisSave, decode: decodeYurisSave},
  });
}
