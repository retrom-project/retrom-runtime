import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {sharedVnCjkFontAsset} from "../provider/lazy-core-asset.js";
import {loadOptionalTextHook, type TranslationBlobSource} from "../provider/translation-hook.js";
import {nativeVnCodecs} from "./checkpoint.js";

export type NativeVnCore = "softpal";
export type NativeVnParameters = {
  core: NativeVnCore;
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  textEncoding?: "sjis" | "gbk" | "utf8";
  overlayRoot?: string | null;
  overlayFontPath?: string | null;
  language?: "jp" | "cn" | "tc";
  soundApi?: "auto" | "combined" | "preloaded";
  translation?: TranslationBlobSource | null;
};

export async function mountNativeVn(parameters: NativeVnParameters, target: HTMLElement, frameWindow: Window,
  restore: Uint8Array | null, content: AdapterContentOptions, reportExit: RuntimeExitReporter) {
  const {core} = parameters;
  const codec = nativeVnCodecs[core];
  const overlayRoot = parameters.overlayRoot ?? null, overlayFontPath = parameters.overlayFontPath ?? null;
  const overlayRoots = overlayRoot ? [overlayRoot] : [];
  const textHook = (await loadOptionalTextHook(content, parameters.translation, overlayRoot))?.binary;
  return mountFileSaveCore({
    parameters, target, frameWindow, restore, content, reportExit,
    identity: overlayRoot ? `${parameters.contentDigest}:${overlayRoot}` : parameters.contentDigest,
    project: new IndexedProjectContent(content, core.toUpperCase() + "_PROJECT_INDEX_INVALID", {overlayRoots}),
    abi: core + "-host-v1", prefix: core.toUpperCase(),
    displayName: "SoftPAL / sena-rs",
    assetDirectory: "assets/" + core + "/", entry: core + ".mjs",
    registration: "retromSoftpal",
    assets: [core + ".mjs", core + "-engine.mjs", core + ".wasm", "font.ttf"],
    sharedAssets: sharedVnCjkFontAsset,
    assetArguments: {engineURL: core + "-engine.mjs", wasmURL: core + ".wasm", fontURL: "font.ttf"},
    coreOptions: {textEncoding: parameters.textEncoding, language: parameters.language,
      soundApi: parameters.soundApi ?? "auto", overlayRoots, overlayFontPath,
      ...(textHook ? {textHook} : {})},
    gamepadProtocol: "pointer",
    codec: {format: core + "-save-files-v1", ...codec},
  });
}
