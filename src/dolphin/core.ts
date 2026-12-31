import {loadCoreModule, type LoadedCoreModule} from "../provider/core-module.js";
import type {RuntimeProgressReporter} from "../internal-adapter.js";
import type {SeekableBlobSource} from "../contract.js";
import type {AssetIndexV1, RuntimeVideoModeV1} from "../provider/module-api.js";
import {abi as contentAbi, contractSha256} from "../content-io/identity.js";
import type {ContentReaderV1} from "../../contracts/content-io/v1/content-io.js";
import type {AdapterContentSession} from "../provider/content-inputs.js";

export const dolphinWiiControllers = [
  "wiimote-nunchuk", "wiimote", "wiimote-sideways", "classic", "wiimote-motionplus", "wiimote-motionplus-nunchuk", "wiimote-nunchuk-motion",
] as const;

export type DolphinWiiController = (typeof dolphinWiiControllers)[number];

export type DolphinTargetOptions = {
  renderer?: "auto" | "webgpu" | "software";
  system?: "gamecube" | "wii";
  wiiController?: DolphinWiiController;
};

export function parseDolphinOptions(
  targetId: string,
  raw: Readonly<Record<string, unknown>>,
): DolphinTargetOptions | null {
  const options: DolphinTargetOptions = {};
  if (raw.renderer === "auto" || raw.renderer === "webgpu" || raw.renderer === "software") {
    options.renderer = raw.renderer;
  } else if (raw.renderer !== undefined) {return null;}
  if (targetId === "dolphin-wii") {
    options.system = "wii";
    if (typeof raw.wiiController === "string" &&
        (dolphinWiiControllers as readonly string[]).includes(raw.wiiController)) {
      options.wiiController = raw.wiiController as DolphinWiiController;
    } else if (raw.wiiController !== undefined) {return null;}
  }
  return options;
}

export type DolphinParameters = {
  disc: SeekableBlobSource;
  options: DolphinTargetOptions;
  runtimeBaseUrl: string;
  assetIndex?: AssetIndexV1;
};

export type DolphinCore = {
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

export type DolphinModule = {
  RETROM_DOLPHIN_ABI: string;
  contentAbi: string;
  contractSha256: string;
  RETROM_DOLPHIN_CHECKPOINT_MAX_BYTES: number;
  createRetromDolphin(options: {
    disc: Pick<SeekableBlobSource, "sha256" | "sizeBytes">;
    content: {abi: "content-io-v1"; contractSha256: string; disc: ContentReaderV1};
    options: DolphinTargetOptions;
    restorePayload: Uint8Array | null;
    target: HTMLElement;
    onFailure: (error: Error) => void;
    signal?: AbortSignal;
    assets: Readonly<Record<string, string>>;
  }): Promise<unknown>;
};

export type DolphinLoader = (
  config: DolphinParameters,
  win: Window,
  signal?: AbortSignal,
  content?: AdapterContentSession,
  report?: RuntimeProgressReporter,
) => Promise<LoadedCoreModule>;

export const loadDolphin: DolphinLoader = async (config, win, signal, session, report) => {
  if (!session || !config.assetIndex) {throw new Error("CONTENT_IO_ABI_MISMATCH");}
  return loadCoreModule({
    content: {contentSession: session, assetIndex: config.assetIndex},
    runtimeBaseURL: config.runtimeBaseUrl,
    assetDirectory: "assets/dolphin/",
    files: [
      "dolphin-core-upstream.js",
      "dolphin-core-upstream.wasm",
      "dolphin-worker.mjs",
      "dolphin-audio-worklet.mjs",
      "dolphin-retrom.mjs",
    ],
    entry: "dolphin-retrom.mjs",
    registration: "__RETROM_DOLPHIN_CORE_MODULE_V1__",
    maximum: 128 * 1024 * 1024,
    window: win,
    signal,
    report,
  });
};

export function validDolphinModule(value: unknown): value is DolphinModule {
  if (!value || typeof value !== "object") {return false;}
  const module = value as Partial<DolphinModule>;
  return module.RETROM_DOLPHIN_ABI === "dolphin-host-v1" &&
    module.contentAbi === contentAbi &&
    module.contractSha256 === contractSha256 &&
    module.RETROM_DOLPHIN_CHECKPOINT_MAX_BYTES === 268435456 &&
    typeof module.createRetromDolphin === "function";
}

export function validDolphinCore(value: unknown): value is DolphinCore {
  if (!value || typeof value !== "object") {return false;}
  const core = value as Partial<DolphinCore>;
  return core.canvas?.tagName === "CANVAS" && [
    core.checkpoint, core.frameCount, core.pause, core.resume,
    core.screenshot, core.setVolume, core.setVideoMode, core.stop,
  ].every(method => typeof method === "function");
}
