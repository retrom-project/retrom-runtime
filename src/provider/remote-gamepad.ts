import type {RuntimeAudioDiagnosticsController} from "./audio-diagnostics.js";
import {captureRuntimeMediaStream} from "./media-stream-capture.js";
import type {
  RuntimeCapabilitiesV1,
  RuntimeMediaStreamHandleV1,
  RuntimeMultiplayerInputV1,
  RuntimeStandardGamepadStateV1,
} from "./module-api.js";

const STANDARD_BUTTON_COUNT = 17;
const STANDARD_AXIS_COUNT = 4;

/**
 * Maintains virtual W3C standard Gamepad snapshots for remote multiplayer ports (0..maxPorts-1),
 * merged into `navigator.getGamepads()` via `RuntimeGamepadFilter`.
 */
export class RemoteGamepadOverlay implements RuntimeMultiplayerInputV1 {
  private readonly maxPorts: number;
  private readonly pads: Array<Gamepad | null>;
  private readonly now: () => number;

  constructor(maxPorts: number, now: () => number = () => performance.now()) {
    this.maxPorts = Math.max(1, Math.min(4, Math.floor(maxPorts)));
    this.pads = Array.from({length: this.maxPorts}, () => null);
    this.now = now;
  }

  setPortGamepadState(port: number, state: RuntimeStandardGamepadStateV1) {
    if (!Number.isInteger(port) || port < 0 || port >= this.maxPorts) {return;}
    const mask = Number.isFinite(state.buttonsMask) ? (state.buttonsMask >>> 0) : 0;
    const buttons: GamepadButton[] = [];
    for (let index = 0; index < STANDARD_BUTTON_COUNT; index++) {
      const pressed = ((mask >>> index) & 1) === 1;
      buttons.push({pressed, touched: pressed, value: pressed ? 1 : 0});
    }
    const axes: number[] = [];
    for (let index = 0; index < STANDARD_AXIS_COUNT; index++) {
      const raw = state.axes[index] ?? 0;
      axes.push(Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0);
    }
    this.pads[port] = {
      id: `Retrom Remote Gamepad P${port + 1} (STANDARD GAMEPAD)`,
      index: port,
      connected: true,
      timestamp: this.now(),
      mapping: "standard",
      axes,
      buttons,
    } as unknown as Gamepad;
  }

  releasePort(port: number) {
    if (!Number.isInteger(port) || port < 0 || port >= this.maxPorts) {return;}
    this.pads[port] = null;
  }

  releaseAll() {
    for (let port = 0; port < this.maxPorts; port++) {
      this.pads[port] = null;
    }
  }

  snapshot(): readonly (Gamepad | null)[] {
    return this.pads;
  }
}

export class RuntimeMultiplayerController {
  private capture: RuntimeMediaStreamHandleV1 | null = null;
  private overlay: RemoteGamepadOverlay | null = null;

  captureMediaStream(
    capabilities: RuntimeCapabilitiesV1,
    getCanvas: () => HTMLCanvasElement | null,
    audio: RuntimeAudioDiagnosticsController,
    options?: {fps?: number},
  ): RuntimeMediaStreamHandleV1 | null {
    if (!capabilities.multiplayer?.mediaStream || capabilities.frameMode === "ISOLATED_ORIGIN_RESOURCE") {return null;}
    this.capture?.stop();
    this.capture = captureRuntimeMediaStream(getCanvas, audio, options);
    return this.capture;
  }

  getInput(
    capabilities: RuntimeCapabilitiesV1,
    attach: (provider: () => readonly (Gamepad | null)[]) => boolean,
    now: () => number,
  ): RuntimeMultiplayerInputV1 | null {
    const mp = capabilities.multiplayer;
    if (!mp?.remoteInput || capabilities.frameMode === "ISOLATED_ORIGIN_RESOURCE") {return null;}
    if (!this.overlay) {
      const created = new RemoteGamepadOverlay(mp.maxPorts, now);
      if (!attach(() => created.snapshot())) {return null;}
      this.overlay = created;
    }
    return this.overlay;
  }

  releaseAll() {this.overlay?.releaseAll();}

  dispose(detach?: () => void) {
    this.overlay?.releaseAll();
    this.overlay = null;
    this.capture?.stop();
    this.capture = null;
    detach?.();
  }
}
