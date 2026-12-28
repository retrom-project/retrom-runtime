import {inputObserver} from "./input-observations.js";
import {GamepadPortRouter, type GamepadSnapshot} from "./gamepad-routing.js";
import type {
  RuntimeInputFilterPolicyV1,
  RuntimeInputMappingV1,
  RuntimePortRoutingSnapshotV1,
  RuntimePortRoutingV1,
} from "./module-api.js";
import {mergeTouchGamepad, type TouchGamepad} from "./touch-gamepad.js";

const gamepadSources = new WeakMap<Navigator, () => (Gamepad | null)[]>();
const rawGamepadSources = new WeakMap<Navigator, () => (Gamepad | null)[]>();

/** Cursor polling must not consume single-tap pulses from the stateful host chord filter. */
export function captureGamepadSource(runtimeWindow: Window) {
  const navigator = runtimeWindow.navigator;
  const getGamepads = navigator.getGamepads;
  return gamepadSources.get(navigator) ?? (() => Array.from(getGamepads?.call(navigator) ?? []));
}

/** Reads unfiltered physical browser gamepads for port assignment inspection. */
export function captureRawGamepadSource(runtimeWindow: Window) {
  const navigator = runtimeWindow.navigator;
  const getGamepads = navigator.getGamepads;
  return rawGamepadSources.get(navigator) ?? (() => Array.from(getGamepads?.call(navigator) ?? []));
}

export function validInputFilterPolicy(value: RuntimeInputFilterPolicyV1 | null) {
  return value === null || typeof value.suppressInput === "boolean" &&
    (value.activeGamepadIndex === null || Number.isSafeInteger(value.activeGamepadIndex) &&
      value.activeGamepadIndex >= 0 && value.activeGamepadIndex <= 255);
}

type ReservedButton = "select" | "start";
type Candidate = {first: ReservedButton; secondChord: boolean; startedAtMs: number};

const chordWindowMs = 100;
const chordReleaseMs = 60;
const secondChordMs = 650;

class ChordDetector {
  private previous = {select: false, start: false};
  private downAt: Record<ReservedButton, number | null> = {select: null, start: null};
  private candidate: Candidate | null = null;
  private chord: {secondChord: boolean} | null = null;
  private firstChordCompletedAtMs: number | null = null;
  private lastNowMs = 0;

  reset() {
    this.previous = {select: false, start: false};
    this.downAt = {select: null, start: null};
    this.candidate = null;
    this.chord = null;
    this.firstChordCompletedAtMs = null;
    this.lastNowMs = 0;
  }

  update(select: boolean, start: boolean, nowMs: number) {
    if (!Number.isFinite(nowMs) || nowMs < this.lastNowMs) {this.reset();}
    this.lastNowMs = nowMs;
    const current = {select, start};
    const rising = {select: select && !this.previous.select, start: start && !this.previous.start};
    const falling = {select: !select && this.previous.select, start: !start && this.previous.start};
    for (const key of ["select", "start"] as const) {if (rising[key]) {this.downAt[key] = nowMs;}}
    const output = this.reduce(current, rising, falling, nowMs);
    for (const key of ["select", "start"] as const) {if (falling[key]) {this.downAt[key] = null;}}
    this.previous = current;
    return output;
  }

  private reduce(
    current: Record<ReservedButton, boolean>,
    rising: Record<ReservedButton, boolean>,
    falling: Record<ReservedButton, boolean>,
    nowMs: number,
  ) {
    if (this.chord) {return this.finishChord(current, nowMs);}
    if (this.firstChordCompletedAtMs !== null && nowMs - this.firstChordCompletedAtMs > secondChordMs) {
      this.firstChordCompletedAtMs = null;
    }
    const recognition = this.recognizeChord(current, rising, nowMs);
    if (recognition) {return recognition;}
    const candidate = this.candidate;
    if (candidate && (!current[candidate.first] || nowMs - candidate.startedAtMs >= chordWindowMs)) {
      this.candidate = null;
    }
    return {
      openMenu: false,
      select: this.singleButton("select", current.select, falling.select, nowMs),
      start: this.singleButton("start", current.start, falling.start, nowMs),
    };
  }

  private recognizeChord(
    current: Record<ReservedButton, boolean>,
    rising: Record<ReservedButton, boolean>,
    nowMs: number,
  ) {
    if (!this.candidate) {
      const first = rising.select ? "select" : rising.start ? "start" : null;
      if (first) {
        const elapsed = this.firstChordCompletedAtMs === null ? null : nowMs - this.firstChordCompletedAtMs;
        this.candidate = {
          first,
          secondChord: elapsed !== null && elapsed >= chordReleaseMs && elapsed <= secondChordMs,
          startedAtMs: nowMs,
        };
      }
    }
    const candidate = this.candidate;
    if (!candidate) {return null;}
    const other: ReservedButton = candidate.first === "select" ? "start" : "select";
    if (!rising[other] || !current[candidate.first] || nowMs - candidate.startedAtMs > chordWindowMs) {return null;}
    this.chord = {secondChord: candidate.secondChord};
    this.candidate = null;
    this.downAt = {select: null, start: null};
    if (this.chord.secondChord) {this.firstChordCompletedAtMs = null;}
    return {openMenu: this.chord.secondChord, select: false, start: false};
  }

  private finishChord(current: Record<ReservedButton, boolean>, nowMs: number) {
    if (current.select || current.start) {return {openMenu: false, select: false, start: false};}
    if (!this.chord?.secondChord) {this.firstChordCompletedAtMs = nowMs;}
    this.chord = null;
    return {openMenu: false, select: false, start: false};
  }

  private singleButton(key: ReservedButton, current: boolean, falling: boolean, nowMs: number) {
    if (this.candidate || this.chord) {return false;}
    const downAt = this.downAt[key];
    if (current && downAt !== null) {return nowMs - downAt >= chordWindowMs;}
    const heldFor = downAt === null ? null : nowMs - downAt;
    return falling && heldFor !== null && heldFor < chordWindowMs;
  }
}

export class RuntimeGamepadFilter {
  private readonly detector = new ChordDetector();
  private readonly router: GamepadPortRouter;
  private policy: RuntimeInputFilterPolicyV1 | null;
  private touch: Pick<TouchGamepad, "current" | "observePhysical"> | null = null;
  private remoteGamepads: (() => readonly (Gamepad | null)[]) | null = null;

  constructor(policy: RuntimeInputFilterPolicyV1 | null, options?: {suppressRemoteSlots?: boolean}) {
    this.policy = policy ? {...policy} : null;
    this.router = new GamepadPortRouter(options);
  }

  setPolicy(policy: RuntimeInputFilterPolicyV1 | null) {
    if (policy?.activeGamepadIndex !== this.policy?.activeGamepadIndex ||
      policy?.suppressInput !== this.policy?.suppressInput) {this.detector.reset();}
    this.policy = policy ? {...policy} : null;
  }

  setInputMapping(mapping: RuntimeInputMappingV1 | null) {
    this.router.setInputMapping(mapping);
  }

  setPortRouting(routing: RuntimePortRoutingV1 | null) {
    this.router.setPortRouting(routing);
  }

  setVirtualKeyboardPads(provider: (() => readonly (Gamepad | null)[]) | null) {
    this.router.setVirtualKeyboardPads(provider);
  }

  getPortRoutingState(physical: readonly (GamepadSnapshot | null)[]): RuntimePortRoutingSnapshotV1 {
    return this.router.inspect(physical);
  }

  /** The on-screen pad joins before the host policy, so suppression and chords cover it too. */
  setTouchGamepad(touch: Pick<TouchGamepad, "current" | "observePhysical"> | null) {this.touch = touch;}

  /** Remote multiplayer virtual pads occupy their assigned ports (0..3). */
  setRemoteGamepads(provider: (() => readonly (Gamepad | null)[]) | null) {this.remoteGamepads = provider;}

  source(physical: readonly (GamepadSnapshot | null)[], nowMs = 0): (Gamepad | null)[] {
    return this.buildSource(physical, nowMs).gamepads;
  }

  private buildSource(physical: readonly (GamepadSnapshot | null)[], nowMs: number) {
    this.touch?.observePhysical(physical);
    const remote = this.remoteGamepads?.() ?? null;
    const remotePorts = new Set(this.router.getRemoteOwnedPorts());
    if (remote) {
      for (let port = 0; port < remote.length; port++) {
        if (remote[port]) {remotePorts.add(port);}
      }
    }
    if (this.router.hasCustomState()) {
      return {gamepads: this.router.route(physical, this.touch?.current() ?? null, remote, nowMs), remotePorts};
    }
    const local = this.touch ? mergeTouchGamepad(physical, this.touch.current()) : physical;
    if (!remote || remote.every((pad) => pad === null)) {
      return {gamepads: [...local] as (Gamepad | null)[], remotePorts};
    }
    const merged: (Gamepad | null)[] = [...local] as (Gamepad | null)[];
    for (let port = 0; port < remote.length; port++) {
      const pad = remote[port];
      if (!pad) {continue;}
      while (merged.length <= port) {merged.push(null);}
      merged[port] = pad;
    }
    return {gamepads: merged, remotePorts};
  }

  filter(physical: readonly (GamepadSnapshot | null)[], nowMs: number, forceSuppressLocal = false): (Gamepad | null)[] {
    const {gamepads, remotePorts} = this.buildSource(physical, nowMs);
    if (forceSuppressLocal || this.policy?.suppressInput) {
      this.detector.reset();
      return gamepads.map((gamepad, port) => {
        if (!gamepad) {return null;}
        return remotePorts.has(port) ? gamepad : zeroGamepad(gamepad);
      });
    }
    if (!this.policy) {return [...gamepads] as (Gamepad | null)[];}
    const targetLogicalIndex = this.resolveActiveLogicalIndex(physical, remotePorts);
    const active = targetLogicalIndex === null ? null :
      gamepads.find((gamepad) => gamepad?.index === targetLogicalIndex) ?? null;
    if (!active) {this.detector.reset(); return [...gamepads] as (Gamepad | null)[];}
    const output = this.detector.update(pressed(active.buttons[8]), pressed(active.buttons[9]), nowMs);
    if (output.openMenu) {
      return gamepads.map((gamepad, port) => {
        if (!gamepad) {return null;}
        return remotePorts.has(port) ? gamepad : zeroGamepad(gamepad);
      });
    }
    return gamepads.map((gamepad) => {
      if (!gamepad || gamepad.index !== targetLogicalIndex) {return gamepad as Gamepad | null;}
      const buttons = [...gamepad.buttons];
      buttons[8] = filteredButton(buttons[8], output.select);
      buttons[9] = filteredButton(buttons[9], output.start);
      return cloneGamepad(gamepad, buttons, gamepad.axes);
    });
  }

  private resolveActiveLogicalIndex(
    physical: readonly (GamepadSnapshot | null)[],
    remoteOwned: ReadonlySet<number>,
  ): number | null {
    const requested = this.policy?.activeGamepadIndex ?? null;
    if (requested === null) {return null;}
    if (!this.router.hasCustomState()) {return remoteOwned.has(requested) ? null : requested;}
    const snapshot = this.router.inspect(physical);
    const mappedPort = snapshot.portGamepads.indexOf(requested);
    if (mappedPort >= 0 && !remoteOwned.has(mappedPort)) {return mappedPort;}
    return null;
  }
}

export function installRuntimeGamepadFilter(runtimeWindow: Window, filter: RuntimeGamepadFilter) {
  const gamepadNavigator = runtimeWindow.navigator;
  const ownDescriptor = Object.getOwnPropertyDescriptor(gamepadNavigator, "getGamepads");
  if (ownDescriptor && !ownDescriptor.configurable) {throw new Error("PLAYER_INPUT_FILTER_UNAVAILABLE");}
  const nativeGetGamepads = gamepadNavigator.getGamepads;
  if (typeof nativeGetGamepads !== "function") {throw new Error("PLAYER_INPUT_FILTER_UNAVAILABLE");}
  const previousSource = gamepadSources.get(gamepadNavigator);
  const previousRaw = rawGamepadSources.get(gamepadNavigator);
  const rawSource = previousRaw ?? (() => Array.from(nativeGetGamepads.call(gamepadNavigator)));
  const source = previousSource ?? rawSource;
  const isWindowUnfocused = createWindowFocusGuard(runtimeWindow);
  const filteredGetGamepads = () => {
    const raw = Array.from(nativeGetGamepads.call(gamepadNavigator));
    const filtered = filter.filter(raw, runtimeWindow.performance.now(), isWindowUnfocused());
    const observer = inputObserver(runtimeWindow);
    try {
      if (observer) {
        for (const pad of raw.slice(0, 4)) {
          if (!pad) {continue;}
          const result = filtered.find((entry) => entry?.index === pad.index);
          for (let index = 0; index < Math.min(32, pad.buttons.length); index++) {
            const value = pressed(pad.buttons[index]) ? 1 : 0;
            observer.record({device: `gamepad:${pad.index}`, control: `Button ${index}`, value,
              stage: "BROWSER", target: null,
              reason: value && !pressed(result?.buttons[index]) ? "INPUT_FILTER" : null}, runtimeWindow.performance.now());
          }
        }
      }
    } catch { /* Observation failure cannot change filter output. */ }
    return filtered;
  };
  Object.defineProperty(gamepadNavigator, "getGamepads", {
    configurable: true, enumerable: ownDescriptor?.enumerable ?? false,
    value: filteredGetGamepads, writable: true,
  });
  gamepadSources.set(gamepadNavigator, () => filter.source(source(), runtimeWindow.performance.now()));
  rawGamepadSources.set(gamepadNavigator, rawSource);
  return () => {
    if (gamepadNavigator.getGamepads !== filteredGetGamepads) {return;}
    if (ownDescriptor) {Object.defineProperty(gamepadNavigator, "getGamepads", ownDescriptor);}
    else {Reflect.deleteProperty(gamepadNavigator, "getGamepads");}
    if (previousSource) {gamepadSources.set(gamepadNavigator, previousSource);}
    else {gamepadSources.delete(gamepadNavigator);}
    if (previousRaw) {rawGamepadSources.set(gamepadNavigator, previousRaw);}
    else {rawGamepadSources.delete(gamepadNavigator);}
  };
}

function resolveFocusDocument(runtimeWindow: Window): Document | null {
  try {
    const topDoc = runtimeWindow.top?.document;
    if (topDoc) {return topDoc;}
  } catch { /* Cross-origin isolated iframe falls back to its own document. */ }
  return runtimeWindow.document ?? null;
}

function createWindowFocusGuard(runtimeWindow: Window) {
  let focusObserved = false;
  const check = () => {
    const doc = resolveFocusDocument(runtimeWindow);
    if (!doc) {return false;}
    if (doc.visibilityState === "hidden") {return true;}
    if (typeof doc.hasFocus !== "function") {return false;}
    if (doc.hasFocus()) {
      focusObserved = true;
      return false;
    }
    return focusObserved;
  };
  check();
  return check;
}

function pressed(button: GamepadButton | undefined) {return Boolean(button && (button.pressed || button.value >= 0.5));}
function filteredButton(source: GamepadButton | undefined, isPressed: boolean): GamepadButton {
  return {pressed: isPressed, touched: source?.touched ?? isPressed, value: isPressed ? Math.max(0.5, source?.value ?? 1) : 0};
}
function cloneGamepad(gamepad: GamepadSnapshot, buttons: readonly GamepadButton[], axes: readonly number[]) {
  return {
    axes: [...axes],
    buttons: buttons.map(({pressed, touched, value}) => ({pressed, touched, value})),
    connected: gamepad.connected,
    id: gamepad.id, index: gamepad.index, mapping: gamepad.mapping, timestamp: gamepad.timestamp,
  } as unknown as Gamepad;
}
function zeroGamepad(gamepad: GamepadSnapshot) {
  return cloneGamepad(gamepad, gamepad.buttons.map(() => ({pressed: false, touched: false, value: 0})),
    gamepad.axes.map(() => 0));
}
