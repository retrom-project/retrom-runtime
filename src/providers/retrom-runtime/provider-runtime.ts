import {StartupInteraction} from "../../provider/startup-interaction.js";
import {installCoreAssetFetch} from "../../provider/core-asset-fetch.js";
import {bindTargetContent} from "../../provider/target-content.js";
import {RuntimeHostShortcuts} from "../../provider/host-shortcuts.js";
import {createRuntimeFailure, RuntimeFailureError} from "../../provider/failure.js";
import {StartupTasks} from "../../provider/startup.js";
import {ProviderContentOwner} from "../../provider/content-owner.js";
import {retromRuntimeProviderDefinition} from "./catalog.js";
import {ContentIOError} from "../../content-io/errors.js";
import {decodeStoredCheckpoint, encodeStoredCheckpoint, nativeCheckpointFormat} from "../../provider/checkpoint-storage.js";
import {startInputDiagnostics} from "../../provider/input-diagnostics.js";
import {RuntimeAudioDiagnosticsController} from "../../provider/audio-diagnostics.js";
import {RuntimeMultiplayerController} from "../../provider/remote-gamepad.js";
import {RuntimeNetworkDiagnosticsController} from "../../provider/network-diagnostics.js";
import type {RuntimeInputDiagnosticsV1} from "../../provider/module-api.js";
import type {MountedRuntimeAdapter, RuntimeProgressReporter, RuntimeExitReporter} from "../../internal-adapter.js";
import type {RuntimeCheckpoint} from "../../contract.js";
import type {
  AssetIndexV1, LaunchEnvelopeV1, PlayerRuntimeV1, RuntimeCheckpointAvailabilityV1, RuntimeCheckpointV1, RuntimeCheckpointRequestV1, RuntimeFinalSnapshotV1, RuntimeNativeSaveCapabilitiesV1,
  RuntimeEventV1, RuntimeHostShortcutPolicyV1, RuntimeHostShortcutV1, RuntimeHostV1, RuntimeInputFilterPolicyV1,
  RuntimeRenderResolutionV1, RuntimeStateV1, RuntimeVideoModeV1,
} from "../../provider/module-api.js";
import {resolveRenderResolutionMode} from "../../provider/render-resolution.js";
import {PlayerRuntimeError} from "../../provider/errors.js";
import {focusRuntimeInput} from "../../provider/input-focus.js";
import {providerInputCapabilities} from "../../provider/input-capabilities.js";
import {RuntimeGamepadFilter, installRuntimeGamepadFilter} from "../../provider/gamepad-filter.js";
import {installTouchGamepad, type TouchGamepad} from "../../provider/touch-gamepad.js";
import {installRuntimeFrameSurface, type RuntimeFrameSurface} from "./frame-surface.js";
import {mountTargetAdapter} from "./target-adapter.js";

export function createRetromRuntimePlayer(
  envelope: LaunchEnvelopeV1, host: RuntimeHostV1, assetIndex: AssetIndexV1,
): PlayerRuntimeV1 {
  return new RetromRuntimePlayer(envelope, host, assetIndex);
}

class RetromRuntimePlayer implements PlayerRuntimeV1 {
  private readonly networkDiagnostics = new RuntimeNetworkDiagnosticsController(() => this.contentOwner.cacheBackend);
  private readonly contentOwner = new ProviderContentOwner((error) => {void this.fail(error);},
    diagnostic => {this.networkDiagnostics.recordContentDiagnostic(diagnostic); this.startup.reportNetworkBytes(diagnostic.counts.networkBytes); this.host.reportDiagnostic({code: "CONTENT_IO_METRICS", message: JSON.stringify(diagnostic)});},
    state => {this.networkDiagnostics.setNetworkWaiting(state === "WAITING"); if (!this.stopping()) {this.emit({type: "CONTENT_NETWORK", state});}},
    stats => this.networkDiagnostics.recordPreloadStats(stats));
  private readonly startup: StartupTasks;
  private readonly startupInteraction = new StartupInteraction(event => this.emit(event));
  private readonly listeners = new Set<(event: RuntimeEventV1) => void>();
  private state: RuntimeStateV1 = "CREATED";
  private adapter: MountedRuntimeAdapter | null = null;
  private startupSession: Pick<MountedRuntimeAdapter, "exit"> | null = null;
  private exitPromise: Promise<void> | null = null;
  private finalSnapshotPromise: Promise<void> | null = null;
  private operationTail: Promise<void> = Promise.resolve();
  private availabilityTimer: number | null = null;
  private lastAvailability: RuntimeCheckpointAvailabilityV1 = {available: false, reason: "NOT_READY"};
  private inputDiagnostics: RuntimeInputDiagnosticsV1 | null = null;
  private readonly multiplayer = new RuntimeMultiplayerController();
  private readonly audioDiagnostics = new RuntimeAudioDiagnosticsController();
  private readonly hostShortcuts: RuntimeHostShortcuts;
  private shortcutPolicy: RuntimeHostShortcutPolicyV1 | null = null;
  private runtimeWindow: Window | null = null;
  private inputFilter: RuntimeGamepadFilter | null = null;
  private touchGamepad: TouchGamepad | null = null;
  private cleanupTouchInputFilter: (() => void) | null = null;
  private inputPolicy: RuntimeInputFilterPolicyV1 | null = null;
  private cleanupInputFilter: (() => void) | null = null;
  private frameSurface: RuntimeFrameSurface | null = null;
  private cleanupCoreFetch: (() => void) | null = null;

  constructor(
    private readonly envelope: LaunchEnvelopeV1,
    private readonly host: RuntimeHostV1,
    private readonly assetIndex: AssetIndexV1,
  ) {
    this.hostShortcuts = new RuntimeHostShortcuts(this.getInputCapabilities().hostShortcuts,
      shortcut => this.emit({type: "HOST_SHORTCUT", shortcut}), () => this.state === "RUNNING" || this.state === "PAUSED");
    this.startup = new StartupTasks(event => this.emit(event), host.signal);
    host.signal.addEventListener("abort", this.abort, {once: true});
  }

  async mount(target: HTMLElement) {
    if (this.state !== "CREATED") {throw contractError();}
    try {
      this.assertActive();
      this.transition("MOUNTING");
      const restorePayload = await (this.envelope.restore ? this.startup.run("RESTORE_LOAD", () => this.loadRestore()) : this.loadRestore());
      this.assertActive();
      const frameMode = this.envelope.runtime.capabilities.frameMode;
      const frame = frameMode === "NONE"
        ? null
        : await this.startup.run("ENVIRONMENT", () => this.host.mountFrame(target, {resourceRole: frameMode === "SAME_ORIGIN_BLANK" ? null : "game"}));
      this.assertActive();
      const runtimeWindow = frame?.contentWindow as Window | undefined ?? window;
      this.runtimeWindow = runtimeWindow;
      if (frameMode !== "ISOLATED_ORIGIN_RESOURCE") {
        this.audioDiagnostics.observe(runtimeWindow);
        this.networkDiagnostics.observeWindow(runtimeWindow);
        this.hostShortcuts.bind(runtimeWindow);
      }
      const runtimeTarget = frameMode === "SAME_ORIGIN_BLANK"
        ? (this.frameSurface = installRuntimeFrameSurface(runtimeWindow, () => this.adapter?.getCanvas() ?? null,
          () => this.adapter?.canvasLayout === "CORE", () => this.adapter?.getDisplayAspectRatio?.() ?? null,
          this.envelope.runtime.capabilities.videoModes.includes("pixel") ? "pixelated" : "auto")).target
        : target;
      this.installInputFilter(runtimeWindow, frameMode);
      const declaration = retromRuntimeProviderDefinition.targets.find((entry) => entry.id === this.envelope.runtime.targetId);
      if (!declaration) {throw contractError();}
      this.assertActive();
      const contentSession = await this.contentOwner.start(declaration, this.envelope, this.assetIndex, this.host.contentLoading,
        (loadedBytes, totalBytes) => this.emit({type: "LOAD_PROGRESS", loadedBytes, totalBytes}), this.startup);
      this.assertActive();
      if (contentSession && frameMode !== "ISOLATED_ORIGIN_RESOURCE") {
        this.cleanupCoreFetch = installCoreAssetFetch(runtimeWindow, {assetIndex: this.assetIndex,
          contentSession: bindTargetContent(contentSession, declaration, this.startup)}, this.envelope.runtime.runtimeBaseUrl, this.contentOwner.signal);
      }
      const adapter = await this.startup.run("GAME_START", () => mountTargetAdapter(this.envelope, runtimeTarget, {
        startup: this.startup,
        requestStartupInteraction: this.startupInteraction.request,
        registerStartupSession: session => {
          if (this.stopping()) {void session.exit().catch(error => this.reportCleanupFailure(error));}
          else {this.startupSession = session;}
        },
        assetIndex: this.assetIndex, contentSession,
        touchGamepadEnabled: this.host.touchGamepadEnabled ?? true,
        storageOwner: this.host.storageOwner,
        touchStickMode: this.touchStickMode,
        renderResolution: this.envelope.runtime.capabilities.renderResolutions?.length
          ? resolveRenderResolutionMode(this.envelope.runtime.capabilities.renderResolutions, this.host.renderResolution)
          : undefined,
        signal: this.host.signal,
        reportFailure: (error) => {void this.fail(error);},
        frame: frame?.element,
        frameWindow: runtimeWindow,
        restorePayload,
        onDiagnostic: (diagnostic) => this.host.reportDiagnostic({
          code: providerDiagnosticCode(diagnostic.runtime), message: diagnostic.message,
        }),
        reportProgress: this.reportProgress,
        reportExitRequested: this.reportExitRequested,
      }), {summary: true});
      if (this.stopping() || this.host.signal.aborted) {
        try {await adapter.exit();} catch (error) {this.reportCleanupFailure(error);}
        this.assertActive();
      }
      this.adapter = adapter;
      this.startupSession = null;
      this.installTouchGamepad(adapter, runtimeWindow, frameMode);
      await this.applyMountedInputPolicy(adapter, frameMode);
      this.frameSurface?.refresh();
      this.startup.completePreparations();
      this.startup.stop();
      this.transition("RUNNING");
      this.focusMountedInput(adapter, frameMode);
      this.refreshAvailability();
      this.availabilityTimer = window.setInterval(this.pollAvailability, 250);
    } catch (error) {
      if (isAbort(error)) {await this.exit();} else {await this.fail(error);}
      throw stableError(error);
    }
  }

  private focusMountedInput(adapter: MountedRuntimeAdapter, frameMode: string) {
    if (frameMode === "ISOLATED_ORIGIN_RESOURCE" || this.inputPolicy?.suppressInput) {return;}
    focusRuntimeInput(adapter.getCanvas(), this.runtimeWindow);
  }

  private async applyMountedInputPolicy(adapter: MountedRuntimeAdapter, frameMode: string) {
    adapter.gamepadCursor?.setInputPolicy(this.inputPolicy);
    if ((frameMode === "ISOLATED_ORIGIN_RESOURCE" || adapter.setInputFilter) && this.inputPolicy !== null) {
      if (!adapter.setInputFilter) {throw contractError();}
      await adapter.setInputFilter(this.inputPolicy);
      this.assertActive();
    }
    if (frameMode === "ISOLATED_ORIGIN_RESOURCE" && this.shortcutPolicy !== null) {
      if (!adapter.setHostShortcutPolicy) {throw contractError();}
      await adapter.setHostShortcutPolicy(this.shortcutPolicy, this.reportHostShortcut);
      this.assertActive();
    }
  }

  /** The on-screen pad feeds the same-origin gamepad filter; isolated realms own their own input. */
  private installTouchGamepad(adapter: MountedRuntimeAdapter, runtimeWindow: Window, frameMode: string) {
    if (!adapter.touchGamepad || frameMode !== "SAME_ORIGIN_BLANK" || !this.inputFilter) {return;}
    const {inputWindow = runtimeWindow, ...settings} = adapter.touchGamepad === true ? {} : adapter.touchGamepad;
    if (inputWindow !== runtimeWindow) {
      this.cleanupTouchInputFilter = installRuntimeGamepadFilter(inputWindow, this.inputFilter);
    }
    this.touchGamepad = installTouchGamepad(inputWindow, {
      ...settings, enabled: this.host.touchGamepadEnabled ?? true, stickMode: this.touchStickMode,
    });
    this.inputFilter.setTouchGamepad(this.touchGamepad);
    this.suspendTouchGamepad();
  }

  private installInputFilter(runtimeWindow: Window, frameMode: string) {
    if (frameMode !== "SAME_ORIGIN_BLANK") {return;}
    if (frameMode === "SAME_ORIGIN_BLANK" && typeof runtimeWindow.navigator.getGamepads === "function") {
      this.inputFilter ??= new RuntimeGamepadFilter(this.inputPolicy);
    }
    if (this.inputFilter) {this.cleanupInputFilter = installRuntimeGamepadFilter(runtimeWindow, this.inputFilter);}
  }

  private async loadRestore() {
    const payload = await this.host.loadRestore(this.envelope.restore);
    if (!payload || !this.envelope.restore) {return payload;}
    return decodeStoredCheckpoint(payload, this.envelope.restore.format,
      this.envelope.runtime.checkpoint?.maxBytes ?? 0, this.host.signal);
  }

  pause() {return this.enqueue(() => this.changePause("PAUSED"));}
  resume() {return this.enqueue(() => this.changePause("RUNNING"));}

  get requestClose(): (() => Promise<void>) | undefined {
    if (!this.adapter?.requestClose) {return undefined;}
    return () => this.enqueue(async () => {
      const adapter = this.requireAdapter();
      if (!adapter.requestClose || this.state !== "RUNNING" && this.state !== "PAUSED") {throw contractError();}
      await adapter.requestClose();
      // Dispatch may synchronously accept closure in another adapter. Never
      // revive that instance; only a live confirmation/refusal resumes input.
      if (this.stopping()) {return;}
      this.transition("RUNNING");
      focusRuntimeInput(adapter.getCanvas(), this.runtimeWindow);
      this.refreshAvailability();
    });
  }

  checkpoint(request?: RuntimeCheckpointRequestV1) {
    return this.enqueue(async () => {
      this.requireCapability("checkpoint");
      const contract = this.envelope.runtime.checkpoint;
      const adapter = this.requireAdapter();
      if (!contract) {throw contractError();}
      const native = contract.semantics === "GAME_SAVE";
      const intent = request?.intent ?? (native ? "EXPORT" : "CAPTURE");
      if (intent !== "CAPTURE" && intent !== "EXPORT" || !native && intent !== "CAPTURE") {throw contractError();}
      const availability = this.getCheckpointAvailability();
      const allowed = native && intent === "CAPTURE"
        ? availability.save?.capture === "RUNTIME" && availability.save.captureAvailable
        : availability.available;
      if (!allowed) {throw contractError();}
      const previous = this.state;
      this.transition("CHECKPOINTING");
      this.refreshAvailability();
      try {
        const checkpoint = await adapter.checkpoint({intent});
        this.assertActive();
        const saved = await this.storeCheckpoint(this.validateCheckpoint(checkpoint));
        this.assertActive(); return saved;
      } finally {
        if (this.state === "CHECKPOINTING") {
          this.transition(previous);
          this.refreshAvailability();
        }
      }
    });
  }

  screenshot() {
    return this.enqueue(async () => {
      this.requireCapability("screenshot");
      const screenshot = await this.requireAdapter().screenshot();
      this.assertActive();
      if (!screenshot.size) {throw new Error("PLAYER_SCREENSHOT_UNAVAILABLE");}
      return screenshot;
    });
  }

  acknowledgeCheckpoint(checkpoint: RuntimeCheckpointV1) {
    return this.enqueue(async () => {
      const adapter = this.requireAdapter();
      if (this.envelope.runtime.checkpoint?.semantics !== "GAME_SAVE" || !adapter.acknowledgeCheckpoint) {
        throw capabilityError();
      }
      const contract = this.envelope.runtime.checkpoint!;
      if (!contract.readFormats.includes(checkpoint.format)) {throw contractError();}
      const bytes = await decodeStoredCheckpoint(checkpoint.bytes, checkpoint.format, contract.maxBytes, this.host.signal);
      this.assertActive();
      await adapter.acknowledgeCheckpoint({...checkpoint, bytes, format: nativeCheckpointFormat(contract.writeFormat)});
      this.assertActive();
      this.refreshAvailability();
    });
  }

  async respondToStartupInteraction(id: string, choiceId: string) {
    if (this.state !== "MOUNTING") {throw contractError();}
    this.startupInteraction.respond(id, choiceId);
  }

  exit() {
    this.startupInteraction.cancel();
    this.startup.stop(this.state === "FAILED");
    if (this.exitPromise) {return this.exitPromise;}
    const failed = this.state === "FAILED";
    // Store the shared promise before publishing a state event: a Host listener may reenter exit.
    this.exitPromise = Promise.resolve().then(() => this.performExit(failed));
    if (!failed) {this.transition("EXITING");}
    this.refreshAvailability();
    return this.exitPromise;
  }

  getState() {return this.state;}
  getCapabilities() {return this.envelope.runtime.capabilities;}
  getInputCapabilities() {return providerInputCapabilities(retromRuntimeProviderDefinition, this.envelope.runtime.targetId);}
  getCheckpointAvailability() {return this.refreshAvailability();}
  getCanvas() {return this.adapter?.getCanvas() ?? null;}
  getGamepadCursor() {return this.adapter?.gamepadCursor ?? null;}
  getTouchGamepad() {return this.touchGamepad ?? this.adapter?.getTouchGamepad?.() ?? null;}
  /** The stick mode applies to whichever touch pad this launch renders and stays fixed until the next launch. */
  getTouchStick() {
    if (this.touchGamepad) {return {getState: () => ({mode: this.touchStickMode})};}
    return this.adapter?.getTouchStick?.() ?? null;
  }
  private get touchStickMode() {return this.host.touchStickMode ?? "FLOATING";}
  getFrameCount() {
    if (!this.envelope.runtime.capabilities.frameCounter) {return null;}
    const value = this.adapter?.getFrameCount() ?? null;
    return value !== null && Number.isSafeInteger(value) && value >= 0 ? value : null;
  }

  getGameEditor() {
    if (this.state !== "RUNNING" && this.state !== "PAUSED") {return null;}
    return this.adapter?.gameEditor ?? null;
  }

  setVolume(value: number) {
    return this.enqueue(async () => {
      this.requireCapability("volume");
      if (!Number.isFinite(value) || value < 0 || value > 1) {throw contractError();}
      const adapter = this.requireAdapter();
      if (!adapter.setVolume) {throw capabilityError();}
      await adapter.setVolume(value);
      this.assertActive();
    });
  }

  setVideoMode(mode: RuntimeVideoModeV1) {
    return this.enqueue(async () => {
      if (!this.envelope.runtime.capabilities.videoModes.includes(mode)) {throw capabilityError();}
      const adapter = this.requireAdapter();
      const canvas = adapter.getCanvas();
      if (canvas) {
        canvas.style.setProperty("image-rendering", mode === "pixel" ? "pixelated" : "auto", "important");
        if (adapter.setVideoMode) {
          await adapter.setVideoMode(mode);
          this.assertActive();
        }
      } else {
        if (!adapter.setVideoMode) {throw capabilityError();}
        await adapter.setVideoMode(mode);
        this.assertActive();
      }
    });
  }

  setRenderResolution(mode: RuntimeRenderResolutionV1) {
    return this.enqueue(async () => {
      if (!this.envelope.runtime.capabilities.renderResolutions?.includes(mode)) {throw capabilityError();}
      const adapter = this.requireAdapter();
      if (!adapter.setRenderResolution) {throw capabilityError();}
      await adapter.setRenderResolution(mode);
      this.assertActive();
    });
  }

  async openNativeSettings(_panel: "controls" | "display" | "core") {throw capabilityError();}
  async closeNativeSettings() {throw capabilityError();}

  async setHostShortcutPolicy(policy: RuntimeHostShortcutPolicyV1 | null) {
    this.assertActive();
    this.hostShortcuts.setPolicy(policy);
    this.shortcutPolicy = policy ? {...policy} : null;
    if (this.envelope.runtime.capabilities.frameMode === "ISOLATED_ORIGIN_RESOURCE" && this.adapter) {
      if (!this.adapter.setHostShortcutPolicy) {throw contractError();}
      await this.adapter.setHostShortcutPolicy(this.shortcutPolicy, this.reportHostShortcut);
      this.assertActive();
    }
  }
  private readonly reportHostShortcut = (shortcut: RuntimeHostShortcutV1) => this.hostShortcuts.receive(shortcut);

  async setInputFilter(policy: RuntimeInputFilterPolicyV1 | null) {
    this.requireCapability("inputFilter");
    this.assertActive();
    if (!validInputFilterPolicy(policy)) {throw contractError();}
    this.hostShortcuts.setSuppressed(policy?.suppressInput === true);
    this.inputPolicy = policy ? {...policy} : null;
    this.suspendTouchGamepad();
    this.adapter?.gamepadCursor?.setInputPolicy(policy);
    if (this.adapter?.setInputFilter) {
      await this.adapter.setInputFilter(this.inputPolicy);
      this.assertActive();
    }
    if (this.envelope.runtime.capabilities.frameMode === "ISOLATED_ORIGIN_RESOURCE") {
      if (this.adapter && !this.adapter.setInputFilter) {throw contractError();}
      return;
    }
    if (this.inputFilter) {this.inputFilter.setPolicy(policy);}
    else {this.inputFilter = new RuntimeGamepadFilter(policy);}
    if (this.runtimeWindow && !this.cleanupInputFilter) {
      try {this.cleanupInputFilter = installRuntimeGamepadFilter(this.runtimeWindow, this.inputFilter);}
      catch (error) {throw contractError(error);}
    }
  }

  startInputDiagnostics() {
    this.inputDiagnostics?.stop();
    this.inputDiagnostics = this.adapter?.startInputDiagnostics?.() ??
      startInputDiagnostics(this.runtimeWindow ?? window, () => this.getCanvas());
    return this.inputDiagnostics;
  }

  startAudioDiagnostics() {return this.audioDiagnostics.start(this.adapter?.startAudioDiagnostics);}
  startNetworkDiagnostics() {return this.networkDiagnostics.start(this.adapter?.startNetworkDiagnostics);}
  async captureMediaStream(options?: {fps?: number}) {this.requireAdapter(); return this.multiplayer.captureMediaStream(this.envelope.runtime.capabilities, () => this.getCanvas(), this.audioDiagnostics, options);}
  getMultiplayerInput() {return this.adapter && (this.state === "RUNNING" || this.state === "PAUSED") ? this.multiplayer.getInput(this.envelope.runtime.capabilities, provider => this.attachRemoteGamepad(provider), () => (this.runtimeWindow ?? window).performance.now()) : null;}

  subscribe(listener: (event: RuntimeEventV1) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private readonly abort = () => {this.contentOwner.force(); void this.exit().catch((error) => this.reportCleanupFailure(error));};
  private readonly reportProgress: RuntimeProgressReporter = (progress) => {
    if (this.state !== "MOUNTING" || !validProgress(progress)) {return;}
    this.emit({type: "LOAD_PROGRESS", loadedBytes: progress.loadedBytes, totalBytes: progress.totalBytes});
  };
  private readonly reportExitRequested: RuntimeExitReporter = (snapshot) => {
    if (this.stopping()) {return;}
    const exiting = this.exit();
    this.finalSnapshotPromise = this.emitFinalSnapshot(snapshot).catch(error => this.reportCleanupFailure(error));
    void exiting.catch((error) => this.reportCleanupFailure(error));
  };
  private async emitFinalSnapshot(snapshot: Parameters<RuntimeExitReporter>[0]) {
    let finalSnapshot: RuntimeFinalSnapshotV1 | undefined;
    if (snapshot) {
      try {
        if (this.envelope.runtime.checkpoint?.semantics !== "GAME_SAVE") {throw contractError();}
        const checkpoint = this.validateCheckpoint(snapshot.checkpoint);
        const screenshot = snapshot.screenshot;
        if (screenshot !== null && !validScreenshotImage(screenshot)) {throw contractError();}
        finalSnapshot = {checkpoint: await this.storeCheckpoint(checkpoint), screenshot};
      } catch {
        this.host.reportDiagnostic({code: "RETROM_RUNTIME_FINAL_SAVE_INVALID", message: "Final native save did not match the checkpoint contract"});
      }
    }
    this.emit({type: "EXIT_REQUESTED", ...(finalSnapshot ? {finalSnapshot} : {})});
  }
  private readonly pollAvailability = () => {
    if (this.state !== "RUNNING" && this.state !== "PAUSED") {return;}
    try {this.refreshAvailability();} catch (error) {void this.fail(error);}
  };

  private async changePause(next: "PAUSED" | "RUNNING") {
    this.requireCapability("pause");
    const adapter = this.requireAdapter();
    if (this.state === next) {return;}
    try {
      if (next === "PAUSED") {this.multiplayer.releaseAll();}
      await (next === "PAUSED" ? adapter.pause() : adapter.resume());
      this.assertActive();
      if (next === "RUNNING") {focusRuntimeInput(adapter.getCanvas(), this.runtimeWindow);}
      this.transition(next);
    } catch (error) {
      if (!this.stopping()) {await this.fail(error);}
      throw stableError(error);
    }
  }

  private enqueue<T>(operation: () => Promise<T>) {
    const pending = this.operationTail.then(() => {this.assertActive(); return operation();});
    this.operationTail = pending.then(() => undefined, () => undefined);
    return pending;
  }

  private async performExit(failed: boolean) {
    this.hostShortcuts.stop();
    if (this.availabilityTimer !== null) {window.clearInterval(this.availabilityTimer);}
    this.availabilityTimer = null;
    this.inputDiagnostics?.stop();
    this.inputDiagnostics = null;
    const adapter = this.adapter ?? this.startupSession;
    this.adapter = null;
    this.startupSession = null;
    let failure: unknown;
    try {await adapter?.exit();} catch (error) {failure = error;}
    finally {
      this.host.signal.removeEventListener("abort", this.abort);
      this.multiplayer.dispose(() => this.inputFilter?.setRemoteGamepads(null));
      this.cleanupInputFilter?.();
      this.cleanupTouchInputFilter?.(); this.cleanupTouchInputFilter = null;
      this.cleanupInputFilter = null;
      this.inputFilter = null;
      this.touchGamepad?.cleanup();
      this.touchGamepad = null;
      this.frameSurface?.cleanup();
      this.frameSurface = null;
      this.audioDiagnostics.dispose();
      this.networkDiagnostics.dispose();
      this.runtimeWindow = null;
      await this.finalSnapshotPromise;
      this.cleanupCoreFetch?.(); this.cleanupCoreFetch = null;
      await this.contentOwner.close();
      if (!failed) {this.transition("EXITED");}
      this.listeners.clear();
    }
    if (failure) {throw stableError(failure);}
  }

  private async fail(error: unknown) {
    if (this.stopping()) {return;}
    const failure = createRuntimeFailure(stableError(error).message, error, this.state === "RUNNING" || this.state === "PAUSED" ? "PLAYING" : "STARTUP");
    this.transition("FAILED");
    this.contentOwner.force(error instanceof ContentIOError ? error : new ContentIOError("INTERNAL", {cause: error}));
    this.emit({type: "FATAL_ERROR", failure});
    this.host.reportDiagnostic({code: failure.code, message: JSON.stringify(failure)});
    try {await this.exit();} catch (cleanupError) {this.reportCleanupFailure(cleanupError);}
  }

  private reportCleanupFailure(error: unknown) {
    this.host.reportDiagnostic({code: "RETROM_RUNTIME_CLEANUP_FAILED", message: stableError(error).message});
  }

  private requireAdapter() {
    this.assertActive();
    if (!this.adapter || this.state !== "RUNNING" && this.state !== "PAUSED") {throw contractError();}
    return this.adapter;
  }

  private requireCapability(capability: "pause" | "checkpoint" | "screenshot" | "volume" | "inputFilter") {
    if (!this.envelope.runtime.capabilities[capability]) {throw capabilityError();}
  }

  private assertActive() {
    if (this.host.signal.aborted || this.stopping()) {throw new DOMException("Aborted", "AbortError");}
  }

  private attachRemoteGamepad(provider: () => readonly (Gamepad | null)[]) {
    this.inputFilter ??= new RuntimeGamepadFilter(this.inputPolicy);
    this.inputFilter.setRemoteGamepads(provider);
    if (!this.runtimeWindow || this.cleanupInputFilter) {return true;}
    try {this.cleanupInputFilter = installRuntimeGamepadFilter(this.runtimeWindow, this.inputFilter); return true;}
    catch {this.inputFilter.setRemoteGamepads(null); return false;}
  }

  private stopping() {return this.state === "EXITING" || this.state === "EXITED" || this.state === "FAILED";}

  private refreshAvailability(): RuntimeCheckpointAvailabilityV1 {
    const next = this.currentAvailability();
    if (next.available !== this.lastAvailability.available || next.reason !== this.lastAvailability.reason ||
      next.revision !== this.lastAvailability.revision || next.save?.capture !== this.lastAvailability.save?.capture ||
      next.save?.restore !== this.lastAvailability.save?.restore || next.save?.captureAvailable !== this.lastAvailability.save?.captureAvailable ||
      next.save?.dataKind !== this.lastAvailability.save?.dataKind) {
      this.lastAvailability = next;
      this.emit({type: "CHECKPOINT_AVAILABILITY_CHANGED", availability: next});
    }
    return next;
  }

  private currentAvailability(): RuntimeCheckpointAvailabilityV1 {
    if (!this.envelope.runtime.capabilities.checkpoint) {return {available: false, reason: "UNSUPPORTED"};}
    if (this.state === "FAILED") {return {available: false, reason: "FAILED"};}
    if (this.state === "CHECKPOINTING") {return {available: false, reason: "BUSY"};}
    if (!this.adapter || this.state !== "RUNNING" && this.state !== "PAUSED") {
      return {available: false, reason: "NOT_READY"};
    }
    const value = this.adapter.getCheckpointAvailability();
    if (!validNativeSave(value.save, this.envelope.runtime.checkpoint?.semantics === "GAME_SAVE")) {
      return {available: false, reason: "FAILED"};
    }
    if (value.available === true && value.blocker === null || value.available === false && value.blocker !== null) {
      return {available: value.available, reason: value.blocker,
        ...(value.available && value.revision ? {revision: value.revision} : {}), ...(value.save ? {save: {...value.save}} : {})};
    }
    return {available: false, reason: "FAILED"};
  }

  private validateCheckpoint(checkpoint: RuntimeCheckpoint): RuntimeCheckpointV1 {
    const contract = this.envelope.runtime.checkpoint;
    if (!contract || !isUint8Array(checkpoint.bytes) || checkpoint.bytes.byteLength < 1 ||
      checkpoint.bytes.byteLength > contract.maxBytes || checkpoint.format !== nativeCheckpointFormat(contract.writeFormat) ||
      !validCheckpointScreenshot(checkpoint.screenshot)) {throw contractError();}
    return {bytes: Uint8Array.from(checkpoint.bytes), format: checkpoint.format, metadata: null,
      ...(checkpoint.screenshot ? {screenshot: checkpoint.screenshot} : {})};
  }

  private async storeCheckpoint(checkpoint: RuntimeCheckpointV1): Promise<RuntimeCheckpointV1> {
    const contract = this.envelope.runtime.checkpoint!;
    return {...checkpoint, bytes: await encodeStoredCheckpoint(checkpoint.bytes, contract.writeFormat, contract.maxBytes, this.host.signal),
      format: contract.writeFormat};
  }

  private transition(next: RuntimeStateV1) {
    if (next === this.state) {return;}
    const previous = this.state;
    this.state = next;
    if (next === "CHECKPOINTING") {this.touchGamepad?.releaseAll();}
    this.adapter?.gamepadCursor?.setSuspended(next !== "RUNNING");
    this.suspendTouchGamepad();
    this.emit({type: "STATE_CHANGED", previous, state: next});
  }

  private emit(event: RuntimeEventV1) {for (const listener of this.listeners) {listener(event);}}

  private suspendTouchGamepad() {
    // Background native-save exports retain the previous visibility, including a paused game's hidden pad.
    if (this.state === "CHECKPOINTING" && !this.inputPolicy?.suppressInput) {return;}
    this.touchGamepad?.setSuspended(this.state !== "RUNNING" || this.inputPolicy?.suppressInput === true);
  }
}

function validNativeSave(value: RuntimeNativeSaveCapabilitiesV1 | undefined, native: boolean) {
  return value === undefined || native && ["RUNTIME", "IN_GAME"].includes(value.capture) &&
    ["AUTOMATIC", "IN_GAME"].includes(value.restore) && typeof value.captureAvailable === "boolean" &&
    (value.capture === "RUNTIME" || !value.captureAvailable) &&
    (value.dataKind === undefined || value.dataKind === "PROGRESS" || value.dataKind === "STORAGE");
}
function providerDiagnosticCode(runtime: string) {
  const suffix = runtime.toUpperCase().replace(/[^A-Z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "").slice(0, 96);
  return suffix ? `RETROM_RUNTIME_${suffix}` : "RETROM_RUNTIME_DIAGNOSTIC";
}
function isUint8Array(value: unknown): value is Uint8Array {
  return ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === "[object Uint8Array]";
}
function validInputFilterPolicy(value: RuntimeInputFilterPolicyV1 | null) {
  return value === null || typeof value.suppressInput === "boolean" &&
    (value.activeGamepadIndex === null || Number.isSafeInteger(value.activeGamepadIndex) &&
      value.activeGamepadIndex >= 0 && value.activeGamepadIndex <= 255);
}
function validProgress(value: {loadedBytes: number; totalBytes: number | null}) {
  return Number.isSafeInteger(value.loadedBytes) && value.loadedBytes >= 0 &&
    (value.totalBytes === null || Number.isSafeInteger(value.totalBytes) && value.totalBytes >= value.loadedBytes);
}
function isAbort(error: unknown) {return error instanceof DOMException && error.name === "AbortError";}
function stableError(error: unknown) {
  if (isAbort(error)) {return error as DOMException;}
  if (error instanceof RuntimeFailureError && /^[A-Z][A-Z0-9_]{1,127}$/u.test(error.code)) {return error;}
  if (error instanceof Error && /^(?:CONTENT_IO|RUNTIME|CHECKPOINT|PLAYER|PROVIDER|RPG|ONS|KIRIKIRI|BUTTERSCOTCH|TYRANOSCRIPT|WASM4|J2ME|SCUMMVM|FANTASY|WEBMSX|PX68K|NP2KAI|OPENBOR|NXENGINE|VMRP|LOVE|BGI|OPENSHIINA|SOFTPAL|WOLF|PCSX2)_[A-Z0-9_]+$/u.test(error.message)) {
    return error;
  }
  return new Error("RUNTIME_FAILED");
}
function contractError(cause?: unknown) {return new PlayerRuntimeError("PLAYER_RUNTIME_CONTRACT_INVALID", {cause});}
function capabilityError() {return new PlayerRuntimeError("PLAYER_RUNTIME_CAPABILITY_UNSUPPORTED");}

function validScreenshotImage(value: unknown): value is Blob {
  return Object.prototype.toString.call(value) === "[object Blob]" && (value as Blob).size > 0 &&
    (value as Blob).size <= 16 * 1024 * 1024 && (value as Blob).type === "image/png";
}

function validCheckpointScreenshot(value: unknown) {
  return value === undefined || value === "UNCHANGED" || validScreenshotImage(value);
}
