import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {sharedVnCjkFontAsset} from "../provider/lazy-core-asset.js";
import {avg32SaveFormat, decodeAvg32Save, encodeAvg32Save} from "./avg32-checkpoint.js";
import {siglusAssetArguments, siglusModuleAssets} from "./shared-font.js";

export const avg32NlsOptions = ["auto", "sjis", "gbk", "big5", "utf8"] as const;
export type Avg32Nls = (typeof avg32NlsOptions)[number];
export type Avg32Parameters = {projectIndexURL: string; contentDigest: string; runtimeBaseURL: string; nls: Avg32Nls};

export function mountAvg32(parameters: Avg32Parameters, target: HTMLElement, frameWindow: Window,
  restore: Uint8Array | null, content: AdapterContentOptions, reportExit: RuntimeExitReporter) {
  return mountFileSaveCore({parameters, target, frameWindow, restore, content, reportExit,
    identity: `${parameters.contentDigest}:${parameters.nls}`,
    project: new IndexedProjectContent(content, "AVG32_PROJECT_INDEX_INVALID"),
    abi: "siglus-host-v1", prefix: "AVG32", displayName: "AVG32",
    assetDirectory: "assets/siglus/", assets: siglusModuleAssets, entry: "siglus.mjs", registration: "retromSiglus",
    sharedAssets: sharedVnCjkFontAsset,
    assetArguments: siglusAssetArguments, coreOptions: {engine: "avg32", nls: parameters.nls},
    codec: {format: avg32SaveFormat, encode: encodeAvg32Save, decode: decodeAvg32Save}});
}
