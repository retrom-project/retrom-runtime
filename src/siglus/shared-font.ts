import type {AdapterContentOptions} from "../provider/content-inputs.js";
import {sharedVnCjkFontAsset} from "../provider/lazy-core-asset.js";
import {panCjkFallbackFontAssetPath} from "../provider/translation-hook.js";
import {retromTextHookFontPriority, retromTextHookNeedsExtCjk, type CompiledRetromTextHook} from "../translation/text-hook.js";

export const siglusModuleAssets = ["siglus.mjs", "siglus_bg.wasm", "font.ttf"];
export const siglusAssetArguments = {wasmURL: "siglus_bg.wasm", fontURL: "font.ttf"};

/** Select the shared slim CJK font by default, upgrading to Pan-CJK only for Ext-CJK fontPriority packs. */
export function selectSiglusSharedFont(
  hook: CompiledRetromTextHook | null,
  content: Pick<AdapterContentOptions, "assetIndex">,
): Readonly<Record<string, string>> {
  const usePanCjkFont = Boolean(
    hook &&
    retromTextHookFontPriority(hook.binary) &&
    retromTextHookNeedsExtCjk(hook.binary) &&
    content.assetIndex[panCjkFallbackFontAssetPath],
  );
  return usePanCjkFont ? {"font.ttf": panCjkFallbackFontAssetPath} : sharedVnCjkFontAsset;
}
