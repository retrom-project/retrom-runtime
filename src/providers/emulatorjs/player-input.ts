import {RuntimeHostShortcuts} from "../../provider/host-shortcuts.js";
import {
  captureRawGamepadSource,
  installRuntimeGamepadFilter,
  RuntimeGamepadFilter,
  validInputFilterPolicy,
} from "../../provider/gamepad-filter.js";
import {validInputMapping, validPortRouting} from "../../provider/input-mapping.js";
import {focusRuntimeInput} from "../../provider/input-focus.js";
import {providerInputCapabilities} from "../../provider/input-capabilities.js";
import {PlayerRuntimeError} from "../../provider/errors.js";
import type {
  LaunchEnvelopeV1,
  RuntimeEventV1,
  RuntimeHostShortcutPolicyV1,
  RuntimeInputFilterPolicyV1,
  RuntimeInputMappingV1,
  RuntimePortRoutingSnapshotV1,
  RuntimePortRoutingV1,
  RuntimeStateV1,
} from "../../provider/module-api.js";
import {emulatorJsProviderDefinition} from "./catalog.js";
import type {EjsInstance} from "./emulator-instance.js";
import {EmulatorKeyboardMapper} from "./keyboard-mapper.js";

/** Owns all Host input policy installed in the EmulatorJS game realm. */
export class EmulatorPlayerInput {
  private readonly shortcuts: RuntimeHostShortcuts;
  private readonly keyboardMapper: EmulatorKeyboardMapper;
  private runtimeWindow: Window | null = null;
  private filter: RuntimeGamepadFilter | null = null;
  private cleanupFilter: (() => void) | null = null;
  private suppressed = false;
  private inputMapping: RuntimeInputMappingV1 | null = null;
  private portRouting: RuntimePortRoutingV1 | null = null;

  constructor(
    private readonly envelope: LaunchEnvelopeV1,
    private readonly signal: AbortSignal,
    private readonly state: () => RuntimeStateV1,
    emit: (event: RuntimeEventV1) => void,
    getInstance: () => EjsInstance | null = () => null,
  ) {
    this.shortcuts = new RuntimeHostShortcuts(providerInputCapabilities(emulatorJsProviderDefinition, envelope.runtime.targetId).hostShortcuts,
      shortcut => emit({type: "HOST_SHORTCUT", shortcut}), () => ["RUNNING", "PAUSED"].includes(state()) &&
        !this.runtimeWindow?.document.documentElement.classList.contains("retrom-native-panel-open"));
    this.keyboardMapper = new EmulatorKeyboardMapper(getInstance, () => state() === "RUNNING");
  }

  configureCore(core: string, gameUrl: string) {
    this.keyboardMapper.configureCore(core, gameUrl);
  }

  onReady() {
    this.keyboardMapper.clearNativeKeyboardBindings();
  }

  hasCustomMappingOrRouting() {
    return this.inputMapping !== null || this.portRouting !== null;
  }

  bind(runtimeWindow: Window) {
    this.runtimeWindow = runtimeWindow;
    this.shortcuts.bind(runtimeWindow);
    this.keyboardMapper.bind(runtimeWindow);
    this.ensureFilter();
    this.installFilter();
  }

  setHostShortcutPolicy(policy: RuntimeHostShortcutPolicyV1 | null) {
    this.assertActive(); this.shortcuts.setPolicy(policy);
  }

  setInputFilter(policy: RuntimeInputFilterPolicyV1 | null) {
    this.assertActive();
    if (!this.envelope.runtime.capabilities.inputFilter) {throw new PlayerRuntimeError("PLAYER_RUNTIME_CAPABILITY_UNSUPPORTED");}
    if (!validInputFilterPolicy(policy)) {throw new PlayerRuntimeError("PLAYER_RUNTIME_CONTRACT_INVALID");}
    this.suppressed = policy?.suppressInput === true;
    this.shortcuts.setSuppressed(this.suppressed);
    this.keyboardMapper.setSuppressed(this.suppressed);
    if (policy === null && !this.hasCustomMappingOrRouting()) {
      this.cleanupFilter?.(); this.cleanupFilter = null; this.filter = null; return;
    }
    this.ensureFilter(policy);
    this.filter?.setPolicy(policy);
    this.installFilter();
  }

  setInputMapping(mapping: RuntimeInputMappingV1 | null) {
    this.assertActive();
    if (mapping !== null && !validInputMapping(mapping)) {throw new PlayerRuntimeError("PLAYER_RUNTIME_CONTRACT_INVALID");}
    this.inputMapping = mapping;
    this.keyboardMapper.setInputMapping(mapping);
    this.ensureFilter();
    this.filter?.setInputMapping(mapping);
    this.installFilter();
  }

  setPortRouting(routing: RuntimePortRoutingV1 | null) {
    this.assertActive();
    if (routing !== null && !validPortRouting(routing)) {throw new PlayerRuntimeError("PLAYER_RUNTIME_CONTRACT_INVALID");}
    this.portRouting = routing;
    this.keyboardMapper.setRemoteOwnedPorts(routing?.remoteOwnedPorts ?? []);
    this.ensureFilter();
    this.filter?.setPortRouting(routing);
    this.installFilter();
  }

  getPortRoutingState(): RuntimePortRoutingSnapshotV1 {
    const raw = this.runtimeWindow ? captureRawGamepadSource(this.runtimeWindow)() : [];
    this.ensureFilter();
    return this.filter!.getPortRoutingState(raw);
  }

  releaseKeys() {
    this.keyboardMapper.releaseAll();
  }

  focus(instance: Pick<EjsInstance, "canvas" | "elements"> | null, respectSuppression = false) {
    if (respectSuppression && this.suppressed) {return;}
    const canvas = instance?.canvas ?? null;
    const parent = instance?.elements?.parent ?? this.runtimeWindow?.document.querySelector<HTMLElement>(".ejs_parent") ?? null;
    focusRuntimeInput(canvas && (!parent || parent.contains(canvas)) ? canvas : parent ?? canvas, this.runtimeWindow);
  }

  stop() {
    this.shortcuts.stop(); this.keyboardMapper.stop(); this.cleanupFilter?.(); this.cleanupFilter = null;
    this.filter = null; this.suppressed = false; this.runtimeWindow = null;
  }

  private ensureFilter(policy: RuntimeInputFilterPolicyV1 | null = null) {
    if (!this.filter && (policy !== null || this.hasCustomMappingOrRouting())) {
      this.filter = new RuntimeGamepadFilter(policy, {suppressRemoteSlots: true});
      if (this.inputMapping) {this.filter.setInputMapping(this.inputMapping);}
      if (this.portRouting) {this.filter.setPortRouting(this.portRouting);}
    }
  }

  private installFilter() {
    if (this.runtimeWindow && this.filter && !this.cleanupFilter) {
      try {this.cleanupFilter = installRuntimeGamepadFilter(this.runtimeWindow, this.filter);}
      catch (cause) {throw new PlayerRuntimeError("PLAYER_RUNTIME_CONTRACT_INVALID", {cause});}
    }
  }

  private assertActive() {
    if (this.signal.aborted || ["FAILED", "EXITING", "EXITED"].includes(this.state())) {
      throw new PlayerRuntimeError("PLAYER_RUNTIME_CONTRACT_INVALID");
    }
  }
}
