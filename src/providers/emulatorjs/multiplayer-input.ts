import type {RuntimeAudioDiagnosticsController} from "../../provider/audio-diagnostics.js";
import {captureRuntimeMediaStream} from "../../provider/media-stream-capture.js";
import type {
  RuntimeCapabilitiesV1,
  RuntimeMediaStreamHandleV1,
  RuntimeMultiplayerInputV1,
  RuntimeStandardGamepadStateV1,
  RuntimeVideoModeV1,
} from "../../provider/module-api.js";
import {gamepadControls} from "./default-controls.js";
import type {EjsInstance} from "./emulator-instance.js";
import {createEmulatorJsStreamProxy} from "./multiplayer-stream-proxy.js";

const ANALOG_SCALE = 0x7fff;
const ANALOG_DEADZONE = 0.12;
const MAX_RETROPAD_CONTROL_SLOT = 23;

/**
 * Maps W3C Standard Gamepad button indices (0..16) to EmulatorJS control label names
 * used in `default-controls.ts` (`gamepadControls`).
 */
const standardButtonLabels: Readonly<Record<string, number>> = {
  BUTTON_1: 0, // A / Cross (bottom)
  BUTTON_2: 1, // B / Circle (right)
  BUTTON_3: 2, // X / Square (left)
  BUTTON_4: 3, // Y / Triangle (top)
  LEFT_TOP_SHOULDER: 4,
  RIGHT_TOP_SHOULDER: 5,
  LEFT_BOTTOM_SHOULDER: 6,
  RIGHT_BOTTOM_SHOULDER: 7,
  SELECT: 8,
  START: 9,
  LEFT_STICK: 10,
  RIGHT_STICK: 11,
  DPAD_UP: 12,
  DPAD_DOWN: 13,
  DPAD_LEFT: 14,
  DPAD_RIGHT: 15,
};

type AxisBinding = {
  axisIndex: 0 | 1 | 2 | 3;
  sign: 1 | -1;
};

const axisLabels: Readonly<Record<string, AxisBinding>> = {
  "LEFT_STICK_X:+1": {axisIndex: 0, sign: 1},
  "LEFT_STICK_X:-1": {axisIndex: 0, sign: -1},
  "LEFT_STICK_Y:+1": {axisIndex: 1, sign: 1},
  "LEFT_STICK_Y:-1": {axisIndex: 1, sign: -1},
  "RIGHT_STICK_X:+1": {axisIndex: 2, sign: 1},
  "RIGHT_STICK_X:-1": {axisIndex: 2, sign: -1},
  "RIGHT_STICK_Y:+1": {axisIndex: 3, sign: 1},
  "RIGHT_STICK_Y:-1": {axisIndex: 3, sign: -1},
};

type SlotBinding =
  | {slot: number; kind: "button"; buttonIndex: number}
  | {slot: number; kind: "axis"; axisIndex: 0 | 1 | 2 | 3; sign: 1 | -1};

export type EmulatorSimulateInput = (player: number, control: number, value: number) => void;

/**
 * Injects remote W3C standard gamepad snapshots into EmulatorJS ports (0..3) via
 * `gameManager.simulateInput(player, control, value)`, reusing the exact per-core
 * button layout from `default-controls.ts` and diffing per slot to avoid spam.
 */
export class EmulatorMultiplayerInput implements RuntimeMultiplayerInputV1 {
  private readonly bindings: readonly SlotBinding[];
  private readonly portValues: Array<Map<number, number>>;
  private readonly maxPorts: number;

  constructor(
    core: string,
    gameUrl: string,
    private readonly getSimulateInput: () => EmulatorSimulateInput | null,
    maxPorts = 4,
  ) {
    this.maxPorts = Math.max(1, Math.min(4, Math.floor(maxPorts)));
    this.bindings = buildSlotBindings(core, gameUrl);
    this.portValues = Array.from({length: this.maxPorts}, () => new Map<number, number>());
  }

  setPortGamepadState(port: number, state: RuntimeStandardGamepadStateV1) {
    if (!Number.isInteger(port) || port < 0 || port >= this.maxPorts) {return;}
    const simulate = this.getSimulateInput();
    if (!simulate) {return;}
    const previous = this.portValues[port];
    const mask = Number.isFinite(state.buttonsMask) ? (state.buttonsMask >>> 0) : 0;

    for (const binding of this.bindings) {
      let nextValue = 0;
      if (binding.kind === "button") {
        nextValue = ((mask >>> binding.buttonIndex) & 1) === 1 ? 1 : 0;
      } else {
        const raw = state.axes[binding.axisIndex] ?? 0;
        const clamped = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
        const directional = binding.sign === 1 ? clamped : -clamped;
        nextValue = directional > ANALOG_DEADZONE ? Math.round(directional * ANALOG_SCALE) : 0;
      }
      if ((previous.get(binding.slot) ?? 0) !== nextValue) {
        previous.set(binding.slot, nextValue);
        simulate(port, binding.slot, nextValue);
      }
    }
  }

  releasePort(port: number) {
    if (!Number.isInteger(port) || port < 0 || port >= this.maxPorts) {return;}
    const previous = this.portValues[port];
    const simulate = this.getSimulateInput();
    for (const [slot, value] of previous) {
      if (value !== 0) {
        previous.set(slot, 0);
        simulate?.(port, slot, 0);
      }
    }
  }

  releaseAll() {
    for (let port = 0; port < this.maxPorts; port++) {
      this.releasePort(port);
    }
  }
}

function buildSlotBindings(core: string, gameUrl: string): SlotBinding[] {
  const controls = gamepadControls(core, gameUrl);
  const bindings: SlotBinding[] = [];
  for (const [rawSlot, label] of Object.entries(controls)) {
    const slot = Number(rawSlot);
    if (!Number.isInteger(slot) || slot < 0 || slot > MAX_RETROPAD_CONTROL_SLOT) {continue;}
    if (core === "neocd" && slot >= 10 && slot <= 15) {continue;}
    if (label in standardButtonLabels) {
      bindings.push({slot, kind: "button", buttonIndex: standardButtonLabels[label]});
    } else if (label in axisLabels) {
      const axis = axisLabels[label];
      bindings.push({slot, kind: "axis", axisIndex: axis.axisIndex, sign: axis.sign});
    }
  }
  return bindings;
}

export class EmulatorMultiplayerController {
  private capture: RuntimeMediaStreamHandleV1 | null = null;
  private input: EmulatorMultiplayerInput | null = null;

  captureMediaStream(
    capabilities: RuntimeCapabilitiesV1,
    getCanvas: () => HTMLCanvasElement | null,
    audio: RuntimeAudioDiagnosticsController,
    options?: {fps?: number},
    streamContext?: {
      core: string;
      getInstance: () => EjsInstance | null;
      getVideoMode: () => RuntimeVideoModeV1;
    },
  ): RuntimeMediaStreamHandleV1 | null {
    if (!capabilities.multiplayer?.mediaStream) {return null;}
    this.capture?.stop();
    this.capture = captureRuntimeMediaStream(getCanvas, audio, {
      ...options,
      ...(streamContext
        ? {createProxy: (source, maxFps) => createEmulatorJsStreamProxy(source, maxFps, streamContext)}
        : {}),
    });
    return this.capture;
  }

  getInput(
    capabilities: RuntimeCapabilitiesV1,
    core: string,
    getInstance: () => EjsInstance | null,
  ): RuntimeMultiplayerInputV1 | null {
    const mp = capabilities.multiplayer;
    const instance = getInstance();
    if (!mp?.remoteInput || !instance) {return null;}
    if (!this.input) {
      const url = typeof instance.config?.gameUrl === "string" ? instance.config.gameUrl : "";
      this.input = new EmulatorMultiplayerInput(
        core,
        url,
        () => {
          const manager = getInstance()?.gameManager;
          return manager?.simulateInput ? (p, c, v) => manager.simulateInput!(p, c, v) : null;
        },
        mp.maxPorts,
      );
    }
    return this.input;
  }

  releaseAll() {this.input?.releaseAll();}

  dispose() {
    this.input?.releaseAll();
    this.input = null;
    this.capture?.stop();
    this.capture = null;
  }
}
