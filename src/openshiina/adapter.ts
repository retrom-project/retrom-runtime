import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {decodeOpenShiinaSave, encodeOpenShiinaSave, openshiinaSaveFormat} from "./checkpoint.js";

export const openshiinaTextEncodings = ["auto", "big5", "cp932", "gbk", "utf8"] as const;
export type OpenShiinaTextEncoding = (typeof openshiinaTextEncodings)[number];

export type OpenShiinaParameters = {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  textEncoding: OpenShiinaTextEncoding;
};

export const openshiinaBrowserAssets = [
  "openshiina.mjs",
  "openshiina-worker.mjs",
  "openshiina.wasm",
  "audio-worklet.mjs",
  "font.ttf",
] as const;

export function mountOpenShiina(
  parameters: OpenShiinaParameters,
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
    project: new IndexedProjectContent(content, "OPENSHIINA_PROJECT_INDEX_INVALID"),
    abi: "openshiina-host-v1",
    prefix: "OPENSHIINA",
    displayName: "ShiinaRio (OpenShiina)",
    assetDirectory: "assets/openshiina/",
    entry: "openshiina.mjs",
    registration: "retromOpenShiina",
    assets: [...openshiinaBrowserAssets],
    assetArguments: {
      wasmURL: "openshiina.wasm",
      workerURL: "openshiina-worker.mjs",
      audioWorkletURL: "audio-worklet.mjs",
      fontURL: "font.ttf",
    },
    coreOptions: {textEncoding: parameters.textEncoding},
    gamepadProtocol: "pointer",
    codec: {format: openshiinaSaveFormat, encode: encodeOpenShiinaSave, decode: decodeOpenShiinaSave},
  });
}
