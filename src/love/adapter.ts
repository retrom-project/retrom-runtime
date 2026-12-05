import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {touchGamepadProfiles} from "../provider/touch-gamepad-layout.js";
import {decodeLoveSave, encodeLoveSave, loveSaveFormat} from "./checkpoint.js";
import {resolveLoveEngine, type LoveEngineOption} from "./engine-detect.js";

export type LoveParameters = {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  engineVersion: LoveEngineOption;
};

export function mountLove(
  parameters: LoveParameters,
  target: HTMLElement,
  frameWindow: Window,
  restore: Uint8Array | null,
  content: AdapterContentOptions,
  reportExit: RuntimeExitReporter,
) {
  return mountFileSaveCore({
    parameters,
    target,
    frameWindow,
    restore,
    content,
    reportExit,
    identity: parameters.contentDigest,
    project: new IndexedProjectContent(content, "LOVE_PROJECT_INDEX_INVALID"),
    abi: "love-host-v1",
    prefix: "LOVE",
    displayName: "LÖVE",
    assetDirectory: "assets/love/",
    resolveAssets: async (files, readFile) => {
      const engine = await resolveLoveEngine(parameters.engineVersion, files, readFile);
      const assetDirectory = engine === "love12" ? "assets/love12/" : "assets/love/";
      return {
        assetDirectory,
        runtimeBaseURL: new URL(assetDirectory, new URL(parameters.runtimeBaseURL, location.href)).href,
      };
    },
    entry: "love-bridge.mjs",
    registration: "retromLove",
    assets: ["love-bridge.mjs", "love.js", "love.wasm"],
    assetArguments: {
      emscriptenJsURL: "love.js",
      wasmURL: "love.wasm",
    },
    coreOptions: {},
    gamepadProtocol: null,
    touchGamepad: touchGamepadProfiles.action,
    saveDataKind: "STORAGE",
    snapshotKey: "files",
    initialSize: {width: 800, height: 600},
    codec: {format: loveSaveFormat, encode: encodeLoveSave, decode: decodeLoveSave},
  });
}
