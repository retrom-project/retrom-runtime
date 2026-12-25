import {contentLimits} from "../content-io/limits.js";
import {eagerPolicy} from "./content-policies.js";
import {materializeFileBytes, type AdapterContentOptions} from "./content-inputs.js";
import {parseVnTranslationBytes} from "../translation/schema.js";
import {
  compileRetromTextHook,
  isRetromTextHookBinary,
  wrapPrecompiledRetromTextHook,
  type CompiledRetromTextHook,
} from "../translation/text-hook.js";

export type TranslationBlobSource = {
  url: string;
  sha256: string;
  sizeBytes: number;
};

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
  );
  if (isRetromTextHookBinary(raw)) {
    return wrapPrecompiledRetromTextHook(raw);
  }
  return compileRetromTextHook(parseVnTranslationBytes(raw));
}
