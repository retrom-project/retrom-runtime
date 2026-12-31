import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {loadOptionalTextHook, type TranslationBlobSource} from "../provider/translation-hook.js";
import {SiglusContent} from "./content.js";
import {decodeSiglusSave, encodeSiglusSave, siglusSaveFormat} from "./checkpoint.js";
import {selectSiglusSharedFont, siglusAssetArguments, siglusModuleAssets} from "./shared-font.js";
export type SiglusParameters = {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  language: "original" | "chs";
  translation?: TranslationBlobSource | null;
};
export async function mountSiglus(parameters: SiglusParameters, target: HTMLElement, frameWindow: Window,
  restore: Uint8Array | null, content: AdapterContentOptions, reportExit: RuntimeExitReporter) {
  const hook = await loadOptionalTextHook(content, parameters.translation);
  const textHook = hook?.binary;
  return mountFileSaveCore({parameters, target, frameWindow, restore, content, reportExit,
    identity: `${parameters.contentDigest}:${parameters.language}`, project: new SiglusContent(content),
    abi: "siglus-host-v1", prefix: "SIGLUS", displayName: "SiglusEngine",
    assetDirectory: "assets/siglus/", assets: siglusModuleAssets, entry: "siglus.mjs", registration: "retromSiglus",
    sharedAssets: selectSiglusSharedFont(hook, content),
    assetArguments: siglusAssetArguments,
    coreOptions: {language: parameters.language, ...(textHook ? {textHook} : {})},
    codec: {format: siglusSaveFormat, encode: encodeSiglusSave, decode: decodeSiglusSave}});
}
