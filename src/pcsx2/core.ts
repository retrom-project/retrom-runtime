import {loadCoreModule, type LoadedCoreModule} from "../provider/core-module.js";
import type {RuntimeProgressReporter} from "../internal-adapter.js";
import type {SeekableBlobSource} from "../contract.js";
import type {AssetIndexV1, RuntimeVideoModeV1} from "../provider/module-api.js";
import {abi as contentAbi, contractSha256} from "../content-io/identity.js";
import type {ContentReaderV1} from "../../contracts/content-io/v1/content-io.js";
import type {AdapterContentSession} from "../provider/content-inputs.js";

export type Pcsx2BiosFile = {
  logicalName: string;
  virtualPath: string;
  url: string;
  sha256: string;
  sizeBytes: number;
};

export type Pcsx2TargetOptions = {
  renderer?: "auto" | "webgpu" | "software";
  upscale?: 1 | 2;
  eeCycleRate?: -3 | -2 | -1 | 0;
};

export type Pcsx2Parameters = {
  disc: SeekableBlobSource;
  bios: readonly Pcsx2BiosFile[];
  options: Pcsx2TargetOptions;
  runtimeBaseUrl: string;
  assetIndex?: AssetIndexV1;
};

export type Pcsx2Core = {
  canvas: HTMLCanvasElement;
  checkpoint(): Promise<Uint8Array>;
  frameCount(): number;
  pause(): Promise<void>;
  resume(): Promise<void>;
  screenshot(): Promise<Blob>;
  setVolume(value: number): void;
  setVideoMode(mode: RuntimeVideoModeV1): void;
  stop(): Promise<void>;
};

export type Pcsx2BiosPayload = {
  name: string;
  bytes: Uint8Array;
  rom1?: Uint8Array;
  rom2?: Uint8Array;
  nvm?: Uint8Array;
  mec?: Uint8Array;
};

export type Pcsx2Module = {
  RETROM_PCSX2_ABI: string;
  contentAbi: string;
  contractSha256: string;
  RETROM_PCSX2_CHECKPOINT_MAX_BYTES: number;
  createRetromPcsx2(options: {
    disc: Pick<SeekableBlobSource, "sha256" | "sizeBytes">;
    bios: Pcsx2BiosPayload;
    content: {abi: "content-io-v1"; contractSha256: string; disc: ContentReaderV1};
    options: Pcsx2TargetOptions;
    restorePayload: Uint8Array | null;
    target: HTMLElement;
    onFailure: (error: Error) => void;
    signal?: AbortSignal;
    assets: Readonly<Record<string, string>>;
  }): Promise<unknown>;
};

export type Pcsx2Loader = (
  config: Pcsx2Parameters,
  win: Window,
  signal?: AbortSignal,
  content?: AdapterContentSession,
  report?: RuntimeProgressReporter,
) => Promise<LoadedCoreModule>;

export const loadPcsx2: Pcsx2Loader = async (config, win, signal, session, report) => {
  if (!session || !config.assetIndex) {throw new Error("CONTENT_IO_ABI_MISMATCH");}
  return loadCoreModule({
    content: {contentSession: session, assetIndex: config.assetIndex},
    runtimeBaseURL: config.runtimeBaseUrl,
    assetDirectory: "assets/pcsx2/",
    files: ["pcsx2-wasm.js", "pcsx2-wasm.wasm", "pcsx2-wasm.data", "pcsx2-retrom.mjs"],
    entry: "pcsx2-retrom.mjs",
    registration: "__RETROM_PCSX2_CORE_MODULE_V1__",
    maximum: 128 * 1024 * 1024,
    window: win,
    signal,
    report,
  });
};

export function validPcsx2Module(value: unknown): value is Pcsx2Module {
  if (!value || typeof value !== "object") {return false;}
  const module = value as Partial<Pcsx2Module>;
  return module.RETROM_PCSX2_ABI === "pcsx2-host-v1" &&
    module.contentAbi === contentAbi &&
    module.contractSha256 === contractSha256 &&
    module.RETROM_PCSX2_CHECKPOINT_MAX_BYTES === 268435456 &&
    typeof module.createRetromPcsx2 === "function";
}

export function validPcsx2Core(value: unknown): value is Pcsx2Core {
  if (!value || typeof value !== "object") {return false;}
  const core = value as Partial<Pcsx2Core>;
  return core.canvas?.tagName === "CANVAS" && [
    core.checkpoint, core.frameCount, core.pause, core.resume,
    core.screenshot, core.setVolume, core.setVideoMode, core.stop,
  ].every(method => typeof method === "function");
}
