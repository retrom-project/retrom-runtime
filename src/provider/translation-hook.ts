import {contentLimits} from "../content-io/limits.js";
import type {PreparationProgress} from "../content-io/progress.js";
import {eagerPolicy} from "./content-policies.js";
import {materializeFileBytes, type AdapterContentOptions} from "./content-inputs.js";
import {loadCoreAsset} from "./core-assets.js";
import {parseVnTranslationBytes} from "../translation/schema.js";
import {
  compileRetromTextHook,
  isRetromTextHookBinary,
  retromTextHookFontPriority,
  retromTextHookNeedsExtCjk,
  wrapPrecompiledRetromTextHook,
  type CompiledRetromTextHook,
} from "../translation/text-hook.js";

export type TranslationBlobSource = {
  url: string;
  sha256: string;
  sizeBytes: number;
};

export const panCjkFallbackFontAssetPath = "assets/ethornell/font.ttf";
const panCjkFallbackFontMaxBytes = 32 * 1024 * 1024;

export const optionalTranslationInput = {
  cardinality: "ONE",
  kind: "ROM_BLOB",
  optional: true,
  role: "translation",
} as const;

export function optionalTranslationContentIO() {
  return {translation: eagerPolicy(contentLimits.translationFile)};
}

/**
 * Materialize an optional translation ROM_BLOB into a compiled `RTXTTHK1` /
 * JSON TextHook table. Automatically yields to static resource overlays when
 * `overlayRoot` is active so both patch mechanisms never collide.
 */
export async function loadOptionalTextHook(
  content: AdapterContentOptions,
  translation: TranslationBlobSource | null | undefined,
  overlayRoot?: string | null,
  signal?: AbortSignal,
): Promise<CompiledRetromTextHook | null> {
  if (overlayRoot || !translation) {return null;}
  const raw = await materializeFileBytes(
    content.contentSession,
    translation,
    content.contentSession.inputPolicy("translation"),
    "CORE_ASSET",
    signal ?? content.signal,
    () => {content.startupActivity?.touch();},
  );
  if (isRetromTextHookBinary(raw)) {
    return wrapPrecompiledRetromTextHook(raw);
  }
  return compileRetromTextHook(parseVnTranslationBytes(raw));
}

/**
 * Lazily materialize the Provider's verified Format-12 Pan-CJK SC fallback font
 * (`NotoSansCJKsc-Regular.otf`) only when a translation TextHook requests both
 * `fontPriority` and extended CJK glyphs (`TEXT_HOOK_FLAG_EXT_CJK`) outside built-in WQY BMP fonts.
 */
export async function loadOptionalPanCjkFallbackFont(
  content: AdapterContentOptions,
  textHook: CompiledRetromTextHook | null,
  fallbackBaseUrl: string,
  signal?: AbortSignal,
  report?: (progress: PreparationProgress) => void,
): Promise<Uint8Array | null> {
  if (!textHook || !retromTextHookFontPriority(textHook.binary) || !retromTextHookNeedsExtCjk(textHook.binary)) {
    return null;
  }
  if (!content.assetIndex[panCjkFallbackFontAssetPath]) {return null;}
  const url = content.runtimeBaseURL
    ? new URL(panCjkFallbackFontAssetPath, new URL(content.runtimeBaseURL, globalThis.location?.href)).href
    : new URL("../ethornell/font.ttf", new URL(fallbackBaseUrl, globalThis.location?.href)).href;
  return loadCoreAsset(
    content,
    url,
    panCjkFallbackFontAssetPath,
    panCjkFallbackFontMaxBytes,
    signal ?? content.signal,
    report,
  );
}
