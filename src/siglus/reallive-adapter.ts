import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {loadOptionalTextHook, type TranslationBlobSource} from "../provider/translation-hook.js";
import {decodeRealLiveSave, encodeRealLiveSave, realliveSaveFormat} from "./reallive-checkpoint.js";
import {selectSiglusSharedFont, siglusAssetArguments, siglusModuleAssets} from "./shared-font.js";

export const realliveNlsOptions = ["auto", "sjis", "gbk", "big5", "utf8", "western", "korean"] as const;
export type RealLiveNls = (typeof realliveNlsOptions)[number];
export type RealLiveParameters = {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  nls: RealLiveNls;
  overlayRoot?: string | null;
  overlayFontPath?: string | null;
  translation?: TranslationBlobSource | null;
};

export async function mountRealLive(parameters: RealLiveParameters, target: HTMLElement, frameWindow: Window,
  restore: Uint8Array | null, content: AdapterContentOptions, reportExit: RuntimeExitReporter) {
  const overlayRoot = parameters.overlayRoot ?? null;
  const overlayFontPath = parameters.overlayFontPath ?? null;
  const overlayRoots = overlayRoot ? [overlayRoot] : [];
  const hook = await loadOptionalTextHook(content, parameters.translation, overlayRoot);
  const textHook = hook?.binary;
  return mountFileSaveCore({parameters, target, frameWindow, restore, content, reportExit,
    identity: overlayRoot ? `${parameters.contentDigest}:${parameters.nls}:${overlayRoot}` : `${parameters.contentDigest}:${parameters.nls}`,
    project: new IndexedProjectContent(content, "REALLIVE_PROJECT_INDEX_INVALID", {overlayRoots}),
    abi: "siglus-host-v1", prefix: "REALLIVE", displayName: "RealLive",
    assetDirectory: "assets/siglus/", assets: siglusModuleAssets, entry: "siglus.mjs", registration: "retromSiglus",
    sharedAssets: selectSiglusSharedFont(hook, content),
    assetArguments: siglusAssetArguments,
    coreOptions: {engine: "reallive", nls: parameters.nls, overlayRoots, overlayFontPath, ...(textHook ? {textHook} : {})},
    codec: {format: realliveSaveFormat, encode: encodeRealLiveSave, decode: decodeRealLiveSave}});
}
