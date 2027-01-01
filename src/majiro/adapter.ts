import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {loadOptionalTextHook, type TranslationBlobSource} from "../provider/translation-hook.js";
import {decodeMajiroSave, encodeMajiroSave, majiroSaveFormat} from "./checkpoint.js";
import {majiroTextEncodings, type MajiroTextEncoding} from "./encodings.js";
import {majiroDerivedMediaDir, majiroDerivedMediaManifestPath} from "./media.js";

export {majiroTextEncodings, type MajiroTextEncoding};
export {majiroDerivedMediaDir, majiroDerivedMediaManifestPath};

export const majiroBrowserAssets = [
  "majiro.mjs",
  "majiro-worker.mjs",
  "majiro_bg.wasm",
  "font.ttf",
] as const;

export type MajiroParameters = {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  textEncoding: MajiroTextEncoding;
  overlayRoot?: string | null;
  overlayFontPath?: string | null;
  translation?: TranslationBlobSource | null;
};

const majiroSaveCodec = {
  format: majiroSaveFormat,
  encode: encodeMajiroSave,
  decode: decodeMajiroSave,
};

async function resolveMajiroMountConfig(parameters: MajiroParameters, content: AdapterContentOptions) {
  const overlayRoot = parameters.overlayRoot ?? null;
  const overlayRoots = overlayRoot ? [overlayRoot] : [];
  const loadedHook = await loadOptionalTextHook(content, parameters.translation, overlayRoot);
  const identity = overlayRoot ? `${parameters.contentDigest}:${overlayRoot}` : parameters.contentDigest;
  const coreOptions: Record<string, unknown> = {
    textEncoding: parameters.textEncoding,
    overlayRoots,
    overlayFontPath: parameters.overlayFontPath ?? null,
    derivedMediaManifestPath: majiroDerivedMediaManifestPath,
  };
  if (loadedHook?.binary) {coreOptions.textHook = loadedHook.binary;}
  return {identity, overlayRoots, coreOptions};
}

export async function mountMajiro(
  parameters: MajiroParameters,
  target: HTMLElement,
  frameWindow: Window,
  restore: Uint8Array | null,
  content: AdapterContentOptions,
  reportExit: RuntimeExitReporter,
) {
  const {identity, overlayRoots, coreOptions} = await resolveMajiroMountConfig(parameters, content);
  const project = new IndexedProjectContent(content, "MAJIRO_PROJECT_INDEX_INVALID", {
    overlayRoots,
    allowedMetadataPrefixes: [majiroDerivedMediaDir],
  });
  return mountFileSaveCore({
    abi: "majiro-host-v1",
    assetArguments: {
      fontURL: "font.ttf",
      wasmURL: "majiro_bg.wasm",
      workerURL: "majiro-worker.mjs",
    },
    assetDirectory: "assets/majiro/",
    assets: [...majiroBrowserAssets],
    codec: majiroSaveCodec,
    content,
    coreOptions,
    displayName: "Majiro (Tyranor-Next-Majiro)",
    entry: "majiro.mjs",
    frameWindow,
    gamepadProtocol: "pointer",
    identity,
    parameters,
    prefix: "MAJIRO",
    project,
    registration: "retromMajiro",
    reportExit,
    restore,
    target,
  });
}
