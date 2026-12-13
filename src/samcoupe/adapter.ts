import {installCoreAssetFetch} from "../provider/core-asset-fetch.js";
import {createRuntimeAudioObserver} from "../provider/audio-diagnostics.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";
import {sha256} from "@noble/hashes/sha2.js";

import {materializeFileBytes, type AdapterContentSession} from "../provider/content-inputs.js";
import type {MountedRuntimeAdapter, RuntimeProgressReporter} from "../internal-adapter.js";
import {installSamGamepad} from "./input.js";
import {decodeSamDisk, encodeSamDisk, maxDiskBytes, saveFormat} from "./state.js";

type File = {url: string; sha256: string; sizeBytes: number};
type Bios = File & {logicalName: string; virtualPath: string};
export type SamCoupeParameters = {game: File; bios: Bios[]; runtimeBaseUrl: string};
type SamModule = {
  FS: {
    mkdir(path: string): void;
    readFile(path: string): Uint8Array;
    writeFile(path: string, bytes: Uint8Array): void;
  };
  ccall(name: string, result: "number" | null, args: string[], values: unknown[]): number;
};
type SamWindow = Window & {Module?: SamModule; Uint8Array: Uint8ArrayConstructor};
const save = {capture: "IN_GAME", restore: "AUTOMATIC", captureAvailable: false, dataKind: "PROGRESS"} as const;

export async function mountSamCoupe(config: SamCoupeParameters, target: HTMLElement, frameWindow: Window,
  restore: Uint8Array | null, progress: RuntimeProgressReporter, content: AdapterContentOptions,
  failure: (error: Error) => void, signal?: AbortSignal): Promise<MountedRuntimeAdapter> {
  const {bios, game, restoredDisk, extension} = await loadMedia(config, target, frameWindow, restore, progress, content.contentSession, signal);
  const diskPath = `/media/game.${extension}`;
  const writableDisk = extension !== "sbt";
  let checkpointBaseline = new Uint8Array(restoredDisk ?? game);
  let observedDisk = new Uint8Array(checkpointBaseline);
  let observedRevision: string | null = null;
  const {iframe, realm, canvas} = createFrame(target, frameWindow);
  const audioObserver = createRuntimeAudioObserver();
  audioObserver.observeWindow(realm);
  const base = new URL(config.runtimeBaseUrl, frameWindow.document.baseURI);
  const restoreFetch = installCoreAssetFetch(realm, content, new URL("../../", base).href, signal);
  const ByteArray = realm.Uint8Array;
  let stopped = false, startedAt = 0, engineError: Error | null = null;
  let input: ReturnType<typeof installSamGamepad> | null = null;
  const active = () => {
    if (stopped || engineError) {throw engineError ?? new Error("SAMCOUPE_STOPPED");}
    const module = realm.Module;
    if (!module?.FS || !module.ccall) {throw new Error("SAMCOUPE_RUNTIME_UNAVAILABLE");}
    return module;
  };
  const abort = () => {void exit();};
  const exit = async () => {
    if (stopped) {return;}
    stopped = true;
    signal?.removeEventListener("abort", abort);
    input?.dispose();
    audioObserver.dispose();
    restoreFetch();
    iframe.remove();
  };
  signal?.addEventListener("abort", abort, {once: true});
  try {
    const runtimeConfig = {
      canvas,
      arguments: ["-usewebgl", "0", "-voicebox", "0", "-rom", "/Resource/samcoupe.rom"],
      locateFile: (name: string) => new URL(name, base).href,
      preRun: [() => {
        const fs = realm.Module!.FS;
        fs.mkdir("/media");
        fs.writeFile("/Resource/samcoupe.rom", new ByteArray(bios));
        fs.writeFile(diskPath, new ByteArray(restoredDisk ?? game));
      }],
      print: (message: string) => {if (message.includes("Main::Init: Success!")) {startedAt = Date.now();}},
      printErr: (_message: string) => undefined,
      onAbort: () => {engineError = new Error("SAMCOUPE_CORE_ABORTED"); if (!stopped) {failure(engineError);}},
    };
    Object.assign(realm, {Module: runtimeConfig});
    const script = realm.document.createElement("script");
    script.src = new URL("samcoupeweb.js", base).href;
    script.onerror = () => {engineError = new Error("SAMCOUPE_CORE_LOAD_FAILED");};
    realm.document.head.append(script);
    await waitForGameFrame(realm, active, diskPath, () => startedAt > 0 && Date.now() - startedAt >= 500,
      () => engineError, signal);
    canvas.focus();
    input = installSamGamepad(realm, realm, canvas);
  } catch (error) {await exit(); throw error;}

  const availability = () => {
    if (stopped || engineError) {return {available: false, blocker: "NOT_READY", save} as const;}
    if (!writableDisk) {return {available: false, blocker: "UNCHANGED", save} as const;}
    const module = active();
    // SimCoupe clears its dirty bit when the floppy motor stops and flushes
    // sectors. Wait for that flush, then compare the durable disk file.
    if (module.ccall("EMS_IsDiskModified", "number", ["number"], [0])) {
      return {available: false, blocker: "BUSY", save} as const;
    }
    const disk = module.FS.readFile(diskPath);
    if (sameBytes(disk, checkpointBaseline)) {return {available: false, blocker: "UNCHANGED", save} as const;}
    if (!sameBytes(disk, observedDisk)) {
      observedDisk = new Uint8Array(disk);
      observedRevision = Array.from(sha256(disk), value => value.toString(16).padStart(2, "0")).join("");
    }
    return {available: true, blocker: null, revision: observedRevision!, save} as const;
  };
  return {
    canvasLayout: "CORE",
    touchGamepad: {inputWindow: realm, faces: [
      {index: 0, label: "确认", slot: "bottom"}, {index: 1, label: "返回", slot: "right"},
      {index: 2, label: "空格", slot: "left"},
    ]},
    checkpoint: async () => {
      if (!availability().available) {throw new Error("SAMCOUPE_SAVE_UNAVAILABLE");}
      const module = active();
      module.ccall("EMS_FlushDisk", null, ["number"], [0]);
      return {format: saveFormat, bytes: encodeSamDisk(config.game.sha256, module.FS.readFile(diskPath))};
    },
    acknowledgeCheckpoint: async checkpoint => {
      if (checkpoint.format !== saveFormat) {invalid();}
      checkpointBaseline = decodeSamDisk(config.game.sha256, checkpoint.bytes);
      observedDisk = new Uint8Array(checkpointBaseline);
      observedRevision = null;
      active().ccall("EMS_ClearDiskModified", null, ["number"], [0]);
    },
    getCheckpointAvailability: availability,
    getCanvas: () => stopped ? null : canvas,
    getFrameCount: () => null,
    startAudioDiagnostics: () => audioObserver.startSession(),
    pause: async () => {input?.pause(); active().ccall("EMS_SetOption", null, ["string", "number"], ["pause", 1]);},
    resume: async () => {active().ccall("EMS_SetOption", null, ["string", "number"], ["pause", 0]); input?.resume();},
    screenshot: async () => {
      active();
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
      if (!blob?.size) {throw new Error("PLAYER_SCREENSHOT_UNAVAILABLE");}
      return new Blob([await blob.arrayBuffer()], {type: "image/png"});
    },
    setVolume: null,
    exit,
  };
}

function invalid(): never {throw new Error("SAMCOUPE_CONFIG_INVALID");}

function sameBytes(left: Uint8Array, right: Uint8Array) {
  return left.byteLength === right.byteLength && left.every((value, index) => value === right[index]);
}

async function loadMedia(config: SamCoupeParameters, target: HTMLElement, frameWindow: Window,
  restore: Uint8Array | null, progress: RuntimeProgressReporter, contentSession: AdapterContentSession,
  signal?: AbortSignal) {
  if (target.ownerDocument !== frameWindow.document || config.bios.length !== 1 ||
    config.bios[0].logicalName !== "samcoupe.rom" ||
    config.bios[0].virtualPath !== "Resource/samcoupe.rom") {invalid();}
  const extension = /\.(dsk|mgt|sad|sbt)$/iu.exec(new URL(config.game.url, frameWindow.document.baseURI).pathname)?.[1]?.toLowerCase();
  if (!extension || config.game.sizeBytes > maxDiskBytes) {invalid();}
  const restoredDisk = restore ? decodeSamDisk(config.game.sha256, restore) : null;
  const bios = await materializeFileBytes(contentSession, config.bios[0], contentSession.inputPolicy("external"), "FIRMWARE", signal);
  if (bios.byteLength !== 32768) {invalid();}
  const game = await materializeFileBytes(contentSession, config.game, contentSession.inputPolicy("game"), "GAME", signal,
    value => progress({phase: "PROJECT_CONTENT", loadedBytes: value.readyBytes, totalBytes: config.game.sizeBytes}));
  if (!game.byteLength || game.byteLength > maxDiskBytes) {invalid();}
  signal?.throwIfAborted();
  return {bios, game, restoredDisk, extension};
}

function createFrame(target: HTMLElement, frameWindow: Window) {
  const iframe = frameWindow.document.createElement("iframe");
  iframe.style.cssText = "width:100%;height:100%;border:0";
  iframe.setAttribute("allow", "autoplay; gamepad");
  target.replaceChildren(iframe);
  const realm = iframe.contentWindow as SamWindow | null;
  if (!realm) {iframe.remove(); invalid();}
  const canvas = realm.document.createElement("canvas");
  canvas.id = "canvas";
  canvas.width = 512; canvas.height = 192; canvas.tabIndex = 0;
  canvas.style.cssText = "width:100%;height:100%;object-fit:contain;image-rendering:pixelated";
  // SDL creates a WebGL context even with its software renderer. Keep the
  // completed frame readable so the Provider screenshot is not black.
  const getContext = canvas.getContext;
  Object.defineProperty(canvas, "getContext", {
    configurable: true,
    value(type: string, options?: object) {
      const capture = type === "webgl" || type === "webgl2" || type === "experimental-webgl";
      return Reflect.apply(getContext, canvas, [type, capture ? {...options, preserveDrawingBuffer: true} : options]);
    },
  });
  realm.document.body.style.cssText = "margin:0;background:#000;overflow:hidden";
  realm.document.body.append(canvas);
  return {iframe, realm, canvas};
}

async function waitForGameFrame(realm: SamWindow, active: () => SamModule, diskPath: string,
  started: () => boolean, failed: () => Error | null, signal?: AbortSignal) {
  const deadline = Date.now() + 30_000;
  let inserted = false;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    if (failed()) {throw failed();}
    if (started() && !inserted) {
      // The machine ROM and disk are supplied by Launch, never by the core archive.
      const module = active();
      if (module.ccall("EMS_InsertDisk", "number", ["number", "string"], [0, diskPath]) !== 1) {
        throw new Error("SAMCOUPE_DISK_INSERT_FAILED");
      }
      module.ccall("EMS_Boot", null, ["number"], [1]);
      inserted = true;
    }
    if (inserted && active().ccall("EMS_GetFPS", "number", [], []) > 0) {return;}
    await new Promise(resolve => realm.setTimeout(resolve, 50));
  }
  throw new Error("SAMCOUPE_START_TIMEOUT");
}
