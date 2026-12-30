import {rpgGameSaveFormat} from "../rpgmaker/format.js";
import {RpgGameSaves} from "../rpgmaker/game-saves.js";
import {readRpgSaveFiles, replaceRpgSaveFiles, safeSavePath, type RpgMutableSaveFileSystem} from "../rpgmaker/native-files.js";
import { decodeRpgCheckpoint } from "../checkpoint.js";
import type { MountedRuntimeAdapter, RuntimeExitReporter } from "../internal-adapter.js";

import type {EasyRpgParameters} from "./parameters.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";
import {virtualizeDevicePixelRatio} from "../provider/render-resolution.js";
import {loadOptionalPanCjkFallbackFont, loadOptionalTextHook} from "../provider/translation-hook.js";
import {StartupDeadline, observeStartupErrors} from "../provider/startup-deadline.js";
import {observeStartupNetwork} from "../provider/startup-network.js";
import type {StartupTask, StartupTasks} from "../provider/startup.js";

export type EasyRpgStartup = {
  signal: AbortSignal;
  reportExitRequested: RuntimeExitReporter;
  tasks?: StartupTasks;
  content?: AdapterContentOptions;
};

type EasyState = {
  engine: "RPG2000" | "RPG2003";
  ready: boolean;
  canCheckpoint: boolean;
  frameCount: number;
};

type EasyModule = {
  FS: RpgMutableSaveFileSystem;
  api: {
    runtimeState(): string;
  };
  canvas: HTMLCanvasElement;
  runtimeFileSystemReady?: boolean;
  initApi(): void;
  pauseMainLoop(): void;
  resumeMainLoop(): void;
};

type EasyModuleOptions = {
  game: string;
  noExitRuntime: true;
  onRuntimeExitRequested(): void;
  onRuntimeInitialized(this: Pick<EasyModule, "FS">): void;
  saveFs: undefined;
  locateFile(path: string): string;
  runtimeEngineMode: string;
  runtimeProjectRootUrl: string;
  runtimeRtpRemoteFiles: Array<{ lookupPath: string; path: string; url: string }>;
};

type EasyWindow = Window & {
  createEasyRpgPlayer?: (options: EasyModuleOptions) => Promise<EasyModule>;
};

type RuntimeFileTreeIndex = {
  files: Array<{ path: string; sizeBytes: number; url: string }>;
  schemaVersion: 1;
};

const maximumRtpFiles = 20_000;
const saveRoot = "Save";
const textHookPath = "/retrom-text-hook.rthk";
const fallbackFontPath = "/retrom-font.ttf";

export async function mountEasyRpg(
  config: EasyRpgParameters,
  target: HTMLElement,
  frameWindow: Window,
  restorePayload: Uint8Array | null,
  options: EasyRpgStartup,
) {
  const controller = new AbortController(), signal = AbortSignal.any([options.signal, controller.signal]);
  let rejectFailure: (error: unknown) => void = () => {};
  const failure = new Promise<never>((_resolve, reject) => {rejectFailure = reject;});
  const deadline = new StartupDeadline(frameWindow, signal, error => {rejectFailure(error); controller.abort(error);}, 30_000);
  const cleanupNetwork = observeStartupNetwork(frameWindow, deadline, options.tasks);
  const cleanupErrors = observeStartupErrors(frameWindow, deadline);
  const unsubscribeActivity = deadline.observeActivity(options.content?.startupActivity);
  const abort = () => rejectFailure(signal.reason);
  signal.addEventListener("abort", abort, {once: true});
  // EasyRPG's Emscripten SDL2 window passes SDL_WINDOW_ALLOW_HIGHDPI, scaling the
  // WebGL drawing buffer by devicePixelRatio while initial SDL_GetWindowSize stays
  // in logical pixels; keep DPR at 1 so the viewport fills the full canvas on HiDPI.
  const dprBridge = virtualizeDevicePixelRatio(frameWindow, () => 1);
  let succeeded = false;
  try {
    signal.throwIfAborted();
    const adapter = await Promise.race([failure,
      mountEasyRpgUnchecked(config, target, frameWindow, restorePayload, options.reportExitRequested, signal, deadline, options.content, options.tasks)]);
    succeeded = true;
    return {
      ...adapter,
      exit: async () => {
        try {await adapter.exit();}
        finally {dprBridge.restore();}
      },
    };
  }
  catch (error) {
    controller.abort(error);
    dprBridge.restore();
    target.replaceChildren();
    frameWindow.document.querySelectorAll("script[data-rpg-runtime]").forEach((script) => script.remove());
    throw error;
  } finally {
    unsubscribeActivity?.();
    deadline.stop(); cleanupErrors(); cleanupNetwork(!succeeded);
    signal.removeEventListener("abort", abort);
  }
}

async function loadEasyRpgTranslation(
  config: EasyRpgParameters,
  content: AdapterContentOptions | undefined,
  signal: AbortSignal,
  deadline: StartupDeadline,
  tasks?: StartupTasks,
): Promise<{textHook: Uint8Array | null; fallbackFont: Uint8Array | null}> {
  if (!config.translation) {return {textHook: null, fallbackFont: null};}
  if (!content) {throw new Error("CONTENT_IO_ABI_MISMATCH");}
  const hook = await loadOptionalTextHook(content, config.translation, null, signal);
  if (!hook) {return {textHook: null, fallbackFont: null};}
  const taskState: {current: StartupTask | null} = {current: null};
  try {
    const fallbackFont = await loadOptionalPanCjkFallbackFont(content, hook, config.runtimeBaseUrl, signal, progress => {
      deadline.touch();
      taskState.current ??= tasks?.begin("CORE_ASSETS") ?? null;
      taskState.current?.progress(progress.readyBytes, progress.totalBytes > 0 && progress.readyBytes <= progress.totalBytes ? progress.totalBytes : null);
    });
    taskState.current?.complete();
    return {textHook: hook.binary, fallbackFont};
  } catch (error) {
    taskState.current?.fail();
    throw error;
  }
}

async function mountEasyRpgUnchecked(
  config: EasyRpgParameters,
  target: HTMLElement,
  frameWindow: Window,
  restorePayload: Uint8Array | null,
  reportExitRequested: RuntimeExitReporter,
  signal: AbortSignal,
  deadline: StartupDeadline,
  content?: AdapterContentOptions,
  tasks?: StartupTasks,
) {
  const runtimeWindow = frameWindow as EasyWindow;
  const document = frameWindow.document;
  const canvas = document.createElement("canvas");
  canvas.id = "canvas";
  canvas.tabIndex = 0;
  retainDisplayedWebGLFrame(canvas);
  const status = document.createElement("div");
  status.id = "status";
  target.append(canvas, status);

  const expectedEngine = config.engineMode === "rpg2k" ? "RPG2000" : "RPG2003";
  const [rtpFiles, restored, translation] = await Promise.all([
    loadRtp(config),
    restorePayload ? decodeRpgCheckpoint(restorePayload, expectedEngine) : null,
    loadEasyRpgTranslation(config, content, signal, deadline, tasks),
  ]);
  for (const entry of restored?.entries ?? []) {
    if (entry.store !== "FILESYSTEM" || !safeSavePath(entry.key)) {throw new Error("RPG_GAME_SAVE_INVALID");}
  }
  signal.throwIfAborted();
  const script = await loadScript(document, `${config.runtimeBaseUrl}easyrpg-player.js`, signal);
  deadline.initialize();
  const createPlayer = runtimeWindow.createEasyRpgPlayer;
  if (typeof createPlayer !== "function") {
    script.remove();
    throw new Error("RPG_RUNTIME_ARTIFACT_INVALID");
  }
  let saves: RpgGameSaves | null = null;
  const playerModule = await createPlayer({
    game: config.sessionId,
    noExitRuntime: true,
    onRuntimeInitialized() {
      if (restored) {replaceRpgSaveFiles(this.FS, saveRoot, restored.entries);}
      if (translation.textHook) {this.FS.writeFile(textHookPath, translation.textHook);}
      if (translation.fallbackFont) {this.FS.writeFile(fallbackFontPath, translation.fallbackFont);}
    },
    onRuntimeExitRequested: () => {
      void (async () => {
        if (saves?.availability().available) {reportExitRequested({checkpoint: {...await saves.capture(), format: rpgGameSaveFormat}, screenshot: null});}
        else {reportExitRequested();}
      })().catch(error => {console.error("RPG_GAME_SAVE_FINAL_EXPORT_FAILED", error); reportExitRequested();});
    },
    saveFs: undefined,
    locateFile: (path) => `${config.runtimeBaseUrl}${path}`,
    runtimeEngineMode: config.engineMode,
    runtimeProjectRootUrl: config.projectRootUrl,
    runtimeRtpRemoteFiles: rtpFiles,
  });
  if (signal.aborted) {playerModule.pauseMainLoop(); signal.throwIfAborted();}
  playerModule.initApi();
  await waitForReady(playerModule, expectedEngine, signal, deadline, content?.startupActivity);
  saves = new RpgGameSaves(expectedEngine, () => readRpgSaveFiles(playerModule.FS, saveRoot), restored,
    entry => /^Save\d+\.lsd$/iu.test(entry.key));
  const nativeSaves = saves;

  return {
    touchGamepad: true,
    checkpoint: async () => ({...await nativeSaves.capture(), format: rpgGameSaveFormat}),
    acknowledgeCheckpoint: async checkpoint => {
      if (checkpoint.format !== rpgGameSaveFormat) {throw new Error("RPG_GAME_SAVE_INVALID");}
      await nativeSaves.acknowledge(checkpoint.bytes);
    },
    exit: async () => {
      playerModule.pauseMainLoop();
      script.remove();
      target.replaceChildren();
    },
    getCanvas: () => playerModule.canvas,
    getCheckpointAvailability: () => nativeSaves.availability(),
    getFrameCount: () => readState(playerModule).frameCount,
    pause: async () => {playerModule.pauseMainLoop();},
    resume: async () => {playerModule.resumeMainLoop();},
    screenshot: () => canvasBlob(playerModule.canvas),
    setVolume: null,
  } satisfies MountedRuntimeAdapter;
}

function readState(module: EasyModule): EasyState {
  let parsed: unknown;
  try {parsed = JSON.parse(module.api.runtimeState());}
  catch {throw new Error("RPG_RUNTIME_STATE_UNAVAILABLE");}
  if (!parsed || typeof parsed !== "object") {throw new Error("RPG_RUNTIME_STATE_UNAVAILABLE");}
  const state = parsed as Partial<EasyState>;
  if ((state.engine !== "RPG2000" && state.engine !== "RPG2003") || typeof state.ready !== "boolean" ||
    typeof state.canCheckpoint !== "boolean" || !validInteger(state.frameCount, 0)) {
    throw new Error("RPG_RUNTIME_STATE_UNAVAILABLE");
  }
  return state as EasyState;
}

function validInteger(value: unknown, minimum = -2_147_483_648) {
  return Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= 2_147_483_647;
}

async function waitForReady(
  module: EasyModule,
  expectedEngine: EasyState["engine"],
  signal: AbortSignal,
  deadline?: StartupDeadline,
  activity?: import("../provider/startup-watchdog.js").StartupActivity,
) {
  if (module.runtimeFileSystemReady !== true) {
    throw new Error("RPG_RUNTIME_FILESYSTEM_NOT_READY");
  }
  let idleElapsedMs = 0;
  let lastTick = performance.now();
  let engineMismatch = false;
  while (idleElapsedMs < 30_000) {
    signal.throwIfAborted();
    const state = startupState(module);
    if (state && (state.ready || state.frameCount > 0)) {
      engineMismatch = state.engine !== expectedEngine;
      if (!engineMismatch) {return;}
      if (state.ready) {throw new Error("RPG_ENGINE_PROFILE_MISMATCH");}
    }
    await new Promise<void>((resolve) => window.setTimeout(resolve, 50));
    const now = performance.now();
    if (deadline?.activeTransfers || deadline?.isNetworkWaiting || activity?.busy) {idleElapsedMs = 0;}
    else {idleElapsedMs += Math.max(0, now - lastTick);}
    lastTick = now;
  }
  throw new Error(engineMismatch ? "RPG_ENGINE_PROFILE_MISMATCH" : "RPG_RUNTIME_TIMEOUT");
}

function startupState(module: EasyModule) {
  try {return readState(module);}
  catch (error) {
    if (error instanceof Error && error.message === "RPG_RUNTIME_STATE_UNAVAILABLE") {return null;}
    throw error;
  }
}

async function loadRtp(config: EasyRpgParameters) {
  const source = config.rtpSource;
  if (!source) {return [];}
  const index = await fetchRtpIndex(source.indexUrl);
  const base = new URL(source.indexUrl, window.location.href);
  const seen = new Set<string>();
  return index.files.map((file) => {
    const lookupPath = easyRpgLookupPath(file.path);
    if (seen.has(lookupPath)) {throw new Error("RPG_RUNTIME_PACK_INVALID");}
    seen.add(lookupPath);
    return { lookupPath, path: file.path, url: new URL(file.url, base).href };
  });
}

async function fetchRtpIndex(url: string): Promise<RuntimeFileTreeIndex> {
  let value: unknown;
  try {
    const response = await fetch(url, { credentials: "same-origin", cache: "default", redirect: "error" });
    if (!response.ok || response.url !== new URL(url, window.location.href).href) {throw new Error("response");}
    value = await response.json();
  } catch {throw new Error("RPG_RUNTIME_PACK_UNAVAILABLE");}
  if (!validRtpIndex(value)) {throw new Error("RPG_RUNTIME_PACK_INVALID");}
  return value;
}

function validRtpIndex(value: unknown): value is RuntimeFileTreeIndex {
  if (!isRecord(value) || !exactKeys(value, ["files", "schemaVersion"]) || value.schemaVersion !== 1 ||
    !Array.isArray(value.files) || value.files.length < 1 || value.files.length > maximumRtpFiles) {return false;}
  const paths = new Set<string>();
  for (const file of value.files) {
    if (!isRecord(file) || !exactKeys(file, ["path", "sizeBytes", "url"]) || !safePath(file.path) ||
      !validUrl(file.url) || !Number.isSafeInteger(file.sizeBytes) || Number(file.sizeBytes) < 1) {return false;}
    const identity = file.path.normalize("NFKC").toLowerCase();
    if (paths.has(identity)) {return false;}
    paths.add(identity);
  }
  return true;
}

function easyRpgLookupPath(path: string) {
  const segments = path.split("/").map((part) => part.normalize("NFKC").toLowerCase());
  const filename = segments.at(-1) ?? "";
  const extension = filename.lastIndexOf(".");
  const stem = extension > 0 ? filename.slice(0, extension) : filename;
  if (segments.length === 1) {
    segments[0] = stem === "exfont" ? stem : filename;
  } else if (!filename.endsWith(".ini") && !filename.endsWith(".po")) {
    segments[segments.length - 1] = stem;
  }
  return segments.join("/");
}

function safePath(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512 && !value.startsWith("/") &&
    !value.includes("\\") && value.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

function validUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 1 || value.length > 2048) {return false;}
  try {
    const parsed = new URL(value, window.location.href);
    return parsed.origin === window.location.origin && (parsed.protocol === "http:" || parsed.protocol === "https:");
  } catch {return false;}
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: string[]) {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function loadScript(document: Document, url: string, signal: AbortSignal) {
  return new Promise<HTMLScriptElement>((resolve, reject) => {
    const script = document.createElement("script");
    script.dataset.rpgRuntime = "easyrpg";
    script.src = url;
    script.async = true;
    const abort = () => {script.remove(); reject(signal.reason);};
    signal.addEventListener("abort", abort, {once: true});
    script.addEventListener("load", () => {signal.removeEventListener("abort", abort); resolve(script);}, { once: true });
    script.addEventListener("error", () => {
      script.remove();
      signal.removeEventListener("abort", abort);
      reject(new Error("RPG_RUNTIME_ARTIFACT_UNAVAILABLE"));
    }, { once: true });
    document.head.append(script);
  });
}

async function canvasBlob(canvas: HTMLCanvasElement) {
  const deadline = performance.now() + 10_000;
  while (performance.now() < deadline) {
    const blob = await encodeCanvas(canvas);
    if (await visibleEncodedFrame(canvas, blob)) {return blob;}
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("PLAYER_SCREENSHOT_UNAVAILABLE");
}

function encodeCanvas(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => {
    if (blob?.size) {resolve(blob);} else {reject(new Error("PLAYER_SCREENSHOT_UNAVAILABLE"));}
  }, "image/png"));
}

async function visibleEncodedFrame(canvas: HTMLCanvasElement, blob: Blob) {
  const frameWindow = canvas.ownerDocument.defaultView;
  if (!frameWindow?.createImageBitmap) {throw new Error("PLAYER_SCREENSHOT_UNAVAILABLE");}
  const bitmap = await frameWindow.createImageBitmap(blob);
  const width = Math.min(bitmap.width, 160);
  const height = Math.min(bitmap.height, Math.max(1, Math.round(bitmap.height * width / bitmap.width)));
  const probe = canvas.ownerDocument.createElement("canvas");
  probe.width = width;
  probe.height = height;
  const context = probe.getContext("2d", { willReadFrequently: true });
  if (!context) {bitmap.close(); throw new Error("PLAYER_SCREENSHOT_UNAVAILABLE");}
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const pixels = context.getImageData(0, 0, width, height).data;
  let visible = 0;
  const minimum = Math.max(16, Math.floor(width * height / 200));
  for (let offset = 0; offset < pixels.length; offset += 4) {
    if (Math.max(pixels[offset], pixels[offset + 1], pixels[offset + 2]) >= 16) {
      visible += 1;
      if (visible >= minimum) {return true;}
    }
  }
  return false;
}

function retainDisplayedWebGLFrame(canvas: HTMLCanvasElement) {
  const getContext = canvas.getContext;
  Object.defineProperty(canvas, "getContext", {
    configurable: true,
    value(contextId: string, options?: unknown) {
      const webGL = contextId === "webgl" || contextId === "webgl2" || contextId === "experimental-webgl";
      const attributes = options && typeof options === "object" ? options : {};
      const effectiveOptions = webGL ? { ...attributes, preserveDrawingBuffer: true } : options;
      return Reflect.apply(getContext, canvas, [contextId, effectiveOptions]);
    },
  });
}
