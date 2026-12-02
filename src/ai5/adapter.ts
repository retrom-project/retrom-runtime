import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {ai5SaveFormat, decodeAi5Save, encodeAi5Save} from "./checkpoint.js";

export const ai5TextEncodings = ["auto", "gbk", "sjis"] as const;
export type Ai5TextEncoding = (typeof ai5TextEncodings)[number];

export type Ai5Parameters = {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  textEncoding: Ai5TextEncoding;
};

export function mountAi5(
  parameters: Ai5Parameters,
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
    project: new IndexedProjectContent(content, "AI5_PROJECT_INDEX_INVALID"),
    abi: "ai5-host-v1",
    prefix: "AI5",
    displayName: "AI5WIN (AI5-SDL2)",
    assetDirectory: "assets/ai5/",
    entry: "ai5-bridge.mjs",
    registration: "retromAi5",
    assets: ["ai5-bridge.mjs", "ai5.js", "ai5.wasm", "font.ttf"],
    assetArguments: {
      emscriptenJsURL: "ai5.js",
      wasmURL: "ai5.wasm",
      fontURL: "font.ttf",
    },
    coreOptions: {textEncoding: parameters.textEncoding},
    gamepadProtocol: "mouse",
    codec: {format: ai5SaveFormat, encode: encodeAi5Save, decode: decodeAi5Save},
  });
}
