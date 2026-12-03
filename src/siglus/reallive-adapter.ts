import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {decodeRealLiveSave, encodeRealLiveSave, realliveSaveFormat} from "./reallive-checkpoint.js";

export const realliveNlsOptions = ["auto", "sjis", "gbk", "big5", "utf8", "western", "korean"] as const;
export type RealLiveNls = (typeof realliveNlsOptions)[number];
export type RealLiveParameters = {projectIndexURL: string; contentDigest: string; runtimeBaseURL: string; nls: RealLiveNls};

export function mountRealLive(parameters: RealLiveParameters, target: HTMLElement, frameWindow: Window,
  restore: Uint8Array | null, content: AdapterContentOptions, reportExit: RuntimeExitReporter) {
  return mountFileSaveCore({parameters, target, frameWindow, restore, content, reportExit,
    identity: `${parameters.contentDigest}:${parameters.nls}`,
    project: new IndexedProjectContent(content, "REALLIVE_PROJECT_INDEX_INVALID"),
    abi: "siglus-host-v1", prefix: "REALLIVE", displayName: "RealLive",
    assetDirectory: "assets/siglus/", assets: ["siglus.mjs", "siglus_bg.wasm"], entry: "siglus.mjs", registration: "retromSiglus",
    assetArguments: {wasmURL: "siglus_bg.wasm"}, coreOptions: {engine: "reallive", nls: parameters.nls},
    codec: {format: realliveSaveFormat, encode: encodeRealLiveSave, decode: decodeRealLiveSave}});
}
