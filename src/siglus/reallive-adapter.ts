import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {decodeRealLiveSave, encodeRealLiveSave, realliveSaveFormat} from "./reallive-checkpoint.js";

export const realliveNlsOptions = ["auto", "sjis", "gbk", "big5", "utf8", "western", "korean"] as const;
export type RealLiveNls = (typeof realliveNlsOptions)[number];
export type RealLiveParameters = {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  nls: RealLiveNls;
  overlayRoot?: string | null;
  overlayFontPath?: string | null;
};

export function mountRealLive(parameters: RealLiveParameters, target: HTMLElement, frameWindow: Window,
  restore: Uint8Array | null, content: AdapterContentOptions, reportExit: RuntimeExitReporter) {
  const overlayRoot = parameters.overlayRoot ?? null;
  const overlayFontPath = parameters.overlayFontPath ?? null;
  const overlayRoots = overlayRoot ? [overlayRoot] : [];
  return mountFileSaveCore({parameters, target, frameWindow, restore, content, reportExit,
    identity: overlayRoot ? `${parameters.contentDigest}:${parameters.nls}:${overlayRoot}` : `${parameters.contentDigest}:${parameters.nls}`,
    project: new IndexedProjectContent(content, "REALLIVE_PROJECT_INDEX_INVALID", {overlayRoots}),
    abi: "siglus-host-v1", prefix: "REALLIVE", displayName: "RealLive",
    assetDirectory: "assets/siglus/", assets: ["siglus.mjs", "siglus_bg.wasm"], entry: "siglus.mjs", registration: "retromSiglus",
    assetArguments: {wasmURL: "siglus_bg.wasm"},
    coreOptions: {engine: "reallive", nls: parameters.nls, overlayRoots, overlayFontPath},
    codec: {format: realliveSaveFormat, encode: encodeRealLiveSave, decode: decodeRealLiveSave}});
}
