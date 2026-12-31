import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {sharedVnCjkFontAsset} from "../provider/lazy-core-asset.js";
import {loadOptionalTextHook, type TranslationBlobSource} from "../provider/translation-hook.js";
import {decodeXsystem4Save, encodeXsystem4Save, xsystem4SaveFormat} from "./checkpoint.js";

export const xsystem4TextEncodings = ["auto", "gbk", "sjis"] as const;
export type Xsystem4TextEncoding = (typeof xsystem4TextEncodings)[number];

export type Xsystem4Parameters = {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  textEncoding: Xsystem4TextEncoding;
  translation?: TranslationBlobSource | null;
};

export async function mountXsystem4(
  parameters: Xsystem4Parameters,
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
    project: new IndexedProjectContent(content, "XSYSTEM4_PROJECT_INDEX_INVALID"),
    abi: "xsystem4-host-v1",
    prefix: "XSYSTEM4",
    displayName: "AliceSoft System 4",
    assetDirectory: "assets/xsystem4/",
    entry: "xsystem4-bridge.mjs",
    registration: "retromXsystem4",
    assets: ["xsystem4-bridge.mjs", "xsystem4.js", "xsystem4.wasm", "font.ttf"],
    sharedAssets: sharedVnCjkFontAsset,
    assetArguments: {
      emscriptenJsURL: "xsystem4.js",
      wasmURL: "xsystem4.wasm",
      fontURL: "font.ttf",
    },
    coreOptions: {
      textEncoding: parameters.textEncoding,
      ...(textHook ? {textHook} : {}),
    },
    gamepadProtocol: "mouse",
    codec: {format: xsystem4SaveFormat, encode: encodeXsystem4Save, decode: decodeXsystem4Save},
  });
}
