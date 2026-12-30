import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeExitReporter} from "../internal-adapter.js";
import {fileSaveCodec, type FileSaveSnapshot} from "../provider/file-save-codec.js";
import {mountFileSaveCore} from "../provider/file-save-core.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {sharedVnCjkFontAsset} from "../provider/lazy-core-asset.js";
import {loadOptionalTextHook, type TranslationBlobSource} from "../provider/translation-hook.js";

export const aliceSoftTextEncodings = ["auto", "gbk", "sjis"] as const;
export type AliceSoftTextEncoding = (typeof aliceSoftTextEncodings)[number];

export type ArchiveProjectParameters = {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  translation?: TranslationBlobSource | null;
};

export type AliceSoftCodecSpec<Format extends string> = {
  format: Format;
  maximum: number;
  invalid: string;
  noSave: string;
  progress: (path: string, size: number) => boolean;
};

export function createAliceSoftSaveCodec<Format extends string>(spec: AliceSoftCodecSpec<Format>) {
  const codec = fileSaveCodec({
    format: spec.format,
    maximum: spec.maximum,
    decodedMaximum: 64 * 1024 * 1024,
    deletions: false,
    invalid: spec.invalid,
    noSave: spec.noSave,
    progress: spec.progress,
  });
  return {
    encode: codec.encode,
    decode: (bytes: Uint8Array, identity: string) =>
      codec.decode(bytes, identity) as FileSaveSnapshot & {format: Format},
  };
}

export type AliceSoftMountSpec<Format extends string> = {
  abi: string;
  prefix: string;
  displayName: string;
  assetDirectory: string;
  entry: string;
  registration: string;
  assets: readonly string[];
  assetArguments: Readonly<Record<string, string>>;
  saveFormat: string;
  codec: {
    encode: (snapshot: FileSaveSnapshot, identity: string) => Uint8Array;
    decode: (bytes: Uint8Array, identity: string) => FileSaveSnapshot & {format: Format};
  };
};

export async function mountAliceSoftCore<Format extends string>(
  spec: AliceSoftMountSpec<Format>,
  parameters: ArchiveProjectParameters,
  target: HTMLElement,
  frameWindow: Window,
  restore: Uint8Array | null,
  content: AdapterContentOptions,
  reportExit: RuntimeExitReporter,
  coreOptions: Readonly<Record<string, unknown>> = {},
  onDispose?: () => void,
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
    project: new IndexedProjectContent(content, `${spec.prefix}_PROJECT_INDEX_INVALID`),
    abi: spec.abi,
    prefix: spec.prefix,
    displayName: spec.displayName,
    assetDirectory: spec.assetDirectory,
    entry: spec.entry,
    registration: spec.registration,
    assets: [...spec.assets],
    sharedAssets: sharedVnCjkFontAsset,
    onDispose,
    assetArguments: spec.assetArguments,
    coreOptions: {...coreOptions, ...(textHook ? {textHook} : {})},
    gamepadProtocol: "mouse",
    codec: {format: spec.saveFormat, encode: spec.codec.encode, decode: spec.codec.decode},
  });
}
