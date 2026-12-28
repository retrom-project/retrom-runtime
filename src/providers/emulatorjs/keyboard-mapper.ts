import {
  cloneInputMapping,
  EJS_LABEL_TO_CANONICAL,
  hasKeyboardMapping,
} from "../../provider/input-mapping.js";
import {bindKeyboardCapture, isEditableKeyboardEvent} from "../../provider/keyboard-capture.js";
import type {
  RuntimeCanonicalActionV1,
  RuntimeInputMappingV1,
} from "../../provider/module-api.js";
import {gamepadControls} from "./default-controls.js";
import type {EjsInstance} from "./emulator-instance.js";

const ANALOG_SCALE = 0x7fff;
const MAX_RETROPAD_SLOT = 23;

function buildActionToSlots(core: string, gameUrl: string): Map<RuntimeCanonicalActionV1, number[]> {
  const padMap = gamepadControls(core, gameUrl);
  const result = new Map<RuntimeCanonicalActionV1, number[]>();
  for (const [rawSlot, label] of Object.entries(padMap)) {
    const slot = Number(rawSlot);
    if (!Number.isInteger(slot) || slot < 0 || slot > MAX_RETROPAD_SLOT) {continue;}
    if (core === "neocd" && slot >= 10 && slot <= 15) {continue;}
    const action = EJS_LABEL_TO_CANONICAL[label];
    if (!action) {continue;}
    const slots = result.get(action) ?? [];
    slots.push(slot);
    result.set(action, slots);
  }
  return result;
}

export class EmulatorKeyboardMapper {
  private runtimeWindow: Window | null = null;
  private mapping: RuntimeInputMappingV1 | null = null;
  private remoteOwned = new Set<number>();
  private suppressed = false;
  private cleanupListeners: (() => void) | null = null;
  private actionToSlots = new Map<RuntimeCanonicalActionV1, number[]>();
  private codeTargets = new Map<string, Array<{port: number; slot: number}>>();
  private readonly pressedCodes = new Set<string>();
  private readonly delivered = new Map<string, {port: number; slot: number; value: number}>();
  private savedNativeKeyboard: Map<string, number | string | undefined> | null = null;

  constructor(
    private readonly getInstance: () => EjsInstance | null,
    private readonly isRunning: () => boolean,
  ) {}

  configureCore(core: string, gameUrl: string) {
    this.actionToSlots = buildActionToSlots(core, gameUrl);
    this.rebuildTargets();
  }

  bind(runtimeWindow: Window) {
    this.detach();
    this.runtimeWindow = runtimeWindow;
    this.refreshListener();
  }

  setInputMapping(mapping: RuntimeInputMappingV1 | null) {
    this.releaseAll();
    this.mapping = cloneInputMapping(mapping);
    this.rebuildTargets();
    if (hasKeyboardMapping(this.mapping)) {
      this.clearNativeKeyboardBindings();
    } else {
      this.restoreNativeKeyboardBindings();
    }
    this.refreshListener();
  }

  setRemoteOwnedPorts(ports: readonly number[]) {
    this.releasePorts(ports);
    this.remoteOwned = new Set(ports);
    this.syncDelivered();
  }

  setSuppressed(suppressed: boolean) {
    if (this.suppressed === suppressed) {return;}
    this.suppressed = suppressed;
    if (suppressed) {this.releaseAll();}
  }

  hasMapping(): boolean {
    return hasKeyboardMapping(this.mapping);
  }

  clearNativeKeyboardBindings() {
    if (!hasKeyboardMapping(this.mapping)) {return;}
    const instance = this.getInstance() as (EjsInstance & {
      controls?: Record<number, Record<number, {value?: number | string; value2?: string}>>;
    }) | null;
    const controls = instance?.controls;
    if (!controls) {return;}
    if (!this.savedNativeKeyboard) {this.savedNativeKeyboard = new Map();}
    for (let port = 0; port < 4; port += 1) {
      const player = controls[port];
      if (!player) {continue;}
      for (const slot of Object.keys(player)) {
        const entry = player[Number(slot)];
        if (!entry) {continue;}
        const key = `${port}:${slot}`;
        if (!this.savedNativeKeyboard.has(key)) {this.savedNativeKeyboard.set(key, entry.value);}
        entry.value = 0;
      }
    }
  }

  private restoreNativeKeyboardBindings() {
    if (!this.savedNativeKeyboard) {return;}
    const instance = this.getInstance() as (EjsInstance & {
      controls?: Record<number, Record<number, {value?: number | string; value2?: string}>>;
    }) | null;
    const controls = instance?.controls;
    if (!controls) {return;}
    for (const [key, value] of this.savedNativeKeyboard) {
      const [portStr, slotStr] = key.split(":");
      const entry = controls[Number(portStr)]?.[Number(slotStr)];
      if (entry) {entry.value = value;}
    }
    this.savedNativeKeyboard = null;
  }

  releaseAll() {
    this.pressedCodes.clear();
    const simulate = this.getSimulateInput();
    for (const [key, item] of this.delivered) {
      if (item.value !== 0) {
        simulate?.(item.port, item.slot, 0);
      }
      this.delivered.delete(key);
    }
  }

  stop() {
    this.releaseAll();
    this.detach();
    this.runtimeWindow = null;
    this.codeTargets.clear();
  }

  private releasePorts(ports: readonly number[]) {
    const portSet = new Set(ports);
    const simulate = this.getSimulateInput();
    for (const [key, item] of [...this.delivered.entries()]) {
      if (!portSet.has(item.port)) {continue;}
      if (item.value !== 0) {simulate?.(item.port, item.slot, 0);}
      this.delivered.delete(key);
    }
  }

  private getSimulateInput() {
    const manager = this.getInstance()?.gameManager;
    return manager?.simulateInput ? (p: number, c: number, v: number) => manager.simulateInput!(p, c, v) : null;
  }

  private isRawComputerKeyboardActive(): boolean {
    const instance = this.getInstance() as (EjsInstance & {
      getSettingValue?: (name: string) => unknown;
    }) | null;
    if (!instance) {return false;}
    if (typeof instance.getSettingValue === "function") {
      return instance.getSettingValue("keyboardInput") === "enabled";
    }
    return instance.settings?.keyboardInput === "enabled";
  }

  private rebuildTargets() {
    this.codeTargets.clear();
    if (!this.mapping) {return;}
    for (const port of [0, 1, 2, 3] as const) {
      const keyboard = this.mapping.ports[port]?.keyboard;
      if (!keyboard) {continue;}
      for (const [action, codes] of Object.entries(keyboard)) {
        const slots = this.actionToSlots.get(action as RuntimeCanonicalActionV1);
        if (!slots?.length || !codes?.length) {continue;}
        for (const code of codes) {
          const targets = this.codeTargets.get(code) ?? [];
          for (const slot of slots) {targets.push({port, slot});}
          this.codeTargets.set(code, targets);
        }
      }
    }
  }

  private syncDelivered() {
    const simulate = this.getSimulateInput();
    if (!simulate) {return;}
    const next = new Map<string, {port: number; slot: number; value: number}>();
    if (!this.suppressed && this.isRunning()) {
      for (const code of this.pressedCodes) {
        const targets = this.codeTargets.get(code);
        if (!targets) {continue;}
        for (const {port, slot} of targets) {
          if (this.remoteOwned.has(port)) {continue;}
          const value = slot >= 16 && slot <= 23 ? ANALOG_SCALE : 1;
          next.set(`${port}:${slot}`, {port, slot, value});
        }
      }
    }
    for (const [key, prev] of [...this.delivered.entries()]) {
      if (!next.has(key)) {
        this.delivered.delete(key);
        if (prev.value !== 0) {simulate(prev.port, prev.slot, 0);}
      }
    }
    for (const [key, entry] of next) {
      const prev = this.delivered.get(key);
      if (!prev || prev.value !== entry.value) {
        this.delivered.set(key, entry);
        simulate(entry.port, entry.slot, entry.value);
      }
    }
  }

  private readonly onKeyDown = (event: KeyboardEvent) => {
    if (this.suppressed || !this.isRunning() || event.defaultPrevented || event.isComposing ||
      event.ctrlKey || event.altKey || event.metaKey || isEditableKeyboardEvent(event)) {return;}
    if (this.runtimeWindow?.document.documentElement.classList.contains("retrom-native-panel-open")) {return;}
    if (this.isRawComputerKeyboardActive()) {return;}
    if (!this.codeTargets.has(event.code)) {return;}
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat) {return;}
    this.pressedCodes.add(event.code);
    this.syncDelivered();
  };

  private readonly onKeyUp = (event: KeyboardEvent) => {
    const had = this.pressedCodes.delete(event.code);
    if (!had) {return;}
    event.preventDefault();
    event.stopImmediatePropagation();
    this.syncDelivered();
  };

  private refreshListener() {
    const want = hasKeyboardMapping(this.mapping) && this.runtimeWindow !== null;
    if (this.cleanupListeners && !want) {this.detach();}
    if (!this.cleanupListeners && want && this.runtimeWindow) {
      this.cleanupListeners = bindKeyboardCapture(this.runtimeWindow, {
        onKeyDown: this.onKeyDown,
        onKeyUp: this.onKeyUp,
        onRelease: () => {this.releaseAll();},
      });
    }
  }

  private detach() {
    this.cleanupListeners?.();
    this.cleanupListeners = null;
  }
}
