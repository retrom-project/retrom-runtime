import {materializeFileBytes, type AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {parseVnTranslationBytes} from "../translation/schema.js";
import {compileRetromTextHook} from "../translation/text-hook.js";
import {nativeVnCodecs} from "./checkpoint.js";

export type NativeVnCore = "softpal";
export type NativeVnParameters = {
  core: NativeVnCore;
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  textEncoding?: "sjis" | "gbk" | "utf8";
  overlayRoot?: string | null;
  overlayFontPath?: string | null;
  language?: "jp" | "cn" | "tc";
  soundApi?: "auto" | "combined" | "preloaded";
  translation?: {url: string; sha256: string; sizeBytes: number} | null;
};

export async function mountNativeVn(parameters: NativeVnParameters, target: HTMLElement, frameWindow: Window,
  restore: Uint8Array | null, content: AdapterContentOptions, reportExit: RuntimeExitReporter) {
  const {core} = parameters;
  const codec = nativeVnCodecs[core];
  const overlayRoot = parameters.overlayRoot ?? null, overlayFontPath = parameters.overlayFontPath ?? null;
  const overlayRoots = overlayRoot ? [overlayRoot] : [];
  let textHook: Uint8Array | undefined;
  if (!overlayRoot && parameters.translation) {
    const raw = await materializeFileBytes(content.contentSession, parameters.translation,
      content.contentSession.inputPolicy("translation"), "GAME", content.signal);
    const compiled = compileRetromTextHook(parseVnTranslationBytes(raw));
    if (compiled) {textHook = compiled.binary;}
  }
  return mountFileSaveCore({
    parameters, target, frameWindow, restore, content, reportExit,
    identity: overlayRoot ? `${parameters.contentDigest}:${overlayRoot}` : parameters.contentDigest,
    project: new IndexedProjectContent(content, core.toUpperCase() + "_PROJECT_INDEX_INVALID", {overlayRoots}),
    abi: core + "-host-v1", prefix: core.toUpperCase(),
    displayName: "SoftPAL / sena-rs",
    assetDirectory: "assets/" + core + "/", entry: core + ".mjs",
    registration: "retromSoftpal",
    assets: [core + ".mjs", core + "-engine.mjs", core + ".wasm", "font.ttf"],
    assetArguments: {engineURL: core + "-engine.mjs", wasmURL: core + ".wasm", fontURL: "font.ttf"},
    coreOptions: {textEncoding: parameters.textEncoding, language: parameters.language,
      soundApi: parameters.soundApi ?? "auto", overlayRoots, overlayFontPath,
      ...(textHook ? {textHook} : {})},
    gamepadProtocol: "pointer",
    codec: {format: core + "-save-files-v1", ...codec},
  });
}
