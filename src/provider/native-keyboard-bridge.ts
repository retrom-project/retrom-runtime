import {
  ACTION_TO_STANDARD_AXIS,
  ACTION_TO_STANDARD_BUTTON,
  cloneInputMapping,
  hasKeyboardMapping,
} from "./input-mapping.js";
import {bindKeyboardCapture, isEditableKeyboardEvent} from "./keyboard-capture.js";
import type {RuntimeCanonicalActionV1, RuntimeInputMappingV1} from "./module-api.js";

const BUTTON_COUNT = 17;

/**
 * Translates user-configured P1..P4 keyboard bindings (`KeyboardEvent.code`) into
 * virtual W3C standard Gamepad snapshots for native SAME_ORIGIN_BLANK cores.
 * Intercepts bound codes and overridden default codes in capture phase so native
 * built-in keyboard listeners do not fire conflicting actions.
 */
export class NativeKeyboardBridge {
  private runtimeWindow: Window | null = null;
  private mapping: RuntimeInputMappingV1 | null = null;
  private remoteOwned = new Set<number>();
  private suppressed = false;
  private readonly defaultCodes: ReadonlySet<string>;
  private readonly pressedCodes = new Set<string>();
  private readonly boundPortsByCode = new Map<string, Array<{port: number; action: RuntimeCanonicalActionV1}>>();
  private activePorts = new Set<number>();
  private cleanupListeners: (() => void) | null = null;

  constructor(defaultCodes: readonly string[] = []) {
    this.defaultCodes = new Set(defaultCodes);
  }

  bind(runtimeWindow: Window) {
    this.detach();
    this.runtimeWindow = runtimeWindow;
    this.refreshListener();
  }

  setInputMapping(mapping: RuntimeInputMappingV1 | null) {
    this.mapping = cloneInputMapping(mapping);
    this.pressedCodes.clear();
    this.rebuildIndex();
    this.refreshListener();
  }

  setRemoteOwnedPorts(ports: readonly number[]) {
    this.remoteOwned = new Set(ports);
    this.pressedCodes.clear();
  }

  setSuppressed(suppressed: boolean) {
    if (this.suppressed === suppressed) {return;}
    this.suppressed = suppressed;
    if (suppressed) {this.pressedCodes.clear();}
  }

  releaseAll() {
    this.pressedCodes.clear();
  }

  stop() {
    this.detach();
    this.runtimeWindow = null;
    this.pressedCodes.clear();
    this.boundPortsByCode.clear();
    this.activePorts.clear();
  }

  snapshot(nowMs = performance.now()): readonly (Gamepad | null)[] {
    if (!this.mapping || this.suppressed || this.activePorts.size === 0) {
      return [null, null, null, null];
    }
    const masks = [0, 0, 0, 0];
    const axisNeg = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
    const axisPos = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];

    for (const code of this.pressedCodes) {
      const targets = this.boundPortsByCode.get(code);
      if (!targets) {continue;}
      for (const {port, action} of targets) {
        if (this.remoteOwned.has(port)) {continue;}
        const button = ACTION_TO_STANDARD_BUTTON[action];
        if (button !== undefined) {
          masks[port] |= 1 << button;
          continue;
        }
        const axis = ACTION_TO_STANDARD_AXIS[action];
        if (axis) {
          if (axis.dir < 0) {axisNeg[port]![axis.axis] = 1;}
          else {axisPos[port]![axis.axis] = 1;}
        }
      }
    }

    const pads: Array<Gamepad | null> = [null, null, null, null];
    for (const port of this.activePorts) {
      if (this.remoteOwned.has(port)) {continue;}
      const mask = masks[port]!;
      const axes = [0, 1, 2, 3].map((i) => axisPos[port]![i]! - axisNeg[port]![i]!);
      if (mask === 0 && axes.every((v) => v === 0)) {continue;}
      const buttons: GamepadButton[] = Array.from({length: BUTTON_COUNT}, (_, index) => {
        const pressed = ((mask >>> index) & 1) === 1;
        return {pressed, touched: pressed, value: pressed ? 1 : 0};
      });
      pads[port] = {
        id: `Retrom Keyboard Virtual Gamepad P${port + 1} (STANDARD GAMEPAD)`,
        index: port,
        connected: true,
        timestamp: nowMs,
        mapping: "standard",
        axes,
        buttons,
      } as unknown as Gamepad;
    }
    return pads;
  }

  private rebuildIndex() {
    this.boundPortsByCode.clear();
    this.activePorts.clear();
    if (!this.mapping) {return;}
    for (const port of [0, 1, 2, 3] as const) {
      const keyboard = this.mapping.ports[port]?.keyboard;
      if (!keyboard) {continue;}
      let hasAnyKey = false;
      for (const [action, codes] of Object.entries(keyboard)) {
        if (!codes?.length) {continue;}
        hasAnyKey = true;
        for (const code of codes) {
          const list = this.boundPortsByCode.get(code) ?? [];
          list.push({port, action: action as RuntimeCanonicalActionV1});
          this.boundPortsByCode.set(code, list);
        }
      }
      if (hasAnyKey) {this.activePorts.add(port);}
    }
  }

  private shouldIntercept(code: string): boolean {
    if (!hasKeyboardMapping(this.mapping)) {return false;}
    if (this.boundPortsByCode.has(code)) {return true;}
    return this.defaultCodes.has(code);
  }

  private readonly onKeyDown = (event: KeyboardEvent) => {
    if (this.suppressed || event.defaultPrevented || event.isComposing ||
      event.ctrlKey || event.altKey || event.metaKey || isEditableKeyboardEvent(event)) {return;}
    if (event.code === "Escape") {return;}
    if (!this.shouldIntercept(event.code)) {return;}
    event.preventDefault();
    event.stopImmediatePropagation();
    this.pressedCodes.add(event.code);
  };

  private readonly onKeyUp = (event: KeyboardEvent) => {
    const had = this.pressedCodes.delete(event.code);
    if (!had && !this.shouldIntercept(event.code)) {return;}
    if (this.suppressed || event.code === "Escape" || isEditableKeyboardEvent(event)) {return;}
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  private refreshListener() {
    const want = hasKeyboardMapping(this.mapping) && this.runtimeWindow !== null;
    if (this.cleanupListeners && !want) {this.detach();}
    if (!this.cleanupListeners && want && this.runtimeWindow) {
      this.cleanupListeners = bindKeyboardCapture(this.runtimeWindow, {
        onKeyDown: this.onKeyDown,
        onKeyUp: this.onKeyUp,
        onRelease: () => {this.pressedCodes.clear();},
      });
    }
  }

  private detach() {
    this.cleanupListeners?.();
    this.cleanupListeners = null;
  }
}
