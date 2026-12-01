import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {decodeYurisSave, encodeYurisSave, yurisSaveFormat} from "./checkpoint.js";

export const yurisTextEncodings = ["auto", "big5", "cp1252", "cp949", "gbk", "original", "tunnel", "utf8"] as const;
export type YurisTextEncoding = (typeof yurisTextEncodings)[number];

export type YurisParameters = {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  textEncoding: YurisTextEncoding;
};

export function mountYuris(
  parameters: YurisParameters,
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
    project: new IndexedProjectContent(content, "YURIS_PROJECT_INDEX_INVALID"),
    abi: "yuris-host-v1",
    prefix: "YURIS",
    displayName: "YU-RIS",
    assetDirectory: "assets/yuris/",
    entry: "yuris.mjs",
    registration: "retromYuris",
    assets: ["yuris.mjs", "yuris-worker.mjs", "yuris_bg.wasm", "audio-worklet.mjs", "font.ttf"],
    assetArguments: {
      wasmURL: "yuris_bg.wasm",
      workerURL: "yuris-worker.mjs",
      fontURL: "font.ttf",
      audioWorkletURL: "audio-worklet.mjs",
    },
    coreOptions: {textEncoding: parameters.textEncoding},
    codec: {format: yurisSaveFormat, encode: encodeYurisSave, decode: decodeYurisSave},
  });
}
