import type {MountedRuntimeAdapter} from "../../internal-adapter.js";
import {
  captureRawGamepadSource,
  installRuntimeGamepadFilter,
  RuntimeGamepadFilter,
} from "../../provider/gamepad-filter.js";
import {
  cloneInputMapping,
  clonePortRouting,
  validInputMapping,
  validPortRouting,
} from "../../provider/input-mapping.js";
import {NativeKeyboardBridge} from "../../provider/native-keyboard-bridge.js";
import type {
  RuntimeInputFilterPolicyV1,
  RuntimeInputMappingV1,
  RuntimePortRoutingSnapshotV1,
  RuntimePortRoutingV1,
  RuntimeStateV1,
  RuntimeTouchStickModeV1,
} from "../../provider/module-api.js";
import {installTouchGamepad, type TouchGamepad} from "../../provider/touch-gamepad.js";
import {nativeTargetInputSchema} from "../../runtime/input-schema-native.js";
import {contractError, validInputFilterPolicy} from "./runtime-guards.js";

function collectDefaultKeyboardCodes(targetId: string): {standardPad: boolean; defaultCodes: string[]} {
  const schema = nativeTargetInputSchema(targetId);
  if (!schema || schema.mode !== "STANDARD_PAD") {return {standardPad: false, defaultCodes: []};}
  const codes = new Set<string>();
  for (const port of Object.values(schema.defaults.ports)) {
    if (!port?.keyboard) {continue;}
    for (const list of Object.values(port.keyboard)) {
      if (!list) {continue;}
      for (const code of list) {codes.add(code);}
    }
  }
  return {standardPad: true, defaultCodes: [...codes]};
}

/** Owns gamepad filtering, port routing, keyboard-to-pad bridging, and touch pad state for native runtimes. */
export class NativePlayerInput {
  private runtimeWindow: Window | null = null;
  private frameMode = "NONE";
  private inputFilter: RuntimeGamepadFilter | null = null;
  private keyboardBridge: NativeKeyboardBridge | null = null;
  private touchGamepad: TouchGamepad | null = null;
  private cleanupInputFilter: (() => void) | null = null;
  private cleanupTouchInputFilter: (() => void) | null = null;
  private inputPolicy: RuntimeInputFilterPolicyV1 | null = null;
  private inputMapping: RuntimeInputMappingV1 | null = null;
  private portRouting: RuntimePortRoutingV1 | null = null;
  private paused = false;

  constructor(
    private readonly targetId: string,
    initialMapping?: RuntimeInputMappingV1 | null,
    initialRouting?: RuntimePortRoutingV1 | null,
  ) {
    if (initialMapping) {this.inputMapping = cloneInputMapping(initialMapping);}
    if (initialRouting) {this.portRouting = clonePortRouting(initialRouting);}
  }

  get suppressed(): boolean {
    return this.inputPolicy?.suppressInput === true;
  }

  getTouchGamepad(): TouchGamepad | null {
    return this.touchGamepad;
  }

  install(runtimeWindow: Window, frameMode: string) {
    this.runtimeWindow = runtimeWindow;
    this.frameMode = frameMode;
    if (frameMode !== "SAME_ORIGIN_BLANK") {return;}
    if (typeof runtimeWindow.navigator.getGamepads === "function") {
      this.ensureFilter();
      this.installFilterOn(runtimeWindow);
    }
    const {standardPad, defaultCodes} = collectDefaultKeyboardCodes(this.targetId);
    if (standardPad && this.inputFilter) {
      this.keyboardBridge = new NativeKeyboardBridge(defaultCodes);
      this.keyboardBridge.bind(runtimeWindow);
      if (this.inputMapping) {this.keyboardBridge.setInputMapping(this.inputMapping);}
      if (this.portRouting?.remoteOwnedPorts) {
        this.keyboardBridge.setRemoteOwnedPorts(this.portRouting.remoteOwnedPorts);
      }
      this.keyboardBridge.setSuppressed(this.paused || this.suppressed);
      this.inputFilter.setVirtualKeyboardPads(() => this.keyboardBridge?.snapshot(runtimeWindow.performance.now()) ?? [null, null, null, null]);
    }
  }

  installTouchGamepad(
    adapter: MountedRuntimeAdapter,
    runtimeWindow: Window,
    frameMode: string,
    enabled: boolean,
    stickMode: RuntimeTouchStickModeV1,
    state: RuntimeStateV1,
  ) {
    if (!adapter.touchGamepad || frameMode !== "SAME_ORIGIN_BLANK" || !this.inputFilter) {return;}
    const {inputWindow = runtimeWindow, ...settings} = adapter.touchGamepad === true ? {} : adapter.touchGamepad;
    if (inputWindow !== runtimeWindow) {
      this.cleanupTouchInputFilter = installRuntimeGamepadFilter(inputWindow, this.inputFilter);
    }
    this.touchGamepad = installTouchGamepad(inputWindow, {...settings, enabled, stickMode});
    this.inputFilter.setTouchGamepad(this.touchGamepad);
    this.suspendTouchGamepad(state);
  }

  async applyMounted(adapter: MountedRuntimeAdapter, frameMode: string) {
    adapter.gamepadCursor?.setInputPolicy(this.inputPolicy);
    if ((frameMode === "ISOLATED_ORIGIN_RESOURCE" || adapter.setInputFilter) && this.inputPolicy !== null) {
      if (!adapter.setInputFilter) {throw contractError();}
      await adapter.setInputFilter(this.inputPolicy);
    }
    if (frameMode === "ISOLATED_ORIGIN_RESOURCE") {
      if (this.inputMapping !== null && adapter.setInputMapping) {
        await adapter.setInputMapping(this.inputMapping);
      }
      if (this.portRouting !== null && adapter.setPortRouting) {
        await adapter.setPortRouting(this.portRouting);
      }
    }
  }

  async setInputFilter(
    policy: RuntimeInputFilterPolicyV1 | null,
    adapter: MountedRuntimeAdapter | null,
    frameMode: string,
    state: RuntimeStateV1,
  ) {
    if (!validInputFilterPolicy(policy)) {throw contractError();}
    this.inputPolicy = policy ? {...policy} : null;
    this.keyboardBridge?.setSuppressed(this.paused || this.suppressed);
    this.suspendTouchGamepad(state);
    adapter?.gamepadCursor?.setInputPolicy(policy);
    if (adapter?.setInputFilter) {await adapter.setInputFilter(this.inputPolicy);}
    if (frameMode === "ISOLATED_ORIGIN_RESOURCE") {
      if (adapter && !adapter.setInputFilter) {throw contractError();}
      return;
    }
    this.ensureFilter();
    this.inputFilter!.setPolicy(policy);
    if (this.runtimeWindow && !this.cleanupInputFilter) {
      try {this.installFilterOn(this.runtimeWindow);}
      catch (error) {throw contractError(error);}
    }
  }

  async setInputMapping(
    mapping: RuntimeInputMappingV1 | null,
    adapter: MountedRuntimeAdapter | null,
    frameMode: string,
  ) {
    if (mapping !== null && !validInputMapping(mapping)) {throw contractError();}
    this.inputMapping = cloneInputMapping(mapping);
    this.keyboardBridge?.setInputMapping(this.inputMapping);
    if (frameMode === "ISOLATED_ORIGIN_RESOURCE") {
      if (adapter?.setInputMapping) {await adapter.setInputMapping(this.inputMapping);}
      return;
    }
    this.ensureFilter();
    this.inputFilter!.setInputMapping(this.inputMapping);
    if (this.runtimeWindow && !this.cleanupInputFilter && typeof this.runtimeWindow.navigator.getGamepads === "function") {
      try {this.installFilterOn(this.runtimeWindow);}
      catch (error) {throw contractError(error);}
    }
  }

  async setPortRouting(
    routing: RuntimePortRoutingV1 | null,
    adapter: MountedRuntimeAdapter | null,
    frameMode: string,
  ) {
    if (routing !== null && !validPortRouting(routing)) {throw contractError();}
    this.portRouting = clonePortRouting(routing);
    this.keyboardBridge?.setRemoteOwnedPorts(this.portRouting?.remoteOwnedPorts ?? []);
    if (frameMode === "ISOLATED_ORIGIN_RESOURCE") {
      if (adapter?.setPortRouting) {await adapter.setPortRouting(this.portRouting);}
      return;
    }
    this.ensureFilter();
    this.inputFilter!.setPortRouting(this.portRouting);
    if (this.runtimeWindow && !this.cleanupInputFilter && typeof this.runtimeWindow.navigator.getGamepads === "function") {
      try {this.installFilterOn(this.runtimeWindow);}
      catch (error) {throw contractError(error);}
    }
  }

  getPortRoutingState(): RuntimePortRoutingSnapshotV1 {
    const sourceWin = this.frameMode === "SAME_ORIGIN_BLANK" && this.runtimeWindow ? this.runtimeWindow : window;
    const raw = captureRawGamepadSource(sourceWin)();
    this.ensureFilter();
    return this.inputFilter!.getPortRoutingState(raw);
  }

  setPaused(paused: boolean) {
    this.paused = paused;
    this.keyboardBridge?.setSuppressed(this.paused || this.suppressed);
  }

  attachRemoteGamepad(provider: () => readonly (Gamepad | null)[]): boolean {
    this.ensureFilter();
    this.inputFilter!.setRemoteGamepads(provider);
    if (!this.runtimeWindow || this.cleanupInputFilter) {return true;}
    try {this.installFilterOn(this.runtimeWindow); return true;}
    catch {this.inputFilter!.setRemoteGamepads(null); return false;}
  }

  detachRemoteGamepad() {
    this.inputFilter?.setRemoteGamepads(null);
  }

  releaseTouchGamepad() {
    this.touchGamepad?.releaseAll();
  }

  suspendTouchGamepad(state: RuntimeStateV1) {
    if (state === "CHECKPOINTING" && !this.suppressed) {return;}
    this.touchGamepad?.setSuspended(state !== "RUNNING" || this.suppressed);
  }

  dispose() {
    this.keyboardBridge?.stop();
    this.keyboardBridge = null;
    this.cleanupInputFilter?.();
    this.cleanupInputFilter = null;
    this.cleanupTouchInputFilter?.();
    this.cleanupTouchInputFilter = null;
    this.inputFilter = null;
    this.touchGamepad?.cleanup();
    this.touchGamepad = null;
    this.runtimeWindow = null;
  }

  private ensureFilter() {
    if (!this.inputFilter) {
      this.inputFilter = new RuntimeGamepadFilter(this.inputPolicy);
      if (this.inputMapping) {this.inputFilter.setInputMapping(this.inputMapping);}
      if (this.portRouting) {this.inputFilter.setPortRouting(this.portRouting);}
    }
  }

  private installFilterOn(runtimeWindow: Window) {
    if (this.inputFilter && !this.cleanupInputFilter) {
      this.cleanupInputFilter = installRuntimeGamepadFilter(runtimeWindow, this.inputFilter);
    }
  }
}
