import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {sharedVnCjkFontAsset} from "../provider/lazy-core-asset.js";
import {loadOptionalTextHook, type TranslationBlobSource} from "../provider/translation-hook.js";
import {decodeCmvsSave, encodeCmvsSave, cmvsSaveFormat} from "./checkpoint.js";

export const cmvsTextEncodings = ["auto", "gbk", "shift-jis", "utf-8"] as const;
export type CmvsTextEncoding = (typeof cmvsTextEncodings)[number];

export const cmvsEngineProfiles = [
  "auto",
  "cmvs-20070119",
  "cmvs-20071117",
  "cmvs-20080719",
  "cmvs-20080903",
  "cmvs-20090815",
  "cmvs-20100314",
  "cmvs-20101211",
  "cmvs-20110525",
  "cmvs-20120309",
  "cmvs-20130131",
  "cmvs-20140217",
  "cmvs-20150405",
  "cmvs-20160201",
  "cmvs-20171114",
  "cmvs-20171129",
  "cmvs-20190305",
  "cmvs-20190405",
  "cmvs-20211006",
  "cmvs-20221105",
  "cvns-20040515",
  "cvns-20040730",
  "cvns-20050216",
  "cvns-20050727",
  "cvns-20090203",
] as const;
export type CmvsEngineProfile = (typeof cmvsEngineProfiles)[number];

export type CmvsParameters = {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  textEncoding: CmvsTextEncoding;
  engineProfile: CmvsEngineProfile;
  translation?: TranslationBlobSource | null;
};

export async function mountCmvs(
  parameters: CmvsParameters,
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
    project: new IndexedProjectContent(content, "CMVS_PROJECT_INDEX_INVALID"),
    abi: "cmvs-host-v1",
    prefix: "CMVS",
    displayName: "CMVS / CVNS",
    assetDirectory: "assets/cmvs/",
    entry: "cmvs.mjs",
    registration: "retromCmvs",
    assets: ["cmvs.mjs", "cmvs-worker.mjs", "cmvs_bg.wasm", "audio-worklet.mjs", "font.ttf"],
    sharedAssets: sharedVnCjkFontAsset,
    assetArguments: {
      wasmURL: "cmvs_bg.wasm",
      workerURL: "cmvs-worker.mjs",
      fontURL: "font.ttf",
      audioWorkletURL: "audio-worklet.mjs",
    },
    coreOptions: {
      textEncoding: parameters.textEncoding,
      engineProfile: parameters.engineProfile,
      ...(textHook ? {textHook} : {}),
    },
    codec: {format: cmvsSaveFormat, encode: encodeCmvsSave, decode: decodeCmvsSave},
  });
}
