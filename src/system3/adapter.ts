import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountAliceSoftCore, type ArchiveProjectParameters} from "../alicesoft/archive-core.js";
import {decodeSystem3Save, encodeSystem3Save, system3SaveFormat} from "./checkpoint.js";

export type System3Parameters = ArchiveProjectParameters;

const system3MountSpec = {
  abi: "system3-host-v1",
  prefix: "SYSTEM3",
  displayName: "AliceSoft System 1-3",
  assetDirectory: "assets/system3/",
  entry: "system3-bridge.mjs",
  registration: "retromSystem3",
  assets: ["system3-bridge.mjs", "system3.js", "system3.wasm", "font.ttf"],
  assetArguments: {
    emscriptenJsURL: "system3.js",
    wasmURL: "system3.wasm",
    fontURL: "font.ttf",
  },
  saveFormat: system3SaveFormat,
  codec: {encode: encodeSystem3Save, decode: decodeSystem3Save},
} as const;

export function mountSystem3(
  parameters: System3Parameters,
  target: HTMLElement,
  frameWindow: Window,
  restore: Uint8Array | null,
  content: AdapterContentOptions,
  reportExit: RuntimeExitReporter,
) {
  return mountAliceSoftCore(system3MountSpec, parameters, target, frameWindow, restore, content, reportExit);
}
