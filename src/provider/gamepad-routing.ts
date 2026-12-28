import {
  ACTION_TO_STANDARD_AXIS,
  ACTION_TO_STANDARD_BUTTON,
  cloneInputMapping,
  clonePortRouting,
} from "./input-mapping.js";
import type {
  RuntimeCanonicalActionV1,
  RuntimeConnectedGamepadV1,
  RuntimeGamepadSourceV1,
  RuntimeInputMappingV1,
  RuntimePortInputMappingV1,
  RuntimePortRoutingSnapshotV1,
  RuntimePortRoutingV1,
} from "./module-api.js";

export type GamepadSnapshot = Pick<
  Gamepad,
  "axes" | "buttons" | "connected" | "id" | "index" | "mapping" | "timestamp"
>;

const BUTTON_COUNT = 17;
const AXIS_COUNT = 4;
const BUTTON_PRESS_THRESHOLD = 0.5;
const AXIS_AS_BUTTON_THRESHOLD = 0.5;
const AXIS_DEADZONE = 0.05;

const AXIS_PAIRS: readonly (readonly [RuntimeCanonicalActionV1, RuntimeCanonicalActionV1, 0 | 1 | 2 | 3])[] = [
  ["lstick_left", "lstick_right", 0],
  ["lstick_up", "lstick_down", 1],
  ["rstick_left", "rstick_right", 2],
  ["rstick_up", "rstick_down", 3],
];

const BUTTON_ACTIONS: readonly (readonly [RuntimeCanonicalActionV1, number])[] = Object.entries(
  ACTION_TO_STANDARD_BUTTON,
).map(([action, index]) => [action as RuntimeCanonicalActionV1, index!]);

export class GamepadPortRouter {
  private inputMapping: RuntimeInputMappingV1 | null = null;
  private portRouting: RuntimePortRoutingV1 | null = null;
  private virtualKeyboardPads: (() => readonly (Gamepad | null)[]) | null = null;
  private suppressRemoteSlots = false;
  private previousPadMeta = new Map<number, {id: string; mapping: string}>();
  private pendingNeutralPorts = new Set<number>();

  constructor(options?: {suppressRemoteSlots?: boolean}) {
    this.suppressRemoteSlots = options?.suppressRemoteSlots === true;
  }

  setInputMapping(mapping: RuntimeInputMappingV1 | null) {
    this.inputMapping = cloneInputMapping(mapping);
    for (const port of this.previousPadMeta.keys()) {
      this.pendingNeutralPorts.add(port);
    }
  }

  setPortRouting(routing: RuntimePortRoutingV1 | null) {
    this.portRouting = clonePortRouting(routing);
    for (const port of this.previousPadMeta.keys()) {
      this.pendingNeutralPorts.add(port);
    }
  }

  setVirtualKeyboardPads(provider: (() => readonly (Gamepad | null)[]) | null) {
    this.virtualKeyboardPads = provider;
  }

  getRemoteOwnedPorts(): number[] {
    return [...(this.portRouting?.remoteOwnedPorts ?? [])];
  }

  hasCustomState(): boolean {
    return this.inputMapping !== null || this.portRouting !== null || this.virtualKeyboardPads !== null;
  }

  inspect(physical: readonly (GamepadSnapshot | null)[]): RuntimePortRoutingSnapshotV1 {
    const connected = connectedPhysicalPads(physical);
    const {portGamepads, remoteOwned} = this.resolveAssignments(connected);
    const assignedByIndex = new Map<number, number>();
    portGamepads.forEach((padIndex, port) => {
      if (padIndex !== null) {assignedByIndex.set(padIndex, port);}
    });
    const gamepads: RuntimeConnectedGamepadV1[] = connected.map((pad) => ({
      index: pad.index,
      id: pad.id,
      mapping: pad.mapping,
      assignedPort: assignedByIndex.get(pad.index) ?? null,
    }));
    return {
      gamepads,
      portGamepads,
      remoteOwnedPorts: [...remoteOwned].sort((a, b) => a - b),
    };
  }

  route(
    physical: readonly (GamepadSnapshot | null)[],
    touchPad: GamepadSnapshot | null,
    remotePads: readonly (Gamepad | null)[] | null,
    nowMs: number,
  ): (Gamepad | null)[] {
    const connected = connectedPhysicalPads(physical);
    const byPhysicalIndex = new Map(connected.map((pad) => [pad.index, pad]));
    const {portGamepads, remoteOwned} = this.resolveAssignments(connected);
    const keyboardPads = this.virtualKeyboardPads?.() ?? [];
    const output: (Gamepad | null)[] = [null, null, null, null];

    for (let port = 0; port < 4; port += 1) {
      if (remoteOwned.has(port)) {
        output[port] = this.suppressRemoteSlots ? null : (remotePads?.[port] ?? null);
        this.trackPortOutput(port, output[port]);
        continue;
      }
      const remoteOverlay = !this.suppressRemoteSlots ? (remotePads?.[port] ?? null) : null;
      if (remoteOverlay) {
        output[port] = remoteOverlay;
        this.trackPortOutput(port, output[port]);
        continue;
      }
      const assignedIndex = portGamepads[port];
      const physicalPad = assignedIndex !== null ? (byPhysicalIndex.get(assignedIndex) ?? null) : null;
      const portMapping = this.inputMapping?.ports[port as 0 | 1 | 2 | 3];
      const remappedPhysical = physicalPad ? remapPhysicalPad(physicalPad, port, portMapping) : null;
      const virtualTouch = port === 0 ? touchPad : null;
      const virtualKey = keyboardPads[port] ?? null;
      const merged = mergePortSources(port, remappedPhysical, virtualTouch, virtualKey, nowMs);
      output[port] = this.applyNeutralTransition(port, merged, nowMs);
    }
    return output;
  }

  private resolveAssignments(connected: readonly GamepadSnapshot[]) {
    const remoteOwned = new Set(this.portRouting?.remoteOwnedPorts ?? []);
    const configured = this.portRouting?.gamepadAssignments ?? {};
    const portGamepads: Array<number | null> = [null, null, null, null];
    const claimed = new Set<number>();
    const availableIndices = new Set(connected.map((pad) => pad.index));

    for (let port = 0; port < 4; port += 1) {
      if (remoteOwned.has(port)) {continue;}
      const explicit = configured[port as 0 | 1 | 2 | 3];
      if (typeof explicit === "number" && availableIndices.has(explicit) && !claimed.has(explicit)) {
        portGamepads[port] = explicit;
        claimed.add(explicit);
      }
    }

    const remaining = connected.filter((pad) => !claimed.has(pad.index));
    let cursor = 0;
    for (let port = 0; port < 4; port += 1) {
      if (remoteOwned.has(port) || portGamepads[port] !== null) {continue;}
      const explicit = configured[port as 0 | 1 | 2 | 3];
      if (explicit === null || typeof explicit === "number") {continue;}
      if (cursor < remaining.length) {
        portGamepads[port] = remaining[cursor]!.index;
        cursor += 1;
      }
    }

    return {portGamepads, remoteOwned};
  }

  private trackPortOutput(port: number, pad: Gamepad | null) {
    this.pendingNeutralPorts.delete(port);
    if (pad) {
      this.previousPadMeta.set(port, {id: pad.id, mapping: pad.mapping});
    } else {
      this.previousPadMeta.delete(port);
    }
  }

  private applyNeutralTransition(port: number, next: Gamepad | null, nowMs: number): Gamepad | null {
    const previous = this.previousPadMeta.get(port);
    if (this.pendingNeutralPorts.delete(port) && previous) {
      if (!next) {this.previousPadMeta.delete(port);}
      return buildNeutralGamepad(port, previous.id, previous.mapping, nowMs);
    }
    if (!next && previous) {
      this.previousPadMeta.delete(port);
      return buildNeutralGamepad(port, previous.id, previous.mapping, nowMs);
    }
    if (next) {
      this.previousPadMeta.set(port, {id: next.id, mapping: next.mapping});
    }
    return next;
  }
}

function connectedPhysicalPads(physical: readonly (GamepadSnapshot | null)[]): GamepadSnapshot[] {
  return physical.filter((pad): pad is GamepadSnapshot => Boolean(pad && pad.connected));
}

function readSourceValue(pad: GamepadSnapshot, source: RuntimeGamepadSourceV1): {pressed: boolean; value: number} {
  if (source.kind === "button") {
    const button = pad.buttons[source.index];
    if (!button) {return {pressed: false, value: 0};}
    const isPressed = Boolean(button.pressed || button.value >= BUTTON_PRESS_THRESHOLD);
    const value = Number.isFinite(button.value) ? Math.max(0, Math.min(1, button.value)) : (isPressed ? 1 : 0);
    return {pressed: isPressed, value: isPressed ? Math.max(value, 0.5) : value};
  }
  const raw = pad.axes[source.index] ?? 0;
  const directional = Number.isFinite(raw) ? raw * source.dir : 0;
  if (directional <= AXIS_DEADZONE) {return {pressed: false, value: 0};}
  const clamped = Math.min(1, directional);
  return {pressed: clamped >= AXIS_AS_BUTTON_THRESHOLD, value: clamped};
}

function evaluateSources(pad: GamepadSnapshot, sources: readonly RuntimeGamepadSourceV1[]) {
  let pressed = false;
  let value = 0;
  for (const source of sources) {
    const sample = readSourceValue(pad, source);
    if (sample.pressed) {pressed = true;}
    if (sample.value > value) {value = sample.value;}
  }
  return {pressed, value};
}

function remapPhysicalPad(
  pad: GamepadSnapshot,
  port: number,
  portMapping?: RuntimePortInputMappingV1,
): Gamepad {
  const gamepadMap = portMapping?.gamepad;
  if (!gamepadMap || Object.keys(gamepadMap).length === 0) {
    return cloneToLogicalPort(pad, port);
  }
  const buttons: GamepadButton[] = Array.from({length: Math.max(BUTTON_COUNT, pad.buttons.length)}, (_, index) => {
    const src = pad.buttons[index];
    return src ? {pressed: src.pressed, touched: src.touched, value: src.value} : {pressed: false, touched: false, value: 0};
  });
  for (const [action, btnIndex] of BUTTON_ACTIONS) {
    if (!Object.hasOwn(gamepadMap, action)) {continue;}
    const sample = evaluateSources(pad, gamepadMap[action] ?? []);
    buttons[btnIndex] = {pressed: sample.pressed, touched: sample.pressed || sample.value > 0, value: sample.value};
  }
  const axes: number[] = Array.from({length: Math.max(AXIS_COUNT, pad.axes.length)}, (_, index) => pad.axes[index] ?? 0);
  for (const [negAction, posAction, axisIndex] of AXIS_PAIRS) {
    const hasNeg = Object.hasOwn(gamepadMap, negAction);
    const hasPos = Object.hasOwn(gamepadMap, posAction);
    if (!hasNeg && !hasPos) {continue;}
    const negDefault = ACTION_TO_STANDARD_AXIS[negAction]!;
    const posDefault = ACTION_TO_STANDARD_AXIS[posAction]!;
    const negMag = hasNeg
      ? evaluateSources(pad, gamepadMap[negAction] ?? []).value
      : readSourceValue(pad, {kind: "axis", index: negDefault.axis, dir: negDefault.dir}).value;
    const posMag = hasPos
      ? evaluateSources(pad, gamepadMap[posAction] ?? []).value
      : readSourceValue(pad, {kind: "axis", index: posDefault.axis, dir: posDefault.dir}).value;
    axes[axisIndex] = Math.max(-1, Math.min(1, posMag - negMag));
  }
  return {
    axes,
    buttons,
    connected: true,
    id: pad.id,
    index: port,
    mapping: pad.mapping || "standard",
    timestamp: pad.timestamp,
  } as unknown as Gamepad;
}

function cloneToLogicalPort(pad: GamepadSnapshot, port: number): Gamepad {
  return {
    axes: [...pad.axes],
    buttons: pad.buttons.map(({pressed, touched, value}) => ({pressed, touched, value})),
    connected: pad.connected,
    id: pad.id,
    index: port,
    mapping: pad.mapping,
    timestamp: pad.timestamp,
  } as unknown as Gamepad;
}

function mergeButton(active: readonly GamepadSnapshot[], index: number): GamepadButton {
  let pressed = false;
  let touched = false;
  let value = 0;
  for (const pad of active) {
    const btn = pad.buttons[index];
    if (!btn) {continue;}
    if (btn.pressed || btn.value >= BUTTON_PRESS_THRESHOLD) {pressed = true;}
    if (btn.touched) {touched = true;}
    if (Number.isFinite(btn.value) && btn.value > value) {value = btn.value;}
  }
  return {pressed, touched: touched || pressed, value: pressed ? Math.max(value, 0.5) : value};
}

function mergeAxis(active: readonly GamepadSnapshot[], index: number): number {
  let best = 0;
  for (const pad of active) {
    const candidate = pad.axes[index] ?? 0;
    if (Number.isFinite(candidate) && Math.abs(candidate) > Math.abs(best)) {best = candidate;}
  }
  return Math.max(-1, Math.min(1, best));
}

function mergePortSources(
  port: number,
  physical: Gamepad | null,
  touch: GamepadSnapshot | null,
  keyboard: Gamepad | null,
  nowMs: number,
): Gamepad | null {
  const active = [physical, touch, keyboard].filter((item): item is GamepadSnapshot => item !== null);
  if (active.length === 0) {return null;}
  if (active.length === 1 && physical) {return physical;}
  const primary = physical ?? active[0]!;
  const buttonLength = Math.max(BUTTON_COUNT, ...active.map((pad) => pad.buttons.length));
  const axisLength = Math.max(AXIS_COUNT, ...active.map((pad) => pad.axes.length));
  const buttons = Array.from({length: buttonLength}, (_, i) => mergeButton(active, i));
  const axes = Array.from({length: axisLength}, (_, i) => mergeAxis(active, i));
  return {
    axes,
    buttons,
    connected: true,
    id: primary.id,
    index: port,
    mapping: "standard",
    timestamp: Math.max(nowMs, ...active.map((pad) => pad.timestamp || 0)),
  } as unknown as Gamepad;
}

function buildNeutralGamepad(port: number, id: string, mapping: string, nowMs: number): Gamepad {
  return {
    axes: [0, 0, 0, 0],
    buttons: Array.from({length: BUTTON_COUNT}, () => ({pressed: false, touched: false, value: 0})),
    connected: true,
    id,
    index: port,
    mapping: mapping || "standard",
    timestamp: nowMs,
  } as unknown as Gamepad;
}
