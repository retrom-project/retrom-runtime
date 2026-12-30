import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {
  aliceSoftTextEncodings,
  mountAliceSoftCore,
  type AliceSoftTextEncoding,
  type ArchiveProjectParameters,
} from "../alicesoft/archive-core.js";
import {
  createLazyCoreAssetLoader,
  generalMidiSoundfontAssetPath,
  generalMidiSoundfontMaxBytes,
  resolveCoreAssetUrl,
} from "../provider/lazy-core-asset.js";
import {decodeXsystem35Save, encodeXsystem35Save, xsystem35SaveFormat} from "./checkpoint.js";

export const xsystem35TextEncodings = aliceSoftTextEncodings;
export type Xsystem35TextEncoding = AliceSoftTextEncoding;
export type Xsystem35Parameters = ArchiveProjectParameters & {textEncoding: Xsystem35TextEncoding};

const xsystem35MountSpec = {
  abi: "xsystem35-host-v1",
  prefix: "XSYSTEM35",
  displayName: "AliceSoft System 3.x",
  assetDirectory: "assets/xsystem35/",
  entry: "xsystem35-bridge.mjs",
  registration: "retromXsystem35",
  assets: ["xsystem35-bridge.mjs", "xsystem35.js", "xsystem35.wasm", "font.ttf"],
  assetArguments: {
    emscriptenJsURL: "xsystem35.js",
    wasmURL: "xsystem35.wasm",
    fontURL: "font.ttf",
  },
  saveFormat: xsystem35SaveFormat,
  codec: {encode: encodeXsystem35Save, decode: decodeXsystem35Save},
} as const;

export function mountXsystem35(
  parameters: Xsystem35Parameters,
  target: HTMLElement,
  frameWindow: Window,
  restore: Uint8Array | null,
  content: AdapterContentOptions,
  reportExit: RuntimeExitReporter,
) {
  const soundfontLoader = createLazyCoreAssetLoader(
    () => resolveCoreAssetUrl(parameters.runtimeBaseURL, "soundfont.sf2"),
    generalMidiSoundfontAssetPath,
    generalMidiSoundfontMaxBytes,
    content,
  );
  return mountAliceSoftCore(
    xsystem35MountSpec,
    parameters,
    target,
    frameWindow,
    restore,
    content,
    reportExit,
    {
      textEncoding: parameters.textEncoding,
      loadSoundfont: soundfontLoader.load,
    },
    soundfontLoader.abort,
  );
}
