import {canvasScreenshot} from "../provider/canvas-screenshot.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {CheckpointAvailability, RuntimeCheckpoint} from "../contract.js";
import type {MountedRuntimeAdapter, RuntimeExitReporter, RuntimeProgressReporter} from "../internal-adapter.js";
import {installPhoneTouchControls} from "../provider/phone-touch-controls.js";
import {VmrpAudio} from "./audio.js";
import {fetchVmrpBundle, loadVmrpCore, vmrpBaseSystemFiles, vmrpHeapKb, withCString, type ModuleLoader, type VmrpCore, type VmrpHostCallbacks, type VmrpParameters} from "./core.js";
import {createVmrpDialogs, decodeUcs2Be, encodeUcs2Be, MR_DIALOG_EVENT, type DialogBridge} from "./dialogs.js";
import {createVmrpInputState, installVmrpGamepad, keyboardAction, MR_KEY_PRESS, MR_KEY_RELEASE, MR_MOUSE_DOWN, MR_MOUSE_MOVE, MR_MOUSE_UP, vmrpKeyCodes} from "./input.js";
import {createVmrpMenus, MR_MENU_RETURN, MR_MENU_SELECT, type MenuBridge} from "./menus.js";
import {vmrpNativeSaves, vmrpSaveSnapshotTracker} from "./native-saves.js";
import {decodeSave} from "./save.js";
import {VmrpWorkerClient} from "./worker-client.js";

type Backend = {
  sendEvent(code: number, p0: number, p1: number): void;
  setEditText(encoded: Uint8Array): void;
  availability(): CheckpointAvailability;
  capture(): Promise<RuntimeCheckpoint>;
  acknowledge(checkpoint: RuntimeCheckpoint): void;
  pause(): void;
  resume(): void;
  shutdown(): void;
};

export async function mountVmrp(
  config: VmrpParameters,
  target: HTMLElement,
  frameWindow: Window,
  restorePayload: Uint8Array | null,
  reportProgress: RuntimeProgressReporter,
  reportExitRequested: RuntimeExitReporter,
  reportFailure: (error: Error) => void,
  signal?: AbortSignal,
  loader?: ModuleLoader,
  content?: AdapterContentOptions & {touchGamepadEnabled?: boolean},
): Promise<MountedRuntimeAdapter> {
  if (target.ownerDocument !== frameWindow.document) {throw new Error("VMRP_RUNTIME_CONFIG_INVALID");}
  if (restorePayload) {decodeSave(restorePayload, config.game.sha256);}
  const audio = new VmrpAudio(frameWindow);
  const canvas = frameWindow.document.createElement("canvas");
  canvas.width = 240; canvas.height = 320; canvas.tabIndex = 0;
  canvas.setAttribute("aria-label", "vmrp game");
  canvas.style.cssText = "display:block;width:100%;height:100%;max-width:100%;max-height:100%;object-fit:contain;";
  const ctx = canvas.getContext("2d", {alpha: false});
  if (!ctx) {throw new Error("VMRP_CANVAS_UNAVAILABLE");}

  let stopped = false, paused = false, suppressed = false, exitReported = false, frames = 0;
  let backend: Backend | null = null;
  let dialogs: DialogBridge | null = null;
  let menus: MenuBridge | null = null;

  const paintFrame = (w: number, h: number, pixels: Uint8Array) => {
    if (stopped) {return;}
    if (canvas.width !== w) {canvas.width = w;}
    if (canvas.height !== h) {canvas.height = h;}
    const img = ctx.createImageData(w, h);
    img.data.set(pixels);
    ctx.putImageData(img, 0, 0);
    frames++;
  };

  const inputState = createVmrpInputState((action, pressed) => {
    if (stopped || paused || exitReported) {return;}
    if (menus?.isOpen()) {
      if (pressed) {menus.handleAction(action);}
      return;
    }
    backend?.sendEvent(pressed ? MR_KEY_PRESS : MR_KEY_RELEASE, vmrpKeyCodes[action], 0);
  });

  const handleExit = () => {
    if (!exitReported && !stopped) {
      exitReported = true;
      inputState.releaseAll();
      reportExitRequested();
    }
  };
  const handleFatal = (code: string) => {
    if (stopped) {return;}
    void exit();
    reportFailure(new Error(code || "VMRP_EXECUTION_FAILED"));
  };

  const touch = installPhoneTouchControls(target, frameWindow, inputState.replace, () => canvas.focus({preventScroll: true}),
    {enabled: content?.touchGamepadEnabled});
  const stage = touch?.target ?? target;
  stage.style.position = stage.style.position || "relative";
  if (touch) {stage.style.display = "flex"; stage.style.alignItems = "center"; stage.style.justifyContent = "center";}
  stage.append(canvas);

  const inputActive = () => !stopped && !paused && !suppressed && !exitReported && !(dialogs?.isOpen());
  const gamepad = installVmrpGamepad(frameWindow, actions => inputState.replace("gamepad", actions), inputActive);
  const syncControls = () => {
    const enabled = inputActive();
    touch?.setEnabled(enabled);
    if (enabled) {gamepad.resume();} else {gamepad.pause(); inputState.releaseAll();}
  };

  dialogs = createVmrpDialogs(stage, (keyCode, text) => {
    if (!backend || stopped) {return;}
    if (text !== null) {backend.setEditText(encodeUcs2Be(text));}
    backend.sendEvent(MR_DIALOG_EVENT, keyCode, 0);
  }, () => syncControls());

  menus = createVmrpMenus(stage, (index) => {
    if (!backend || stopped) {return;}
    backend.sendEvent(MR_MENU_SELECT, index, 0);
  }, () => {
    if (!backend || stopped) {return;}
    backend.sendEvent(MR_MENU_RETURN, 0, 0);
  }, () => {
    inputState.releaseAll();
    syncControls();
  });

  const useWorker = !loader && typeof Worker === "function";
  let pointerDown = false;
  const canvasCoords = (e: PointerEvent): [number, number] => {
    const rect = canvas.getBoundingClientRect();
    const x = rect.width > 0 ? Math.floor(((e.clientX - rect.left) / rect.width) * canvas.width) : 0;
    const y = rect.height > 0 ? Math.floor(((e.clientY - rect.top) / rect.height) * canvas.height) : 0;
    return [Math.max(0, Math.min(canvas.width - 1, x)), Math.max(0, Math.min(canvas.height - 1, y))];
  };
  const onPointerDown = (e: PointerEvent) => {
    if (!inputActive() || e.button !== 0) {return;}
    audio.unlock(); canvas.focus({preventScroll: true}); pointerDown = true;
    const [x, y] = canvasCoords(e); backend?.sendEvent(MR_MOUSE_DOWN, x, y);
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!pointerDown || !inputActive()) {return;}
    const [x, y] = canvasCoords(e); backend?.sendEvent(MR_MOUSE_MOVE, x, y);
  };
  const onPointerUp = (e: PointerEvent) => {
    if (!pointerDown) {return;}
    pointerDown = false;
    const [x, y] = canvasCoords(e); backend?.sendEvent(MR_MOUSE_UP, x, y);
  };
  const onKey = (e: KeyboardEvent) => {
    if (!inputActive()) {return;}
    if (menus?.isOpen() && e.code === "Escape") {
      if (e.type === "keydown") {e.preventDefault(); backend?.sendEvent(MR_MENU_RETURN, 0, 0);}
      return;
    }
    const action = keyboardAction(e.code);
    if (!action) {return;}
    audio.unlock(); e.preventDefault();
    inputState.set("keyboard", action, e.type === "keydown");
  };
  const onBlur = () => {pointerDown = false; inputState.releaseAll();};

  const exit = async () => {
    if (stopped) {return;}
    stopped = true;
    inputState.releaseAll();
    gamepad.dispose();
    touch?.dispose();
    dialogs?.dispose();
    menus?.dispose();
    canvas.removeEventListener("pointerdown", onPointerDown);
    frameWindow.removeEventListener("pointermove", onPointerMove);
    frameWindow.removeEventListener("pointerup", onPointerUp);
    frameWindow.removeEventListener("keydown", onKey);
    frameWindow.removeEventListener("keyup", onKey);
    frameWindow.removeEventListener("blur", onBlur);
    canvas.remove();
    try {backend?.shutdown();} finally {backend = null; await audio.dispose();}
  };

  try {
    backend = useWorker
      ? await startWorkerBackend(config, restorePayload, reportProgress, signal, content, audio, dialogs, menus, paintFrame, handleExit, handleFatal)
      : await startDirectBackend(config, frameWindow, restorePayload, reportProgress, signal, loader, content, audio, dialogs, menus, paintFrame, handleExit, handleFatal);
    canvas.addEventListener("pointerdown", onPointerDown);
    frameWindow.addEventListener("pointermove", onPointerMove);
    frameWindow.addEventListener("pointerup", onPointerUp);
    frameWindow.addEventListener("keydown", onKey);
    frameWindow.addEventListener("keyup", onKey);
    frameWindow.addEventListener("blur", onBlur);
    syncControls();
    canvas.focus({preventScroll: true});
  } catch (error) {
    await exit();
    throw error;
  }

  const requireActive = () => {if (stopped || !backend) {throw new Error("VMRP_RUNTIME_STOPPED");}};
  return {
    ...(touch ? {canvasLayout: "CORE" as const} : {}),
    getTouchGamepad: () => stopped ? null : (touch?.control ?? null),
    exit,
    getCanvas: () => stopped ? null : canvas,
    getFrameCount: () => frames,
    getCheckpointAvailability: (): CheckpointAvailability => stopped || exitReported || !backend
      ? {available: false, blocker: "NOT_READY"} : backend.availability(),
    checkpoint: async (): Promise<RuntimeCheckpoint> => {requireActive(); return backend!.capture();},
    acknowledgeCheckpoint: async (checkpoint) => {requireActive(); backend!.acknowledge(checkpoint);},
    pause: async () => {
      requireActive();
      if (paused) {return;}
      paused = true;
      backend!.pause();
      syncControls();
      await audio.pause();
    },
    resume: async () => {
      requireActive();
      if (!paused) {return;}
      paused = false;
      syncControls();
      await audio.resume();
      if (!exitReported) {backend!.resume();}
    },
    setInputFilter: async (policy) => {suppressed = policy?.suppressInput === true; syncControls();},
    screenshot: () => canvasScreenshot(canvas, requireActive),
    setVolume: (value) => audio.setVolume(value),
  };
}

async function startWorkerBackend(
  config: VmrpParameters,
  restorePayload: Uint8Array | null,
  reportProgress: RuntimeProgressReporter,
  signal: AbortSignal | undefined,
  content: AdapterContentOptions | undefined,
  audio: VmrpAudio,
  dialogs: DialogBridge,
  menus: MenuBridge,
  paintFrame: (w: number, h: number, pixels: Uint8Array) => void,
  onExit: () => void,
  onFatal: (code: string) => void,
): Promise<Backend> {
  const {assetBytes, mrpBytes} = await fetchVmrpBundle(config, reportProgress, signal, content?.contentSession);
  const tracker = vmrpSaveSnapshotTracker(config.game.sha256, restorePayload);
  const client = new VmrpWorkerClient({
    onFrame: paintFrame,
    onSaves: files => tracker.update(files),
    onSoundPlay: (type, data, loop) => {audio.play(type, data, loop);},
    onSoundStop: type => {audio.stop(type);},
    onDialogOpen: (t, b, k, ed, max) => {dialogs.open(t, b, k, ed, max);},
    onDialogRefresh: (t, b, k) => {dialogs.refresh(t, b, k);},
    onDialogClose: () => {dialogs.close();},
    onMenuCreate: (h, t, n) => {menus.create(t, n, h);},
    onMenuSetItem: (h, t, i) => {menus.setItem(h, t, i);},
    onMenuShow: h => {menus.show(h);},
    onMenuRelease: h => {menus.release(h);},
    onMenuRefresh: h => {menus.refresh(h);},
    onExit,
    onFatal,
  });
  try {
    await client.init({
      mjsBytes: assetBytes[0].slice(), wasmBytes: assetBytes[1].slice(), cfunctionBytes: assetBytes[2].slice(),
      gb12Bytes: assetBytes[3].slice(), gb12v2Bytes: assetBytes[4].slice(), gb16Bytes: assetBytes[5].slice(),
      netpayBytes: assetBytes[6].slice(), flaengineBytes: assetBytes[7].slice(), brwcoreBytes: assetBytes[8].slice(),
      mrpBytes: mrpBytes.slice(),
      restoredFiles: tracker.restoredFiles.map(([k, v]) => [k, v.slice()] as const),
      heapKb: vmrpHeapKb(config.memoryProfile),
    }, signal);
  } catch (err) {client.terminate(); throw err;}
  return {
    sendEvent: (c, p0, p1) => client.sendEvent(c, p0, p1),
    setEditText: encoded => client.setEditText(encoded),
    availability: () => tracker.availability(),
    capture: async () => {await client.flushSaves(); return tracker.capture();},
    acknowledge: cp => tracker.acknowledge(cp),
    pause: () => client.pause(),
    resume: () => client.resume(),
    shutdown: () => client.terminate(),
  };
}

async function startDirectBackend(
  config: VmrpParameters,
  frameWindow: Window,
  restorePayload: Uint8Array | null,
  reportProgress: RuntimeProgressReporter,
  signal: AbortSignal | undefined,
  loader: ModuleLoader | undefined,
  content: AdapterContentOptions | undefined,
  audio: VmrpAudio,
  dialogs: DialogBridge,
  menus: MenuBridge,
  paintFrame: (w: number, h: number, pixels: Uint8Array) => void,
  onExit: () => void,
  onFatal: (code: string) => void,
): Promise<Backend> {
  let core: VmrpCore | null = null;
  let stopped = false, paused = false, lastSeq = 0, timerId = 0, timerRemaining = 0, timerDeadline = 0, rafId = 0;
  const clearVmTimer = () => {if (timerId) {frameWindow.clearTimeout(timerId); timerId = 0;} timerDeadline = 0;};
  const renderIfDirty = () => {
    if (!core || stopped) {return;}
    const seq = core._retrom_frame_seq();
    if (seq === lastSeq) {return;}
    const w = core._retrom_width(), h = core._retrom_height(), ptr = core._retrom_pixels();
    if (w < 1 || w > 640 || h < 1 || h > 640 || ptr < 1 || ptr + w * h * 4 > core.HEAPU8.byteLength) {throw new Error("VMRP_FRAME_INVALID");}
    paintFrame(w, h, core.HEAPU8.subarray(ptr, ptr + w * h * 4));
    lastSeq = seq;
  };
  const scheduleVmTimer = (ms: number) => {
    clearVmTimer();
    const delay = Math.max(0, ms | 0);
    if (paused) {timerRemaining = delay; return;}
    timerRemaining = 0; timerDeadline = performance.now() + delay;
    timerId = frameWindow.setTimeout(() => {
      timerId = 0; timerDeadline = 0;
      if (!stopped && !paused && core) {core._retrom_timer_fire(); renderIfDirty();}
    }, delay);
  };
  const callbacks: VmrpHostCallbacks = {
    timerStart: ms => {if (!stopped) {scheduleVmTimer(ms);}},
    timerStop: () => {clearVmTimer(); timerRemaining = 0;},
    onExit: () => {clearVmTimer(); onExit();},
    onFatal: ptr => {clearVmTimer(); onFatal(core ? core.UTF8ToString(ptr) : "VMRP_EXECUTION_FAILED");},
    playSound: (type, ptr, len, loop) => !core || stopped || len <= 0 || ptr < 1 || ptr + len > core.HEAPU8.byteLength ? 0 : audio.play(type, core.HEAPU8.slice(ptr, ptr + len), loop !== 0),
    stopSound: type => audio.stop(type),
    startShake: () => 0, stopShake: () => 0,
    dialogCreate: (t, b, k) => core ? dialogs.open(decodeUcs2Be(core.HEAPU8, t), decodeUcs2Be(core.HEAPU8, b), k, false, 0) : -1,
    dialogRelease: () => dialogs.close(),
    dialogRefresh: (_h, t, b, k) => core ? dialogs.refresh(decodeUcs2Be(core.HEAPU8, t), decodeUcs2Be(core.HEAPU8, b), k) : 0,
    textCreate: (t, b, k) => core ? dialogs.open(decodeUcs2Be(core.HEAPU8, t), decodeUcs2Be(core.HEAPU8, b), k, false, 0) : -1,
    textRelease: () => dialogs.close(),
    textRefresh: (_h, t, b) => core ? dialogs.refresh(decodeUcs2Be(core.HEAPU8, t), decodeUcs2Be(core.HEAPU8, b), -1) : 0,
    editCreate: (t, b, _et, max) => core ? dialogs.open(decodeUcs2Be(core.HEAPU8, t), decodeUcs2Be(core.HEAPU8, b), 1, true, max) : -1,
    editRelease: () => dialogs.close(),
    menuCreate: (t, n) => core ? menus.create(decodeUcs2Be(core.HEAPU8, t), n) : -1,
    menuSetItem: (h, t, i) => core ? menus.setItem(h, decodeUcs2Be(core.HEAPU8, t), i) : -1,
    menuShow: h => menus.show(h),
    menuRelease: h => menus.release(h),
    menuRefresh: h => menus.refresh(h),
  };
  const loaded = await loadVmrpCore(config, callbacks, reportProgress, signal, loader, content?.contentSession);
  core = loaded.core;
  const saves = vmrpNativeSaves(core.FS, config.game.sha256, vmrpBaseSystemFiles, restorePayload);
  saves.importBeforeStart();
  core._retrom_set_heap_kb?.(vmrpHeapKb(config.memoryProfile));
  const rc = withCString(core, "game.mrp", p1 => withCString(core!, "start.mr", p2 => core!._retrom_init(p1, p2)));
  if (rc !== 0) {core._retrom_shutdown(); throw new Error("VMRP_START_FAILED");}
  renderIfDirty();
  const pump = () => {if (!stopped) {renderIfDirty(); rafId = frameWindow.requestAnimationFrame(pump);}};
  rafId = frameWindow.requestAnimationFrame(pump);
  return {
    sendEvent: (c, p0, p1) => {if (!stopped && !paused && core) {core._retrom_event(c, p0, p1); renderIfDirty();}},
    setEditText: encoded => {
      if (!core || stopped) {return;}
      const ptr = core._malloc(Math.max(2, encoded.byteLength));
      if (ptr) {core.HEAPU8.set(encoded, ptr); core._retrom_set_edit_text(ptr, encoded.byteLength); core._free(ptr);}
    },
    availability: () => saves.availability(),
    capture: async () => saves.capture(),
    acknowledge: cp => saves.acknowledge(cp),
    pause: () => {
      paused = true;
      if (timerId && timerDeadline > 0) {timerRemaining = Math.max(0, Math.round(timerDeadline - performance.now())); clearVmTimer();}
    },
    resume: () => {paused = false; if (timerRemaining > 0 && !stopped) {scheduleVmTimer(timerRemaining);}},
    shutdown: () => {
      stopped = true; clearVmTimer();
      if (rafId) {frameWindow.cancelAnimationFrame(rafId); rafId = 0;}
      try {core?._retrom_shutdown();} finally {core = null;}
    },
  };
}
