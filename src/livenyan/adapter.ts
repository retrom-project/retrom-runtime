import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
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
};

export const livenyanBrowserAssets = [
  "livenyan.mjs",
  "livenyan-worker.mjs",
  "livenyan_bg.wasm",
  "audio-worklet.mjs",
  "font.ttf",
] as const;

export function mountLivenyan(
  parameters: LivenyanParameters,
  target: HTMLElement,
  frameWindow: Window,
  restore: Uint8Array | null,
  content: AdapterContentOptions,
  reportExit: RuntimeExitReporter,
) {
  const overlayRoot = parameters.overlayRoot ?? null;
  const overlayRoots = overlayRoot ? [overlayRoot] : [];
  return mountFileSaveCore({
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
    },
    gamepadProtocol: "pointer",
    codec: {format: livenyanSaveFormat, encode: encodeLivenyanSave, decode: decodeLivenyanSave},
  });
}
