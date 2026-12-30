import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {sharedVnCjkFontAsset} from "../provider/lazy-core-asset.js";
import {loadOptionalTextHook, panCjkFallbackFontAssetPath, type TranslationBlobSource} from "../provider/translation-hook.js";
import {retromTextHookFontPriority, retromTextHookNeedsExtCjk} from "../translation/text-hook.js";
import {decodeBgiSave, encodeBgiSave, bgiSaveFormat} from "./checkpoint.js";
import {bgiTextEncodings, type BgiTextEncoding} from "./encodings.js";
export {bgiTextEncodings, type BgiTextEncoding};
export type BgiParameters = {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  textEncoding: BgiTextEncoding;
  overlayRoot?: string | null;
  overlayFontPath?: string | null;
  translation?: TranslationBlobSource | null;
};
export async function mountBgi(parameters: BgiParameters, target: HTMLElement, frameWindow: Window,
  restore: Uint8Array | null, content: AdapterContentOptions, reportExit: RuntimeExitReporter) {
  const overlayRoot = parameters.overlayRoot ?? null;
  const overlayFontPath = parameters.overlayFontPath ?? null;
  const hook = await loadOptionalTextHook(content, parameters.translation, overlayRoot);
  const textHook = hook?.binary;
  const usePanCjkFont = Boolean(
    hook &&
    retromTextHookFontPriority(hook.binary) &&
    retromTextHookNeedsExtCjk(hook.binary) &&
    content.assetIndex[panCjkFallbackFontAssetPath],
  );
  return mountFileSaveCore({parameters, target, frameWindow, restore, content, reportExit,
    identity: overlayRoot ? `${parameters.contentDigest}:${overlayRoot}` : parameters.contentDigest,
    project: new IndexedProjectContent(content, "BGI_PROJECT_INDEX_INVALID", {overlayRoots: overlayRoot ? [overlayRoot] : []}),
    abi: "ethornell-host-v1", prefix: "BGI", displayName: "BGI / Ethornell",
    assetDirectory: "assets/ethornell/", entry: "ethornell.mjs", registration: "retromEthornell",
    assets: ["ethornell.mjs", "ethornell-worker.mjs", "ethornell_bg.wasm", "audio-worklet.mjs", "font.ttf"],
    sharedAssets: usePanCjkFont ? undefined : sharedVnCjkFontAsset,
    assetArguments: {wasmURL: "ethornell_bg.wasm", workerURL: "ethornell-worker.mjs", fontURL: "font.ttf", audioWorkletURL: "audio-worklet.mjs"},
    coreOptions: {
      textEncoding: parameters.textEncoding,
      overlayRoots: overlayRoot ? [overlayRoot] : [],
      overlayFontPath,
      ...(textHook ? {textHook} : {}),
    },
    codec: {format: bgiSaveFormat, encode: encodeBgiSave, decode: decodeBgiSave}});
}
