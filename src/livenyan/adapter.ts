import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {
  createLazyCoreAssetLoader,
  generalMidiSoundfontAssetPath,
  generalMidiSoundfontMaxBytes,
  resolveSharedCoreAssetUrl,
  sharedVnCjkFontAsset,
} from "../provider/lazy-core-asset.js";
import {loadOptionalTextHook, type TranslationBlobSource} from "../provider/translation-hook.js";
import {decodeLivenyanSave, encodeLivenyanSave, livenyanSaveFormat} from "./checkpoint.js";
import {livenyanTextEncodings, livenyanTextCodepageBytes, type LivenyanTextEncoding} from "./encodings.js";
import {livenyanDerivedMediaDir, livenyanDerivedMediaManifestPath} from "./media.js";
export {livenyanTextEncodings, livenyanTextCodepageBytes, type LivenyanTextEncoding};
export {livenyanDerivedMediaDir, livenyanDerivedMediaManifestPath};

export type LivenyanParameters = {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  textEncoding: LivenyanTextEncoding;
  overlayRoot?: string | null;
  overlayFontPath?: string | null;
  textCodepagePath?: string | null;
  translation?: TranslationBlobSource | null;
};

export const livenyanBrowserAssets = [
  "livenyan.mjs",
  "livenyan-worker.mjs",
  "livenyan_bg.wasm",
  "audio-worklet.mjs",
  "font.ttf",
] as const;

export async function mountLivenyan(
  parameters: LivenyanParameters,
  target: HTMLElement,
  frameWindow: Window,
  restore: Uint8Array | null,
  content: AdapterContentOptions,
  reportExit: RuntimeExitReporter,
) {
  const overlayRoot = parameters.overlayRoot ?? null;
  const overlayRoots = overlayRoot ? [overlayRoot] : [];
  const soundfontLoader = createLazyCoreAssetLoader(
    () => resolveSharedCoreAssetUrl(
      content,
      parameters.runtimeBaseURL,
      generalMidiSoundfontAssetPath,
      "../xsystem35/soundfont.sf2",
    ),
    generalMidiSoundfontAssetPath,
    generalMidiSoundfontMaxBytes,
    content,
  );
  try {
    const textHook = (await loadOptionalTextHook(content, parameters.translation, overlayRoot))?.binary;
    const mounted = await mountFileSaveCore({
      parameters,
      target,
      frameWindow,
      restore,
      content,
      reportExit,
      identity: overlayRoot ? `${parameters.contentDigest}:${overlayRoot}` : parameters.contentDigest,
      project: new IndexedProjectContent(content, "LIVENYAN_PROJECT_INDEX_INVALID", {
        overlayRoots,
        allowedMetadataPrefixes: [livenyanDerivedMediaDir],
      }),
      abi: "livenyan-host-v1",
      prefix: "LIVENYAN",
      displayName: "LiveMaker (livenyan)",
      assetDirectory: "assets/livenyan/",
      entry: "livenyan.mjs",
      registration: "retromLivenyan",
      assets: [...livenyanBrowserAssets],
      sharedAssets: sharedVnCjkFontAsset,
      assetArguments: {
        wasmURL: "livenyan_bg.wasm",
        workerURL: "livenyan-worker.mjs",
        audioWorkletURL: "audio-worklet.mjs",
        fontURL: "font.ttf",
      },
      coreOptions: {
        textEncoding: parameters.textEncoding,
        overlayRoots,
        overlayFontPath: parameters.overlayFontPath ?? null,
        textCodepagePath: parameters.textCodepagePath ?? null,
        derivedMediaManifestPath: livenyanDerivedMediaManifestPath,
        ...(textHook ? {textHook} : {}),
        loadSoundfont: soundfontLoader.load,
      },
      gamepadProtocol: "pointer",
      codec: {format: livenyanSaveFormat, encode: encodeLivenyanSave, decode: decodeLivenyanSave},
    });
    return {
      ...mounted,
      exit: async () => {
        soundfontLoader.abort();
        await mounted.exit();
      },
    };
  } catch (error) {
    soundfontLoader.abort();
    throw error;
  }
}
