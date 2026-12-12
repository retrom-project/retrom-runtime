import {canvasScreenshot} from "../provider/canvas-screenshot.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {CheckpointAvailability, RuntimeCheckpoint} from "../contract.js";
import type {MountedRuntimeAdapter, RuntimeExitReporter, RuntimeProgressReporter} from "../internal-adapter.js";
import {VmrpAudio} from "./audio.js";
import {loadVmrpCore, vmrpBaseSystemFiles, withCString, type ModuleLoader, type VmrpCore, type VmrpHostCallbacks, type VmrpParameters} from "./core.js";
import {createVmrpDialogs, decodeUcs2Be, encodeUcs2Be, MR_DIALOG_EVENT, type DialogBridge} from "./dialogs.js";
import {createVmrpInputState, installVmrpGamepad, keyboardAction, MR_KEY_PRESS, MR_KEY_RELEASE, MR_MOUSE_DOWN, MR_MOUSE_MOVE, MR_MOUSE_UP, vmrpKeyCodes} from "./input.js";
import {vmrpNativeSaves} from "./native-saves.js";
import {decodeSave} from "./save.js";
import {installPhoneTouchControls} from "../provider/phone-touch-controls.js";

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
  content?: AdapterContentOptions,
): Promise<MountedRuntimeAdapter> {
  if (target.ownerDocument !== frameWindow.document) {throw new Error("VMRP_RUNTIME_CONFIG_INVALID");}
  if (restorePayload) {decodeSave(restorePayload, config.game.sha256);}
  const audio = new VmrpAudio(frameWindow);
  let core: VmrpCore | null = null;
  let dialogs: DialogBridge | null = null;
  let stopped = false, paused = false, suppressed = false, exitReported = false;
  let frames = 0, lastSeq = 0;
  let timerId = 0, timerRemaining = 0, timerDeadline = 0;
  let rafId = 0;

  const clearVmTimer = () => {
    if (timerId) {frameWindow.clearTimeout(timerId); timerId = 0;}
    timerDeadline = 0;
  };
  const scheduleVmTimer = (ms: number) => {
    clearVmTimer();
    const delay = Math.max(0, ms | 0);
    if (paused) {timerRemaining = delay; return;}
    timerRemaining = 0;
    timerDeadline = performance.now() + delay;
    timerId = frameWindow.setTimeout(() => {
      timerId = 0; timerDeadline = 0;
      if (!stopped && !paused && !exitReported && core) {
        core._retrom_timer_fire();
        renderIfDirty();
      }
    }, delay);
  };

  const canvas = frameWindow.document.createElement("canvas");
  canvas.width = 240; canvas.height = 320; canvas.tabIndex = 0;
  canvas.setAttribute("aria-label", "vmrp game");
  canvas.style.cssText = "display:block;width:100%;height:100%;max-width:100%;max-height:100%;object-fit:contain;";
  const ctx = canvas.getContext("2d", {alpha: false});
  if (!ctx) {throw new Error("VMRP_CANVAS_UNAVAILABLE");}

  const renderIfDirty = () => {
    if (!core || stopped) {return;}
    const seq = core._retrom_frame_seq();
    if (seq === lastSeq) {return;}
    const w = core._retrom_width(), h = core._retrom_height(), ptr = core._retrom_pixels();
    if (w < 1 || w > 640 || h < 1 || h > 640 || ptr < 1 || ptr + w * h * 4 > core.HEAPU8.byteLength) {
      throw new Error("VMRP_FRAME_INVALID");
    }
    if (canvas.width !== w) {canvas.width = w;}
    if (canvas.height !== h) {canvas.height = h;}
    const img = ctx.createImageData(w, h);
    img.data.set(core.HEAPU8.subarray(ptr, ptr + w * h * 4));
    ctx.putImageData(img, 0, 0);
    lastSeq = seq;
    frames++;
  };

  const sendEvent = (code: number, p0: number, p1: number) => {
    if (stopped || paused || exitReported || !core) {return;}
    core._retrom_event(code, p0, p1);
    renderIfDirty();
  };

  const inputState = createVmrpInputState((action, pressed) => {
    sendEvent(pressed ? MR_KEY_PRESS : MR_KEY_RELEASE, vmrpKeyCodes[action], 0);
  });

  const callbacks: VmrpHostCallbacks = {
    timerStart: (ms) => {if (!stopped && !exitReported) {scheduleVmTimer(ms);}},
    timerStop: () => {clearVmTimer(); timerRemaining = 0;},
    onExit: () => {
      if (!exitReported && !stopped) {
        exitReported = true;
        clearVmTimer();
        inputState.releaseAll();
        reportExitRequested();
      }
    },
    onFatal: (ptr) => {
      if (stopped) {return;}
      const code = core ? core.UTF8ToString(ptr) : "VMRP_EXECUTION_FAILED";
      void exit();
      reportFailure(new Error(code || "VMRP_EXECUTION_FAILED"));
    },
    playSound: (type, ptr, len, loop) => {
      if (!core || stopped || len <= 0 || ptr < 1 || ptr + len > core.HEAPU8.byteLength) {return 0;}
      return audio.play(type, core.HEAPU8.slice(ptr, ptr + len), loop !== 0);
    },
    stopSound: (type) => audio.stop(type),
    startShake: () => 0,
    stopShake: () => 0,
    dialogCreate: (t, b, k) => core && dialogs ? dialogs.open(decodeUcs2Be(core.HEAPU8, t), decodeUcs2Be(core.HEAPU8, b), k, false, 0) : -1,
    dialogRelease: () => dialogs ? dialogs.close() : 0,
    dialogRefresh: (_h, t, b, k) => core && dialogs ? dialogs.refresh(decodeUcs2Be(core.HEAPU8, t), decodeUcs2Be(core.HEAPU8, b), k) : 0,
    textCreate: (t, b, k) => core && dialogs ? dialogs.open(decodeUcs2Be(core.HEAPU8, t), decodeUcs2Be(core.HEAPU8, b), k, false, 0) : -1,
    textRelease: () => dialogs ? dialogs.close() : 0,
    textRefresh: (_h, t, b) => core && dialogs ? dialogs.refresh(decodeUcs2Be(core.HEAPU8, t), decodeUcs2Be(core.HEAPU8, b), -1) : 0,
    editCreate: (t, b, _et, max) => core && dialogs ? dialogs.open(decodeUcs2Be(core.HEAPU8, t), decodeUcs2Be(core.HEAPU8, b), 1, true, max) : -1,
    editRelease: () => dialogs ? dialogs.close() : 0,
  };

  const loaded = await loadVmrpCore(config, callbacks, reportProgress, signal, loader, content?.contentSession);
  core = loaded.core;
  const saves = vmrpNativeSaves(core.FS, config.game.sha256, vmrpBaseSystemFiles, restorePayload);

  const touch = installPhoneTouchControls(target, frameWindow, inputState.replace, () => canvas.focus({preventScroll: true}));
  const stage = touch?.target ?? target;
  stage.style.position = stage.style.position || "relative";
  if (touch) {
    stage.style.display = "flex";
    stage.style.alignItems = "center";
    stage.style.justifyContent = "center";
  }
  stage.append(canvas);

  const inputActive = () => !stopped && !paused && !suppressed && !exitReported && !(dialogs?.isOpen());
  const syncControls = () => {
    const enabled = inputActive();
    touch?.setEnabled(enabled);
    if (enabled) {gamepad.resume();} else {gamepad.pause(); inputState.releaseAll();}
  };
  dialogs = createVmrpDialogs(stage, (keyCode, text) => {
    if (!core || stopped) {return;}
    if (text !== null) {
      const encoded = encodeUcs2Be(text);
      const ptr = core._malloc(Math.max(2, encoded.byteLength));
      if (ptr) {
        core.HEAPU8.set(encoded, ptr);
        core._retrom_set_edit_text(ptr, encoded.byteLength);
        core._free(ptr);
      }
    }
    sendEvent(MR_DIALOG_EVENT, keyCode, 0);
  }, () => syncControls());

  const gamepad = installVmrpGamepad(frameWindow, actions => inputState.replace("gamepad", actions), inputActive);

  let pointerDown = false;
  const canvasCoords = (event: PointerEvent): [number, number] => {
    const rect = canvas.getBoundingClientRect();
    const x = rect.width > 0 ? Math.floor(((event.clientX - rect.left) / rect.width) * canvas.width) : 0;
    const y = rect.height > 0 ? Math.floor(((event.clientY - rect.top) / rect.height) * canvas.height) : 0;
    return [Math.max(0, Math.min(canvas.width - 1, x)), Math.max(0, Math.min(canvas.height - 1, y))];
  };
  const onPointerDown = (e: PointerEvent) => {
    if (!inputActive() || e.button !== 0) {return;}
    audio.unlock(); canvas.focus({preventScroll: true});
    pointerDown = true;
    const [x, y] = canvasCoords(e);
    sendEvent(MR_MOUSE_DOWN, x, y);
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!pointerDown || !inputActive()) {return;}
    const [x, y] = canvasCoords(e);
    sendEvent(MR_MOUSE_MOVE, x, y);
  };
  const onPointerUp = (e: PointerEvent) => {
    if (!pointerDown) {return;}
    pointerDown = false;
    const [x, y] = canvasCoords(e);
    sendEvent(MR_MOUSE_UP, x, y);
  };
  const onKey = (e: KeyboardEvent) => {
    if (!inputActive()) {return;}
    const action = keyboardAction(e.code);
    if (!action) {return;}
    audio.unlock();
    e.preventDefault();
    inputState.set("keyboard", action, e.type === "keydown");
  };
  const onBlur = () => {pointerDown = false; inputState.releaseAll();};

  const exit = async () => {
    if (stopped) {return;}
    stopped = true;
    clearVmTimer();
    if (rafId) {frameWindow.cancelAnimationFrame(rafId); rafId = 0;}
    inputState.releaseAll();
    gamepad.dispose();
    touch?.dispose();
    dialogs?.dispose();
    canvas.removeEventListener("pointerdown", onPointerDown);
    frameWindow.removeEventListener("pointermove", onPointerMove);
    frameWindow.removeEventListener("pointerup", onPointerUp);
    frameWindow.removeEventListener("keydown", onKey);
    frameWindow.removeEventListener("keyup", onKey);
    frameWindow.removeEventListener("blur", onBlur);
    canvas.remove();
    try {core?._retrom_shutdown();} finally {core = null; await audio.dispose();}
  };

  try {
    signal?.throwIfAborted();
    saves.importBeforeStart();
    const rc = withCString(core, "game.mrp", p1 => withCString(core!, "start.mr", p2 => core!._retrom_init(p1, p2)));
    if (rc !== 0) {throw new Error("VMRP_START_FAILED");}
    renderIfDirty();
    canvas.addEventListener("pointerdown", onPointerDown);
    frameWindow.addEventListener("pointermove", onPointerMove);
    frameWindow.addEventListener("pointerup", onPointerUp);
    frameWindow.addEventListener("keydown", onKey);
    frameWindow.addEventListener("keyup", onKey);
    frameWindow.addEventListener("blur", onBlur);
    syncControls();
    canvas.focus({preventScroll: true});
    const pumpRender = () => {
      if (stopped) {return;}
      renderIfDirty();
      rafId = frameWindow.requestAnimationFrame(pumpRender);
    };
    rafId = frameWindow.requestAnimationFrame(pumpRender);
  } catch (error) {
    await exit();
    throw error;
  }

  const requireActive = () => {if (stopped || !core) {throw new Error("VMRP_RUNTIME_STOPPED");}};
  return {
    ...(touch ? {canvasLayout: "CORE" as const} : {}),
    exit,
    getCanvas: () => stopped ? null : canvas,
    getFrameCount: () => frames,
    getCheckpointAvailability: (): CheckpointAvailability => stopped || exitReported
      ? {available: false, blocker: "NOT_READY"} : saves.availability(),
    checkpoint: async (): Promise<RuntimeCheckpoint> => {requireActive(); return saves.capture();},
    acknowledgeCheckpoint: async (checkpoint) => {requireActive(); saves.acknowledge(checkpoint);},
    pause: async () => {
      requireActive();
      if (paused) {return;}
      paused = true;
      if (timerId && timerDeadline > 0) {
        timerRemaining = Math.max(0, Math.round(timerDeadline - performance.now()));
        clearVmTimer();
      }
      syncControls();
      await audio.pause();
    },
    resume: async () => {
      requireActive();
      if (!paused) {return;}
      paused = false;
      syncControls();
      await audio.resume();
      if (timerRemaining > 0 && !exitReported) {scheduleVmTimer(timerRemaining);}
    },
    setInputFilter: async (policy) => {suppressed = policy?.suppressInput === true; syncControls();},
    screenshot: () => canvasScreenshot(canvas, requireActive),
    setVolume: (value) => audio.setVolume(value),
  };
}
