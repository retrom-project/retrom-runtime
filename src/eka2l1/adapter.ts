import {canvasScreenshot} from "../provider/canvas-screenshot.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {RuntimeRenderResolutionV1, RuntimeVideoModeV1} from "../provider/module-api.js";
import {installPhoneTouchControls} from "../provider/phone-touch-controls.js";
import type {MountedRuntimeAdapter, RuntimeExitReporter, RuntimeProgressReporter} from "../internal-adapter.js";
import {Eka2l1Audio} from "./audio.js";
import {loadEka2l1Core, type Eka2l1BinaryPayload, type Eka2l1CoreEvent, type Eka2l1ModuleLoader, type Eka2l1Parameters, type LoadedEka2l1} from "./core.js";
import {installEka2l1DisplayController} from "./display.js";
import {mountFirmwareContentFiles, type MountedFirmwareContent} from "./firmware-content.js";
import {createEka2l1InputState, gamepadActions, installGamepadPoller, keyboardAction} from "./input.js";
import {eka2l1NativeSaves, type Eka2l1FS} from "./native-saves.js";

const STREAM_CHUNK_BYTES = 4 * 1024 * 1024;

async function writePayloadToFS(
  fs: Eka2l1FS,
  path: string,
  payload: Eka2l1BinaryPayload,
  signal?: AbortSignal,
): Promise<void> {
  if (payload instanceof Uint8Array) {
    fs.writeFile(path, payload);
    return;
  }
  const total = payload.size;
  if (total === 0) {
    fs.writeFile(path, new Uint8Array(0));
    return;
  }
  for (let offset = 0; offset < total; offset += STREAM_CHUNK_BYTES) {
    signal?.throwIfAborted();
    const end = Math.min(total, offset + STREAM_CHUNK_BYTES);
    const buf = await payload.slice(offset, end).arrayBuffer();
    fs.writeFile(path, new Uint8Array(buf), {flags: offset === 0 ? "w" : "a"});
  }
}
import {extractRuntimeSisPackages, parseAppEntries, selectInstalledGameUid, type Eka2l1AppEntry} from "./runtime-packs.js";

async function installOptionalRuntimePacks(
  core: Awaited<ReturnType<typeof loadEka2l1Core>>["core"],
  sendCommand: Awaited<ReturnType<typeof loadEka2l1Core>>["sendCommand"],
  runtimePacks: readonly {logicalName: string; bytes: Uint8Array}[],
  signal?: AbortSignal,
): Promise<Eka2l1AppEntry[]> {
  const sisList = extractRuntimeSisPackages(runtimePacks);
  let apps: Eka2l1AppEntry[] = [];
  for (let i = 0; i < sisList.length; i++) {
    signal?.throwIfAborted();
    const rtPath = `/inbox/runtime_${i}.sis`;
    core.FS.writeFile(rtPath, sisList[i].bytes);
    try {
      const res = await sendCommand(
        () => Number(core.ccall("eka2l1_web_install_package", "number", ["string", "number"], [rtPath, 0])),
        `install_runtime_${i}`,
        120000,
        signal,
      );
      apps = parseAppEntries(res);
    } catch {
      // Non-fatal: e.g. base PIPS already built into ROM or non-upgradable stub; continue installing remaining libraries.
    }
  }
  return apps;
}

function waitForEvent(
  onEvent: (fn: (event: Eka2l1CoreEvent) => void) => () => void,
  type: string,
  frameWindow: Window,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Eka2l1CoreEvent> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {reject(new Error("EKA2L1_ABORTED")); return;}
    let unsub: (() => void) | null = null;
    const cleanup = () => {
      frameWindow.clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      unsub?.();
      unsub = null;
    };
    const onAbort = () => {cleanup(); reject(new Error("EKA2L1_ABORTED"));};
    const timer = frameWindow.setTimeout(() => {cleanup(); reject(new Error(`EKA2L1_EVENT_TIMEOUT:${type}`));}, timeoutMs);
    signal?.addEventListener("abort", onAbort, {once: true});
    unsub = onEvent(event => {
      if (event.type === type) {cleanup(); resolve(event);}
      else if (event.type === "error" && type === "ready") {
        cleanup();
        reject(new Error(typeof event.payload.message === "string" ? event.payload.message : "EKA2L1_INIT_FAILED"));
      }
    });
  });
}

function attachCanvasPointer(
  canvas: HTMLCanvasElement,
  getDims: () => {width: number; height: number},
  isActive: () => boolean,
  sendTouch: (id: number, x: number, y: number, action: number) => void,
  onUnlock: () => void,
): () => void {
  let down = false;
  const mapPoint = (e: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    const {width, height} = getDims();
    const sx = width / Math.max(1, rect.width);
    const sy = height / Math.max(1, rect.height);
    return {
      x: Math.max(0, Math.min(width - 1, Math.round((e.clientX - rect.left) * sx))),
      y: Math.max(0, Math.min(height - 1, Math.round((e.clientY - rect.top) * sy))),
    };
  };
  const onDown = (e: PointerEvent) => {
    if (!isActive()) {return;}
    onUnlock();
    canvas.focus();
    down = true;
    try {canvas.setPointerCapture(e.pointerId);} catch { /* ignore */ }
    const pt = mapPoint(e);
    sendTouch(0, pt.x, pt.y, 0);
  };
  const onMove = (e: PointerEvent) => {
    if (!down || !isActive()) {return;}
    const pt = mapPoint(e);
    sendTouch(0, pt.x, pt.y, 1);
  };
  const onUp = (e: PointerEvent) => {
    if (!down) {return;}
    down = false;
    const pt = mapPoint(e);
    sendTouch(0, pt.x, pt.y, 2);
  };
  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointercancel", onUp);
  return () => {
    canvas.removeEventListener("pointerdown", onDown);
    canvas.removeEventListener("pointermove", onMove);
    canvas.removeEventListener("pointerup", onUp);
    canvas.removeEventListener("pointercancel", onUp);
  };
}

function initialScreenSize(profile: Eka2l1Parameters["deviceProfile"], rotation: Eka2l1Parameters["rotation"]): [number, number] {
  const baseW = profile === "s60v5" ? 360 : 240;
  const baseH = profile === "s60v5" ? 640 : 320;
  return rotation % 180 === 0 ? [baseW, baseH] : [baseH, baseW];
}

function readLogicalDims(core: LoadedEka2l1["core"], fallbackW: number, fallbackH: number) {
  return {
    width: core._eka2l1_web_screen_width() || fallbackW,
    height: core._eka2l1_web_screen_height() || fallbackH,
  };
}

async function installGamePackage(
  core: Awaited<ReturnType<typeof loadEka2l1Core>>["core"],
  sendCommand: Awaited<ReturnType<typeof loadEka2l1Core>>["sendCommand"],
  gameExtension: "sis" | "sisx" | "ngage",
  gameBytes: Uint8Array,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const gamePath = `/inbox/game.${gameExtension}`;
  core.FS.writeFile(gamePath, gameBytes);
  return gameExtension === "ngage"
    ? sendCommand(() => Number(core.ccall("eka2l1_web_install_ngage_card", "number", ["string"], [gamePath])), "install_ngage", 120000, signal)
    : sendCommand(() => Number(core.ccall("eka2l1_web_install_package", "number", ["string", "number"], [gamePath, 1])), "install_package", 120000, signal);
}

async function stageLegacyFirmwarePaths(
  loaded: LoadedEka2l1,
  signal?: AbortSignal,
): Promise<{romPath: string; rpkgPath: string}> {
  if (!loaded.romBytes) {throw new Error("EKA2L1_BIOS_MISSING");}
  const romPath = "/inbox/symbian.rom";
  const rpkgPath = loaded.rpkgBytes ? "/inbox/symbian.rpkg" : "";
  try {
    await writePayloadToFS(loaded.core.FS, romPath, loaded.romBytes, signal);
    if (loaded.rpkgBytes) {await writePayloadToFS(loaded.core.FS, rpkgPath, loaded.rpkgBytes, signal);}
  } finally {
    await loaded.releaseFirmware();
  }
  return {romPath, rpkgPath};
}

export async function mountEka2l1(
  config: Eka2l1Parameters,
  target: HTMLElement,
  frameWindow: Window,
  restorePayload: Uint8Array | null,
  reportProgress: RuntimeProgressReporter,
  reportExitRequested: RuntimeExitReporter,
  reportFailure: (error: Error) => void,
  signal?: AbortSignal,
  loader?: Eka2l1ModuleLoader,
  content?: AdapterContentOptions & {renderResolution?: RuntimeRenderResolutionV1; touchGamepadEnabled?: boolean},
): Promise<MountedRuntimeAdapter> {
  if (target.ownerDocument !== frameWindow.document) {throw new Error("EKA2L1_RUNTIME_CONFIG_INVALID");}
  signal?.throwIfAborted();

  let stopped = false;
  let paused = false;
  let exitReported = false;
  const isTouchProfile = config.deviceProfile === "s60v5";
  let [screenWidth, screenHeight] = initialScreenSize(config.deviceProfile, config.rotation);

  const canvas = frameWindow.document.createElement("canvas");
  canvas.id = "canvas";
  canvas.width = screenWidth;
  canvas.height = screenHeight;
  canvas.tabIndex = 0;
  canvas.setAttribute("aria-label", "Symbian S60 game");

  let inputState: ReturnType<typeof createEka2l1InputState> | null = null;
  const phoneTouch = isTouchProfile ? null : installPhoneTouchControls(
    target,
    frameWindow,
    (source, actions) => inputState?.replace(source, actions),
    () => canvas.focus(),
    {enabled: content?.touchGamepadEnabled},
  );
  const hostContainer = phoneTouch ? phoneTouch.target : target;
  hostContainer.append(canvas);

  let loaded: Awaited<ReturnType<typeof loadEka2l1Core>> | null = null;
  let coreInitialized = false;
  let firmwareContent: MountedFirmwareContent | null = null;
  let audio: Eka2l1Audio | null = null;
  let display: ReturnType<typeof installEka2l1DisplayController> | null = null;
  let gamepad: ReturnType<typeof installGamepadPoller> | null = null;
  let unsubEvents: (() => void) | null = null;
  let unsubPointer: (() => void) | null = null;

  const requireActive = () => {if (stopped) {throw new Error("EKA2L1_RUNTIME_STOPPED");}};
  const unlockAudio = () => {if (!paused && !stopped) {audio?.unlock();}};

  const onKeyDown = (e: KeyboardEvent) => {
    if (paused || stopped) {return;}
    const action = keyboardAction(e.code);
    if (!action) {return;}
    e.preventDefault();
    unlockAudio();
    inputState?.set("keyboard", action, true);
  };
  const onKeyUp = (e: KeyboardEvent) => {
    const action = keyboardAction(e.code);
    if (!action) {return;}
    e.preventDefault();
    inputState?.set("keyboard", action, false);
  };
  const onBlur = () => {inputState?.releaseAll();};

  const exit = async () => {
    if (stopped) {return;}
    inputState?.releaseAll();
    stopped = true;
    display?.dispose();
    display = null;
    gamepad?.dispose();
    phoneTouch?.dispose();
    unsubPointer?.();
    frameWindow.removeEventListener("keydown", onKeyDown);
    frameWindow.removeEventListener("keyup", onKeyUp);
    frameWindow.removeEventListener("blur", onBlur);
    if (audio) {await audio.dispose(); audio = null;}
    const mountedContent = firmwareContent;
    firmwareContent = null;
    mountedContent?.close();
    if (loaded) {
      const current = loaded;
      loaded = null;
      if (coreInitialized) {
        coreInitialized = false;
        const shutdownWait = waitForEvent(current.onEvent, "shutdown", frameWindow, 2000).catch(() => undefined);
        try {current.core._eka2l1_web_shutdown();} catch { /* ignore */ }
        await shutdownWait;
      }
      unsubEvents?.();
      await mountedContent?.dispose();
      await current.dispose();
    } else if (mountedContent) {
      await mountedContent.dispose();
    }
    canvas.remove();
  };

  try {
    loaded = await loadEka2l1Core(config, frameWindow, canvas, reportProgress, signal, loader, content?.contentSession);
    const {core, sendCommand, onEvent, gameBytes, gameExtension, romBytes, romReader, rpkgBytes, rofsReader, runtimePacks} = loaded;

    // Register WasmFS ContentFile mounts BEFORE spawning worker threads so on-demand SYM.ROM and
    // ROFS ZIP never duplicate into WasmFS MemoryBackend and remain valid across reboots.
    firmwareContent = mountFirmwareContentFiles({
      core,
      romBytes,
      romReader,
      rpkgBytes,
      rofsReader,
      onFailure: err => {if (!stopped) {reportFailure(err);}},
    });

    const readyPromise = waitForEvent(onEvent, "ready", frameWindow, 30000, signal);
    if (!core._eka2l1_web_init()) {throw new Error("EKA2L1_INIT_FAILED");}
    coreInitialized = true;
    await readyPromise;
    signal?.throwIfAborted();

    core.FS.mkdirTree("/inbox");
    const {romPath, rpkgPath} = firmwareContent
      ? firmwareContent
      : await stageLegacyFirmwarePaths(loaded, signal);
    await sendCommand(() => Number(core.ccall("eka2l1_web_install_rom", "number", ["string", "string"], [romPath, rpkgPath])), "install_rom", 120000, signal);
    const bootResult = await sendCommand(() => Number(core.ccall("eka2l1_web_boot_device", "number", ["number", "string"], [0, "ekalynx"])), "boot_device", 60000, signal);
    const firmwareCode = typeof bootResult.firmwareCode === "string" ? bootResult.firmwareCode : undefined;

    const preGameApps = await installOptionalRuntimePacks(core, sendCommand, runtimePacks, signal);
    const gameInstallRes = await installGamePackage(core, sendCommand, gameExtension, gameBytes, signal);
    const targetAppUid = selectInstalledGameUid(preGameApps, parseAppEntries(gameInstallRes));

    const writeSeq = typeof core._eka2l1_web_fs_write_seq === "function"
      ? () => core._eka2l1_web_fs_write_seq!()
      : undefined;
    const saves = eka2l1NativeSaves(core.FS, config.game.sha256, restorePayload, {firmwareCode, writeSeq});
    saves.importBeforeStart();

    unsubEvents = onEvent(event => {
      if (stopped) {return;}
      if (event.type === "screen-mode") {
        const w = Number(event.payload.width), h = Number(event.payload.height);
        if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
          screenWidth = w;
          screenHeight = h;
          display?.setLogicalScreenSize(w, h);
        }
      } else if (event.type === "app-exited" && !exitReported) {
        const exitType = Number(event.payload.exitType ?? -1);
        if (exitType === 0) {
          exitReported = true;
          const finalCheckpoint = saves.captureIfChanged();
          reportExitRequested(finalCheckpoint ? {checkpoint: finalCheckpoint, screenshot: null} : undefined);
        }
      } else if (event.type === "error") {
        const msg = typeof event.payload.message === "string" ? event.payload.message : "EKA2L1_RUNTIME_ERROR";
        reportFailure(new Error(msg));
      }
    });

    if (config.rotation !== 0) {
      core._eka2l1_web_set_rotation(config.rotation);
    }

    const initialDims = readLogicalDims(core, screenWidth, screenHeight);
    display = installEka2l1DisplayController({
      frameWindow,
      container: hostContainer,
      canvas,
      initialLogicalWidth: initialDims.width,
      initialLogicalHeight: initialDims.height,
      initialRenderResolution: content?.renderResolution,
      fitToContainer: Boolean(phoneTouch),
      onVideoMode: modeCode => core._eka2l1_web_set_video_mode(modeCode),
      onSurfaceSize: (width, height) => core._eka2l1_web_set_render_surface_size(width, height),
    });

    inputState = createEka2l1InputState((code, pressed) => {
      if (!loaded) {return;}
      if (pressed && (stopped || paused)) {return;}
      core._eka2l1_web_key(code, pressed ? 1 : 0);
    });
    audio = new Eka2l1Audio(frameWindow, core);

    await sendCommand(() => Number(core.ccall("eka2l1_web_launch_app", "number", ["number"], [targetAppUid])), "launch_app", 60000, signal);
    signal?.throwIfAborted();

    frameWindow.addEventListener("keydown", onKeyDown);
    frameWindow.addEventListener("keyup", onKeyUp);
    frameWindow.addEventListener("blur", onBlur);
    unsubPointer = attachCanvasPointer(
      canvas,
      () => readLogicalDims(core, screenWidth, screenHeight),
      () => !stopped && !paused,
      (id, x, y, action) => core._eka2l1_web_touch(id, x, y, action),
      unlockAudio,
    );
    gamepad = installGamepadPoller(
      frameWindow,
      () => frameWindow.navigator.getGamepads?.() ?? [],
      pad => {
        const actions = gamepadActions(pad);
        if (actions.size > 0) {unlockAudio();}
        inputState?.replace("gamepad", actions);
      },
      () => !stopped && !paused,
    );
    gamepad.resume();
    phoneTouch?.setEnabled(true);
    canvas.focus();
    unlockAudio();

    return {
      ...(phoneTouch ? {canvasLayout: "CORE" as const} : {}),
      getTouchGamepad: () => stopped ? null : (phoneTouch?.control ?? null),
      exit,
      getCanvas: () => (stopped ? null : canvas),
      getDisplayAspectRatio: () => {
        const w = core._eka2l1_web_screen_width() || screenWidth;
        const h = core._eka2l1_web_screen_height() || screenHeight;
        return w > 0 && h > 0 ? w / h : 240 / 320;
      },
      getFrameCount: () => (stopped ? 0 : core._eka2l1_web_frame_count() >>> 0),
      getCheckpointAvailability: () => (stopped ? {available: false, blocker: "NOT_READY"} : saves.availability()),
      checkpoint: async request => {
        requireActive();
        if (request?.intent === "CAPTURE") {throw new Error("EKA2L1_SAVE_UNAVAILABLE");}
        return saves.capture();
      },
      acknowledgeCheckpoint: async checkpoint => {
        requireActive();
        saves.acknowledge(checkpoint);
      },
      pause: async () => {
        requireActive();
        inputState?.releaseAll();
        paused = true;
        gamepad?.pause();
        phoneTouch?.setEnabled(false);
        core._eka2l1_web_set_paused(1);
        await audio?.pause();
      },
      resume: async () => {
        requireActive();
        if (!paused) {return;}
        paused = false;
        core._eka2l1_web_set_paused(0);
        await audio?.resume();
        gamepad?.resume();
        phoneTouch?.setEnabled(true);
      },
      screenshot: () => canvasScreenshot(canvas, requireActive),
      setVideoMode: async (mode: RuntimeVideoModeV1) => {
        requireActive();
        display?.setVideoMode(mode);
      },
      setRenderResolution: async (mode: RuntimeRenderResolutionV1) => {
        requireActive();
        display?.setRenderResolution(mode);
      },
      setVolume: value => audio?.setVolume(value),
    };
  } catch (err) {
    await exit();
    throw err;
  }
}
