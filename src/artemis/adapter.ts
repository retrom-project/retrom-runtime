import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {sharedVnCjkFontAsset} from "../provider/lazy-core-asset.js";
import {loadOptionalTextHook, type TranslationBlobSource} from "../provider/translation-hook.js";
import {artemisSaveFormat, decodeArtemisSave, encodeArtemisSave} from "./checkpoint.js";

export type ArtemisParameters = {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  translation?: TranslationBlobSource | null;
};

export async function mountArtemis(
  parameters: ArtemisParameters,
  target: HTMLElement,
  frameWindow: Window,
  restore: Uint8Array | null,
  content: AdapterContentOptions,
  reportExit: RuntimeExitReporter,
) {
  const textHook = (await loadOptionalTextHook(content, parameters.translation))?.binary;
  return mountFileSaveCore({
    parameters,
    target,
    frameWindow,
    restore,
    content,
    reportExit,
    identity: parameters.contentDigest,
    project: new IndexedProjectContent(content, "ARTEMIS_PROJECT_INDEX_INVALID"),
    abi: "artemis-host-v1",
    prefix: "ARTEMIS",
    displayName: "Artemis Engine",
    assetDirectory: "assets/artemis/",
    entry: "artemis.mjs",
    registration: "retromArtemis",
    assets: ["artemis.mjs", "artemis.wasm", "font.ttf"],
    sharedAssets: sharedVnCjkFontAsset,
    assetArguments: {wasmURL: "artemis.wasm", fontURL: "font.ttf"},
    coreOptions: textHook ? {textHook} : {},
    codec: {format: artemisSaveFormat, encode: encodeArtemisSave, decode: decodeArtemisSave},
  });
}
