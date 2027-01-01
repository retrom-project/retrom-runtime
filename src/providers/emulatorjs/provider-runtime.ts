import {EmulatorCoreAssets} from "./core-loading.js";
import {registerCoreFamily} from "./core-family.js";
import {ownEmulatorJsWakeLocks} from "./wake-lock.js";
import {EmulatorPlayerInput} from "./player-input.js";
import {installEmulatorJsNativeObservation} from "./content-acceptance.js";
import {createRuntimeFailure} from "../../provider/failure.js";
import {disableEmulatorDownloadCache, retireEmulatorDownloadCaches} from "./download-cache.js";
import {mountExternalVirtualContent} from "./external-content.js";
import {prepareEagerBIOS} from "./eager-resources.js";
import {scheduleStartupActions} from "./startup-actions.js";
import {loadStartupRestore} from "../../provider/startup-restore.js";
import {requireEmulatorImplementation} from "./implementation.js";
import {StartupTasks} from "../../provider/startup.js";
import {installStartupDownloads} from "./startup-downloads.js";
import {contentTransferProgressBytes, observeEmulatorJsStartup} from "./startup-observer.js";
import {bindOptionalTargetContent} from "../../provider/target-content.js";
import {ProviderContentOwner} from "../../provider/content-owner.js";
import {ContentIOError} from "../../content-io/errors.js";
import {installNativeExit, stopNativeInstance} from "./native-exit.js";
import {startEmulatorInputDiagnostics} from "./input-diagnostics.js";
import {RuntimeAudioDiagnosticsController} from "../../provider/audio-diagnostics.js";
import {RuntimeNetworkDiagnosticsController} from "../../provider/network-diagnostics.js";
import type {RuntimeInputDiagnosticsV1} from "../../provider/module-api.js";
import {EmulatorMultiplayerController} from "./multiplayer-input.js";
import type {
  AssetIndexV1, LaunchEnvelopeV1, PlayerRuntimeV1, RuntimeCheckpointAvailabilityV1,
  RuntimeCheckpointV1, RuntimeHostShortcutPolicyV1, RuntimeEventV1, RuntimeHostV1, RuntimeInputFilterPolicyV1,
  RuntimeInputMappingV1, RuntimePortRoutingSnapshotV1, RuntimePortRoutingV1,
  RuntimeStateV1, RuntimeVideoModeV1,
} from "../../provider/module-api.js";
import {PlayerRuntimeError} from "../../provider/errors.js";
import {providerInputCapabilities} from "../../provider/input-capabilities.js";
import {emulatorJsProviderDefinition, type EmulatorImplementation} from "./catalog.js";
import {installAsyncRangeStartup} from "./async-range-startup.js";
import {registerSeekableContentFS, type VirtualContentActivity, type VirtualContentFile, type VirtualContentFiles} from "./virtual-content-fs.js";
import {asyncRangeCore, configureContentDisc, emulatorJsDisableCue, gameResourceURL, hasSeekableGame, mountRangeFS, workerReadBridgeCore} from "./disc-mount.js";
import {configureDOSContentDisc, dosCheckpointAvailability, observeDOSCheckpointAvailability} from "./dosbox-range.js";
import {installDOSMenuInput} from "./dosbox-menu-input.js";
import {requireContentSession} from "../../provider/content-inputs.js";
import {daphneGameFile, daphneVideo, maybeInstallDaphneProject, maybePrepareDaphneProject, type DaphneProject} from "./daphne-project.js";
import {installArchiveWorkerCompatibility} from "./archive-worker.js";
import {installDOSBoxPureStateCompatibility} from "./dosbox-state.js";
import {captureEmulatorJsScreenshot} from "./screenshot.js";
import {configureDeferredStart, createStartBarrier, emulatorCheckpointAvailability, needsVerboseRestore, startupCompletionErrorCode, type StartBarrier} from "./lifecycle.js";
import {installEmulatorJsRetroArchConfig} from "./retroarch-config.js";
import {ensureEmulatorJsSettings, installStartupStateRestore} from "./startup-state.js";
import {readAzaharCheckpoint} from "./azahar-state.js";
import {installSupermodelState} from "./supermodel-state.js";
import {installSupermodelRestore} from "./supermodel-restore.js";
import {emulatorControlScheme} from "./default-controls.js";
import {configurePlayerOptions} from "./player-options.js";
import {hasKeyboardMapping} from "../../provider/input-mapping.js";
import {installDigitalJoysticks} from "./digital-joystick.js";
import {installFloatingStick} from "./floating-stick.js";
import {initializeEmulatorJsGamepads} from "./startup-gamepads.js";
import {closeEmulatorJsNativeSettings, openEmulatorJsNativeSettings} from "./native-settings.js";
import {createEmulatorJsVideoModeController} from "./video-mode.js";
import {runtimeBase} from "./resources.js";
import {readEmulatorJsCheckpoint} from "./bytes.js";
import {restoreEmulatorCheckpoint} from "./restore-checkpoint.js";
import {readPspCheckpoint} from "./psp-state.js";
import {installPspRestoreObserver} from "./psp-restore.js";
import {createEmulatorJsSurface} from "./surface.js";
import {encodeStoredCheckpoint} from "../../provider/checkpoint-storage.js";
import {installEmulatorJsOutputViewport} from "./output-viewport.js";
import {acknowledgeLutroStoredSave, installLutroNativeRestore, LutroNativeSaveTracker} from "./lutro-native-save.js";
import {configuredGlobals, type EjsInstance, type EjsWindow} from "./emulator-instance.js";

/** Cores whose games take taps on an emulated touch screen. */
const touchScreenCores = new Set(["azahar", "desmume", "desmume2015", "melonds"]);

export async function createEmulatorJsPlayer(envelope: LaunchEnvelopeV1, host: RuntimeHostV1, assetIndex: AssetIndexV1): Promise<PlayerRuntimeV1> {
  return new EmulatorJsPlayer(envelope, host, assetIndex);
}

class EmulatorJsPlayer implements PlayerRuntimeV1 {
  private readonly input: EmulatorPlayerInput;
  private readonly startup: StartupTasks;
  private cleanupWakeLocks: (() => Promise<void>) | null = null;
  private cleanupCoreFamily: (() => void) | null = null;
  private cleanupStartupDownloads: (() => void) | null = null;
  private readonly listeners = new Set<(event: RuntimeEventV1) => void>();
  private state: RuntimeStateV1 = "CREATED";
  private inputDiagnostics: RuntimeInputDiagnosticsV1 | null = null;
  private readonly multiplayer = new EmulatorMultiplayerController();
  private readonly audioDiagnostics = new RuntimeAudioDiagnosticsController();
  private readonly networkDiagnostics = new RuntimeNetworkDiagnosticsController(() => this.contentOwner.cacheBackend);
  private runtimeWindow: EjsWindow | null = null;
  private instance: EjsInstance | null = null;
  private loader: HTMLScriptElement | null = null;
  private restorePayload: Uint8Array | null = null;
  private mountPromise: Promise<void> | null = null;
  private exitPromise: Promise<void> | null = null;
  private pspRestore: ReturnType<typeof installPspRestoreObserver> | null = null;
  private cleanupArchiveWorker: (() => void) | null = null;
  private discRange: VirtualContentFile | VirtualContentFiles | null = null;
  private daphneProject: DaphneProject | null = null;
  private cleanupDaphneProject: (() => void) | null = null;
  private cleanupFlycast: (() => void) | null = null;
  private cleanupExternalContent: (() => Promise<void>) | null = null;
  private cleanupSeekableFS: (() => void) | null = null;
  private cleanupFrameStyle: (() => void) | null = null;
  private outputViewport: ReturnType<typeof installEmulatorJsOutputViewport> | null = null;
  private videoModeController: ReturnType<typeof createEmulatorJsVideoModeController> | null = null;
  private videoMode: RuntimeVideoModeV1 = "pixel";
  private cleanupStateRestore: (() => void) | null = null;
  private cleanupSupermodelState: (() => void) | null = null;
  private supermodelRestore: ReturnType<typeof installSupermodelRestore> | null = null;
  private cleanupGamepadIndex: (() => void) | null = null;
  private digitalJoysticks: ReturnType<typeof installDigitalJoysticks> | null = null;
  private floatingStick: ReturnType<typeof installFloatingStick> | null = null;
  private nativeObservation: ReturnType<typeof installEmulatorJsNativeObservation> | null = null;
  private cleanupRetroArchConfig: () => void = () => undefined;
  private dosboxCompatibility: ReturnType<typeof installDOSBoxPureStateCompatibility> | null = null;
  private cleanupDeferredStart: (() => void) | null = null;
  private lutroNativeSave: LutroNativeSaveTracker | null = null;
  private startBarrier: StartBarrier | null = null;
  private startupObserver: ReturnType<typeof observeEmulatorJsStartup> | null = null;
  private readonly startupTimers = new Set<number>();
  private startObserved = false;
  private exitRequestedEmitted = false;
  private checkpointAvailability: RuntimeCheckpointAvailabilityV1 = {available: false, reason: "NOT_READY"};
  private readonly implementation: EmulatorImplementation;
  private readonly capabilities: LaunchEnvelopeV1["runtime"]["capabilities"];
  private cleanupBIOS?: () => void;
  private coreAssets: EmulatorCoreAssets | null = null;
  private networkWaiting = false;
  private readonly contentOwner = new ProviderContentOwner(error => this.fail(error.message, error),
    diagnostic => {this.networkDiagnostics.recordContentDiagnostic(diagnostic); this.startup.reportNetworkBytes(diagnostic.counts.networkBytes); if (this.state === "MOUNTING") {this.startupObserver?.reportContentProgress(contentTransferProgressBytes(diagnostic.counts));} this.host.reportDiagnostic({code: "CONTENT_IO_METRICS", message: JSON.stringify(diagnostic)});},
    state => {this.networkWaiting = state === "WAITING"; this.networkDiagnostics.setNetworkWaiting(this.networkWaiting); this.startupObserver?.setNetworkWaiting(this.networkWaiting); if (!["EXITING", "EXITED", "FAILED"].includes(this.state)) {this.emit({type: "CONTENT_NETWORK", state});}},
    stats => this.networkDiagnostics.recordPreloadStats(stats),
    state => {if (!["EXITING", "EXITED", "FAILED"].includes(this.state)) {this.emit({type: "CONTENT_LOADING", state});}});
  private contentSession: ReturnType<typeof bindOptionalTargetContent> = null;
  private readonly hostAbort = () => {this.contentOwner.force(); void this.exit();};
  constructor(private readonly envelope: LaunchEnvelopeV1, private readonly host: RuntimeHostV1, private readonly assetIndex: AssetIndexV1) {
    this.input = new EmulatorPlayerInput(envelope, host.signal, () => this.state, event => this.emit(event), () => this.instance);
    if (host.inputMapping) {this.input.setInputMapping(host.inputMapping);}
    if (host.portRouting) {this.input.setPortRouting(host.portRouting);}
    this.startup = new StartupTasks(event => this.emit(event), host.signal);
    const target = requireEmulatorImplementation(envelope.runtime.targetId, assetIndex);
    this.implementation = target.implementation; this.capabilities = envelope.runtime.capabilities;
  }

  mount(target: HTMLElement) {
    if (this.mountPromise || this.state !== "CREATED") {return Promise.reject(contractError());}
    return this.mountPromise = this.performMount(target);
  }

  async pause() {
    if (!this.envelope.runtime.capabilities.pause) {throw capabilityError();}
    if (this.state === "PAUSED") {return;}
    if (this.state !== "RUNNING") {throw contractError();}
    const instance = this.requireInstance();
    const toggle = instance.gameManager?.toggleMainLoop;
    if (!toggle) {throw contractError();}
    if (this.discRange) {await this.discRange.idle();}
    this.digitalJoysticks?.release(); this.floatingStick?.release(); this.input.releaseKeys(); this.multiplayer.releaseAll();
    if (!this.nativeObservation?.isAsyncifyDialogOpen()) {toggle.call(instance.gameManager, false);}
    instance.paused = true;
    this.transition("PAUSED");
  }

  async resume() {
    if (!this.envelope.runtime.capabilities.pause) {throw capabilityError();}
    if (this.state === "RUNNING") {return;}
    if (this.state !== "PAUSED") {throw contractError();}
    const instance = this.requireInstance();
    const toggle = instance.gameManager?.toggleMainLoop;
    if (!toggle) {throw contractError();}
    if (!this.nativeObservation?.isAsyncifyDialogOpen()) {toggle.call(instance.gameManager, true);}
    instance.paused = false;
    this.input.focus(this.instance);
    this.transition("RUNNING");
  }

  async checkpoint() {
    if (!this.envelope.runtime.capabilities.checkpoint) {throw capabilityError();}
    if (this.discRange) {await this.discRange.idle();}
    const manager = this.requireInstance().gameManager;
    const maximum = this.envelope.runtime.checkpoint?.maxBytes ?? 0;
    const bytes = this.implementation.runtimeCore === "ppsspp" ? await readPspCheckpoint(manager, maximum, this.state === "PAUSED")
      : this.implementation.runtimeCore === "lutro" ? await this.lutroNativeSave?.capture()
      : this.implementation.runtimeCore === "azahar" ? await readAzaharCheckpoint(manager, this.runtimeWindow ?? window, this.state === "PAUSED", () => this.discRange?.idle(), this.host.signal, readEmulatorJsCheckpoint)
      : await readEmulatorJsCheckpoint(manager, this.state === "PAUSED");
    if (!bytes || bytes.byteLength < 1 || bytes.byteLength > maximum) {
      throw contractError();
    }
    const format = this.envelope.runtime.checkpoint!.writeFormat;
    return {bytes: await encodeStoredCheckpoint(bytes, format, maximum, this.host.signal), format, metadata: null};
  }

  async acknowledgeCheckpoint(checkpoint: RuntimeCheckpointV1) {
    if (this.implementation.runtimeCore === "lutro" && this.lutroNativeSave) {
      await acknowledgeLutroStoredSave(this.lutroNativeSave, checkpoint, this.envelope.runtime.checkpoint, this.host.signal);
    } else {throw capabilityError();}
  }

  async screenshot() {
    if (this.discRange) {await this.discRange.idle();}
    return captureEmulatorJsScreenshot(this.requireInstance());
  }

  exit() {
    this.startup.stop(this.state === "FAILED");
    this.cleanupCoreFamily?.();
    this.cleanupStartupDownloads?.();
    this.exitPromise ??= Promise.resolve().then(() => this.performExit());
    return this.exitPromise;
  }

  getState() {return this.state;}
  getCapabilities() {return this.capabilities;}
  getInputCapabilities() {return providerInputCapabilities(emulatorJsProviderDefinition, this.envelope.runtime.targetId);}
  getCheckpointAvailability() {return {...this.checkpointAvailability};}
  getCanvas() {return this.instance?.canvas ?? null;}
  /** The EmulatorJS virtual gamepad always offers a left stick; its mode is fixed for this launch. */
  getTouchStick() {return {getState: () => ({mode: this.touchStickMode})};}
  private get touchStickMode() {return this.host.touchStickMode ?? "FLOATING";}
  getFrameCount() {return this.instance?.gameManager?.getFrameNum?.() ?? null;}

  async setVolume(value: number) {
    if (!this.envelope.runtime.capabilities.volume) {throw capabilityError();}
    const instance = this.requireInstance();
    if (!Number.isFinite(value) || value < 0 || value > 1 || !instance.setVolume) {throw contractError();}
    instance.setVolume(value);
  }

  async setVideoMode(mode: RuntimeVideoModeV1) {
    if (!this.envelope.runtime.capabilities.videoModes.includes(mode)) {throw capabilityError();}
    if (["daphne", "dosbox_pure"].includes(this.implementation.runtimeCore)) {
      const canvas = this.requireInstance().canvas;
      if (!canvas || (mode !== "original" && mode !== "pixel")) {throw contractError();}
      canvas.style.setProperty("image-rendering", mode === "pixel" ? "pixelated" : "auto", "important");
      this.videoMode = mode;
      this.outputViewport?.setVideoMode(mode);
      return;
    }
    this.videoModeController ??= createEmulatorJsVideoModeController(this.requireInstance(), this.runtimeWindow!);
    if (!this.videoModeController.setVideoMode(mode)) {throw contractError();}
    this.videoMode = mode;
    this.outputViewport?.setVideoMode(mode);
  }
  async openNativeSettings(panel: "controls" | "display" | "core") {
    if (!this.envelope.runtime.capabilities.nativeSettings) {throw capabilityError();}
    if (!openEmulatorJsNativeSettings(this.requireInstance(), panel, this.state === "PAUSED")) {throw contractError();}
  }
  async closeNativeSettings() {
    if (!this.envelope.runtime.capabilities.nativeSettings) {throw capabilityError();}
    closeEmulatorJsNativeSettings(this.requireInstance());
  }

  async setHostShortcutPolicy(policy: RuntimeHostShortcutPolicyV1 | null) {this.input.setHostShortcutPolicy(policy);}
  async setInputFilter(policy: RuntimeInputFilterPolicyV1 | null) {
    this.input.setInputFilter(policy);
    if (policy === null) {this.stopInputDiagnostics();}
  }
  async setInputMapping(mapping: RuntimeInputMappingV1 | null) {this.input.setInputMapping(mapping);}
  async setPortRouting(routing: RuntimePortRoutingV1 | null) {this.input.setPortRouting(routing);}
  getPortRoutingState(): RuntimePortRoutingSnapshotV1 {return this.input.getPortRoutingState();}
  startInputDiagnostics() {
    this.inputDiagnostics?.stop();
    return this.inputDiagnostics = startEmulatorInputDiagnostics(this.runtimeWindow, this.instance, () => this.getCanvas());
  }
  startAudioDiagnostics() {return this.audioDiagnostics.start();}
  startNetworkDiagnostics() {return this.networkDiagnostics.start();}
  async captureMediaStream(options?: {fps?: number}) {
    this.requireInstance();
    return this.multiplayer.captureMediaStream(this.capabilities, () => this.getCanvas(), this.audioDiagnostics, options,
      {core: this.implementation.runtimeCore, getInstance: () => this.instance, getVideoMode: () => this.videoMode});
  }
  getMultiplayerInput() {return this.state === "RUNNING" || this.state === "PAUSED" ? this.multiplayer.getInput(this.capabilities, this.implementation.runtimeCore, () => this.instance) : null;}

  subscribe(listener: (event: RuntimeEventV1) => void) {this.listeners.add(listener); return () => this.listeners.delete(listener);}

  private installPreloaderCompatibility(runtimeWindow: EjsWindow) {
    this.nativeObservation = installEmulatorJsNativeObservation(runtimeWindow, this.implementation.contentAcceptance === "CORE_RESULT_V1",
      error => this.fail(error.code, error), {
        onOpenChange: () => {if (["RUNNING", "PAUSED"].includes(this.state)) {this.updateCheckpointAvailability(this.currentCheckpointAvailability());}},
        onBlockedNativeDialog: kind => this.host.reportDiagnostic({code: "EMULATORJS_NATIVE_DIALOG_BLOCKED", message: `Blocked native window.${kind} dialog.`}),
        onAsyncifyResolved: () => {if (this.state === "PAUSED") {this.instance?.gameManager?.toggleMainLoop?.(false);}},
      });
    this.cleanupRetroArchConfig = installEmulatorJsRetroArchConfig(runtimeWindow, this.implementation.runtimeCore,
      this.envelope.session.mode === "MULTIPLAYER_HOST" || (this.capabilities.multiplayer?.maxPorts ?? 1) > 1);
    this.cleanupArchiveWorker = installArchiveWorkerCompatibility(runtimeWindow, this.implementation.release, runtimeBase(this.envelope, this.implementation.release), this.implementation.runtimeCore);
    if (this.restorePayload) {this.cleanupStateRestore = installStartupStateRestore(runtimeWindow, this.implementation.runtimeCore, this.implementation.release, () => this.discRange?.idle());}
    if (this.restorePayload && this.implementation.runtimeCore === "supermodel") {
      this.supermodelRestore = installSupermodelRestore(runtimeWindow);
      this.cleanupStateRestore = this.supermodelRestore.cleanup;
    }
    if (this.implementation.runtimeCore === "dosbox_pure") {this.dosboxCompatibility = installDOSBoxPureStateCompatibility(runtimeWindow, () => this.discRange?.quietFor?.(1500) === true);}
  }

  private async performMount(target: HTMLElement) {
    this.transition("MOUNTING");
    this.host.signal.addEventListener("abort", this.hostAbort, {once: true});
    try {
      this.checkMountActive();
      this.restorePayload = await loadStartupRestore(this.envelope, this.host, this.startup);
      const frame = await this.startup.run("ENVIRONMENT", () => this.host.mountFrame(target, {resourceRole: null}));
      if (this.implementation.outputSizeLimit) {
        this.outputViewport = installEmulatorJsOutputViewport(frame.element, target, this.implementation.outputSizeLimit);
      }
      const runtimeWindow = frame.contentWindow as EjsWindow;
      this.runtimeWindow = runtimeWindow;
      this.audioDiagnostics.observe(runtimeWindow); this.networkDiagnostics.observeWindow(runtimeWindow);
      this.cleanupWakeLocks = ownEmulatorJsWakeLocks(runtimeWindow, () => this.host.reportDiagnostic({
        code: "OPTIONAL_WAKE_LOCK_UNAVAILABLE", message: "Screen wake lock is unavailable; game execution continues."}));
      this.input.bind(runtimeWindow);
      this.checkMountActive();
      const declaration = emulatorJsProviderDefinition.targets.find(entry => entry.id === this.envelope.runtime.targetId)!;
      const content = await this.contentOwner.start(declaration, this.envelope, this.assetIndex,
        this.host.contentLoading, (loadedBytes, totalBytes) => this.emit({type: "LOAD_PROGRESS", loadedBytes, totalBytes}), this.startup);
      this.contentSession = bindOptionalTargetContent(content, declaration, this.startup);
      this.checkMountActive();
      this.daphneProject = await maybePrepareDaphneProject(declaration, this.envelope,
        this.contentSession, this.assetIndex, this.host.signal, error => this.fail(error.message, error),
        (loadedBytes, totalBytes) => this.emit({type: "LOAD_PROGRESS", loadedBytes, totalBytes}));
      this.discRange = daphneVideo(this.daphneProject);
      this.checkMountActive();
      this.cleanupFrameStyle = createEmulatorJsSurface(runtimeWindow, {stickFeedback: this.touchStickMode === "FIXED", core: this.implementation.runtimeCore});
      this.startBarrier = createStartBarrier();
      this.configure(runtimeWindow);
      this.coreAssets = new EmulatorCoreAssets(runtimeWindow, {contentSession: requireContentSession(this.contentSession), assetIndex: this.assetIndex},
        this.envelope.runtime.runtimeBaseUrl, this.contentOwner.signal);
      await this.coreAssets.prepare(this.implementation.coreAssetPath, this.implementation.release);
      this.checkMountActive();
      this.digitalJoysticks = installDigitalJoysticks(runtimeWindow);
      if (this.touchStickMode === "FLOATING") {
        // Touch-screen handhelds read taps on the lower game screen; their stick floats only within itself.
        this.floatingStick = installFloatingStick(runtimeWindow, {wideZone: !touchScreenCores.has(this.implementation.runtimeCore)});
      }
      await retireEmulatorDownloadCaches(runtimeWindow.indexedDB, code => this.host.reportDiagnostic({code, message: "Obsolete EmulatorJS download cache could not be fully removed; persistent download caching remains disabled."}));
      this.checkMountActive();
      const contentActivity: VirtualContentActivity = {
        onSuspendStart: () => {if (this.state === "MOUNTING") {this.startupObserver?.beginContentTransfer();}},
        onSuspendEnd: () => this.startupObserver?.endContentTransfer(),
        onReadProgress: bytes => {if (this.state === "MOUNTING") {this.startupObserver?.reportContentRead(bytes);}},
      };
      const disc = await this.prepareContentDisc(runtimeWindow, contentActivity);
      if (disc.range) {this.discRange = disc.range;}
      this.cleanupFlycast = disc.cleanup;
      this.checkMountActive();

      this.cleanupBIOS = await prepareEagerBIOS(runtimeWindow, this.envelope, this.contentSession, this.host.signal,
        (loadedBytes, totalBytes) => this.emit({type: "LOAD_PROGRESS", loadedBytes, totalBytes}), this.implementation.release);
      this.checkMountActive();
      this.installPreloaderCompatibility(runtimeWindow);
      const external = await mountExternalVirtualContent(runtimeWindow, this.envelope, this.contentSession, this.implementation.runtimeCore,
        this.discRange, this.host.signal, (loadedBytes, totalBytes) => this.emit({type: "LOAD_PROGRESS", loadedBytes, totalBytes}),
        error => this.fail(error.message, error), contentActivity);
      this.cleanupExternalContent = external.cleanup; this.discRange = external.content;
      this.checkMountActive();
      const loaderSrc = await this.coreAssets.loaderUrl(this.implementation.release,
        `${runtimeBase(this.envelope, this.implementation.release)}loader.js`);
      this.checkMountActive();
      this.startupObserver = observeEmulatorJsStartup(runtimeWindow, this.host.signal,
        this.implementation.runtimeCore, this.restorePayload !== null, error => this.fail(error.code, error), this.networkWaiting);
      const loader = runtimeWindow.document.createElement("script");
      loader.async = true;
      loader.dataset.retromLoader = "true";
      loader.src = loaderSrc;
      runtimeWindow.document.head.append(loader);
      this.loader = loader;
      loader.addEventListener("error", () => this.fail("PLAYER_RUNTIME_LOADER_FAILED"), {once: true});
      await this.startup.run("GAME_START", () => this.startBarrier!.promise, {summary: true});
      this.checkMountActive();
      this.startupObserver?.ready();
      this.startBarrier = null;
      this.cleanupStartupDownloads?.();
      this.startup.completePreparations();
      this.startup.stop();
      this.transition("RUNNING");
      this.input.focus(this.instance, true);
    } catch (error) {
      this.fail(error instanceof Error ? error.message : "PLAYER_RUNTIME_FAILED", error);
      this.contentOwner.force();
      await this.exit();
      throw error;
    }
  }

  private async prepareContentDisc(runtimeWindow: EjsWindow, activity?: VirtualContentActivity) {
    const fail = (error: Error) => this.fail(error.message, error);
    return this.implementation.runtimeCore === "dosbox_pure"
      ? configureDOSContentDisc(runtimeWindow, this.envelope, requireContentSession(this.contentSession), this.host.signal, fail)
      : configureContentDisc(runtimeWindow, this.envelope, this.implementation.runtimeCore, this.host.signal,
        this.contentSession, fail, false, (loadedBytes, totalBytes) => this.emit({type: "LOAD_PROGRESS", loadedBytes, totalBytes}), activity);
  }

  private configure(runtimeWindow: EjsWindow) {
    if (this.implementation.runtimeCore === "ppsspp") {this.pspRestore = installPspRestoreObserver(runtimeWindow);}
    const seekable = hasSeekableGame(this.envelope);
    const gameURL = this.daphneProject ? `/roms/${this.daphneProject.romName}` : gameResourceURL(this.envelope, this.implementation.runtimeCore, seekable);
    const releaseBase = runtimeBase(this.envelope, this.implementation.release);
    const deferredDOSStart = this.implementation.runtimeCore === "dosbox_pure";
    const deferredArchiveStart = this.implementation.runtimeCore === "supermodel";
    const deferredStart = deferredDOSStart || deferredArchiveStart;
    runtimeWindow.EJS_player = "#retrom-emulator";
    runtimeWindow.EJS_core = this.implementation.runtimeCore;
    runtimeWindow.EJS_controlScheme = emulatorControlScheme(this.implementation.runtimeCore, this.implementation.release, gameURL);
    runtimeWindow.EJS_gameUrl = daphneGameFile(runtimeWindow, this.daphneProject, gameURL);
    runtimeWindow.EJS_gameName = this.envelope.session.title;
    runtimeWindow.EJS_gameID = 0;
    runtimeWindow.EJS_pathtodata = releaseBase;
    runtimeWindow.EJS_startOnLoaded = !deferredStart;
    runtimeWindow.EJS_dontExtractRom = deferredStart || this.implementation.runtimeCore === "flycast" || seekable || !!this.daphneProject;
    runtimeWindow.EJS_disableBatchBootup = deferredDOSStart;
    runtimeWindow.EJS_disableCue = emulatorJsDisableCue(this.implementation.runtimeCore) ? true : undefined;
    runtimeWindow.EJS_language = "zh-CN";
    runtimeWindow.EJS_disableAutoLang = false;
    // RetroArch emits native load receipts only in verbose mode. The PSP and
    // Model 3 restore barriers must observe a receipt before admitting gameplay.
    runtimeWindow.EJS_DEBUG_XX = needsVerboseRestore(this.implementation.runtimeCore, this.envelope.restore !== null);
    runtimeWindow.EJS_EXPERIMENTAL_NETPLAY = false;
    runtimeWindow.EJS_threads = this.implementation.artifactFlavor === "THREAD_WASM";
    runtimeWindow.EJS_fullscreenOnLoaded = false;
    disableEmulatorDownloadCache(runtimeWindow, this.implementation.release);
    runtimeWindow.EJS_disableLocalStorage = true;
    runtimeWindow.EJS_Buttons = {exitEmulation: false};
    configurePlayerOptions(runtimeWindow, this.implementation, this.envelope, gameURL,
      {clearKeyboard: hasKeyboardMapping(this.host.inputMapping)});
    this.input.configureCore(this.implementation.runtimeCore, gameURL);

    const checkpointMaximum = this.envelope.runtime.checkpoint?.maxBytes ?? 0;
    runtimeWindow.EJS_ready = () => {
      this.instance = runtimeWindow.EJS_emulator ?? null;
      if (!this.instance) {this.fail("PLAYER_RUNTIME_UNAVAILABLE"); return;}
      const instance = this.instance;
      ensureEmulatorJsSettings(instance);
      try {
        if (this.implementation.runtimeCore === "fbalpha") {
          this.cleanupCoreFamily = registerCoreFamily(instance, "fbalpha", "arcade");
        }
      } catch (error) {this.fail("PLAYER_RUNTIME_UNAVAILABLE", error); return;}

      this.startupObserver?.deadline.initialize();
      this.cleanupStartupDownloads = installStartupDownloads(instance, this.implementation.release, this.startup,
        runtimeWindow.XMLHttpRequest, this.envelope.resources);
      this.cleanupGamepadIndex = initializeEmulatorJsGamepads(instance, this.implementation.runtimeCore, () => this.input.hasCustomMappingOrRouting());
      this.input.onReady();
      if (asyncRangeCore(this.implementation.runtimeCore) && this.discRange) {installAsyncRangeStartup(instance, this.discRange);}
      if (mountRangeFS(this.implementation.runtimeCore, seekable, false, !!this.daphneProject) && this.discRange) {
        try {this.cleanupSeekableFS = registerSeekableContentFS(instance, this.discRange,
          error => this.fail("EMULATORJS_CONTENT_FS_UNAVAILABLE", error),
          workerReadBridgeCore(this.implementation.runtimeCore));}
        catch (error) {this.fail("EMULATORJS_CONTENT_FS_UNAVAILABLE", error); return;}
      }
      this.cleanupDaphneProject = maybeInstallDaphneProject(instance, this.daphneProject,
        error => this.fail("DAPHNE_MOUNT_FAILED", error));
      if (this.implementation.runtimeCore === "lutro") {
        installLutroNativeRestore(this.implementation.runtimeCore, instance, this.restorePayload,
          checkpointMaximum, () => {this.restorePayload = null;},
          error => this.fail("PLAYER_STATE_RESTORE_FAILED", error));
      }
      installNativeExit(instance);
      instance.on?.("exit", () => this.requestExit());
      if (deferredStart) {
        try {
          this.cleanupDeferredStart = configureDeferredStart(runtimeWindow, instance, this.implementation.runtimeCore, this.implementation.coreSha256);
        } catch (error) {
          this.fail(error instanceof Error && error.message === "PLAYER_ROM_ARCHIVE_MODE_UNAVAILABLE"
            ? error.message : "PLAYER_ROM_START_UNAVAILABLE", error);
        }
      }
      this.updateCheckpointAvailability(this.currentCheckpointAvailability());
    };
    runtimeWindow.EJS_onGameStart = () => {
      if (this.implementation.runtimeCore === "dosbox_pure" && this.instance) {
        const cleanup = this.cleanupDeferredStart;
        const cleanupMenu = installDOSMenuInput(runtimeWindow, this.instance);
        const cleanupAvailability = observeDOSCheckpointAvailability(runtimeWindow, this.instance, availability => {
          if (this.state !== "FAILED" && this.state !== "EXITED") {this.updateCheckpointAvailability(availability);}
        });
        this.cleanupDeferredStart = () => {cleanupAvailability(); cleanupMenu(); cleanup?.();};
      }
      if (this.implementation.runtimeCore === "lutro" && this.instance && !this.lutroNativeSave) {
        this.lutroNativeSave = new LutroNativeSaveTracker(this.instance, checkpointMaximum,
          Boolean(this.envelope.restore), value => this.updateCheckpointAvailability(value));
        this.lutroNativeSave.start();
      }
      if (this.implementation.runtimeCore === "supermodel" && !this.cleanupSupermodelState) {
        try {
          const manager = this.instance?.gameManager;
          if (!manager) {throw new Error("PLAYER_STATE_COMPATIBILITY_UNAVAILABLE");}
          const cleanupState = installSupermodelState(manager);
          try {
            const cleanupRestore = this.supermodelRestore?.attach(manager);
            this.cleanupSupermodelState = () => {cleanupRestore?.(); cleanupState();};
          } catch (error) {cleanupState(); throw error;}
        } catch (error) {this.fail("PLAYER_STATE_COMPATIBILITY_UNAVAILABLE", error); return;}
      }
      void this.completeStart(runtimeWindow);
    };
  }

  private async completeStart(runtimeWindow: Window) {
    if (this.startObserved || this.state !== "MOUNTING") {return;}
    this.startObserved = true;
    try {
      if (!this.instance) {throw new Error("PLAYER_RUNTIME_UNAVAILABLE");}
      await this.nativeObservation?.wait(this.host.signal);
      this.nativeObservation?.monitor(this.host.signal, error => this.fail(error.message, error));
      this.dosboxCompatibility?.prepare(this.instance);
      if (this.restorePayload) {
        await this.startup.run("RESTORE_APPLY", () => this.restore(this.restorePayload!));
        if (!this.instance.gameManager?.toggleMainLoop) {throw new Error("PLAYER_STATE_RESTORE_FAILED");}
        this.instance.gameManager.toggleMainLoop(true);
        this.instance.paused = false;
      }
      if (this.implementation.runtimeCore !== "ppsspp" || !this.envelope.restore) {scheduleStartupActions(runtimeWindow, this.implementation, this.instance, this.startupTimers);}
      this.updateCheckpointAvailability(this.currentCheckpointAvailability());
      this.startBarrier?.resolve();
    } catch (error) {
      this.fail(startupCompletionErrorCode(error), error);
    }
  }

  private async restore(bytes: Uint8Array) {
    if (this.discRange) {await this.discRange.idle();}
    await restoreEmulatorCheckpoint(this.instance?.gameManager, this.implementation.runtimeCore, bytes,
      this.envelope.runtime.checkpoint?.maxBytes ?? 0, () => this.pspRestore!.wait(this.host.signal), this.host.signal);
    this.restorePayload = null;
  }

  private disposeTouchSticks() {
    this.digitalJoysticks?.dispose(); this.digitalJoysticks = null;
    this.floatingStick?.dispose(); this.floatingStick = null;
  }

  private checkMountActive() {
    if (this.host.signal.aborted || this.exitPromise || this.state !== "MOUNTING") {throw new DOMException("Aborted", "AbortError");}
  }

  private async performExit() {
    const preserveFailure = this.state === "FAILED";
    if (this.state === "MOUNTING") {this.startBarrier?.reject(contractError());}
    this.clearStartBarrier();
    await this.nativeObservation?.dismissDialogsForExit();
    this.stopNativeObservation();
    this.host.signal.removeEventListener("abort", this.hostAbort);
    this.disposeTouchSticks();
    await this.stopNative();
    await this.closeContent();
    if (this.runtimeWindow) {
      for (const timer of this.startupTimers) {this.runtimeWindow.clearTimeout(timer);}
    }
    this.startupTimers.clear();
    this.loader?.remove(); this.loader = null;
    this.cleanupSurface();
    this.cleanupStateRestore?.(); this.cleanupStateRestore = null;
    this.supermodelRestore = null; this.cleanupSupermodelState?.(); this.cleanupSupermodelState = null;
    this.cleanupDeferredStart?.(); this.cleanupDeferredStart = null;
    this.dosboxCompatibility?.cleanup(); this.dosboxCompatibility = null;
    this.stopInputDiagnostics(); this.multiplayer.dispose(); this.audioDiagnostics.dispose(); this.networkDiagnostics.dispose();
    this.cleanupRetroArchConfig(); this.cleanupRetroArchConfig = () => undefined;
    this.input.stop();
    this.cleanupGamepadIndex?.(); this.cleanupGamepadIndex = null;
    this.pspRestore?.cleanup(); this.pspRestore = null;
    this.cleanupArchiveWorker?.(); this.cleanupArchiveWorker = null;
    this.coreAssets?.close(); this.coreAssets = null;
    if (this.runtimeWindow) {for (const name of configuredGlobals) {Reflect.deleteProperty(this.runtimeWindow, name);}}
    this.instance = null; this.runtimeWindow = null;
    if (!preserveFailure) {this.transition("EXITED");}
    this.listeners.clear();
  }

  private async stopNative() {
    const requested = this.exitRequestedEmitted; this.exitRequestedEmitted = true;
    await stopNativeInstance(this.runtimeWindow, this.instance, requested, this.discRange);
    await this.cleanupWakeLocks?.(); this.cleanupWakeLocks = null;
  }

  private async closeContent() {
    await this.cleanupExternalContent?.(); this.cleanupExternalContent = null;
    await this.contentOwner.close(); this.contentSession = null;
    await this.discRange?.dispose(); this.discRange = null;
    this.daphneProject = null;
  }

  private requireInstance() {
    if (!this.instance || this.state === "CREATED" || this.state === "MOUNTING" ||
      this.state === "FAILED" || this.state === "EXITED") {throw contractError();}
    return this.instance;
  }

  private stopInputDiagnostics() {this.inputDiagnostics?.stop(); this.inputDiagnostics = null;}
  private stopNativeObservation() {this.nativeObservation?.cleanup(); this.nativeObservation = null;}

  private cleanupSurface() {
    this.stopNativeObservation();
    this.cleanupDaphneProject?.(); this.cleanupDaphneProject = null;
    this.lutroNativeSave?.stop(); this.lutroNativeSave = null;
    this.cleanupSeekableFS?.(); this.cleanupSeekableFS = null;
    this.videoModeController?.cleanup(); this.videoModeController = null;
    this.cleanupBIOS?.(); this.cleanupBIOS = undefined;
    this.cleanupFlycast?.(); this.cleanupFlycast = null;
    this.cleanupFrameStyle?.(); this.cleanupFrameStyle = null;
    this.outputViewport?.cleanup(); this.outputViewport = null;
  }

  private fail(code: string, error?: unknown) {
    if (this.state === "FAILED" || this.state === "EXITED") {return;}
    const failure = createRuntimeFailure(code, error, this.state === "RUNNING" || this.state === "PAUSED" ? "PLAYING" : "STARTUP", this.nativeObservation?.messages());
    this.transition("FAILED");
    this.lutroNativeSave?.stop();
    this.contentOwner.force(error instanceof ContentIOError ? error : new ContentIOError("INTERNAL"));
    this.updateCheckpointAvailability({available: false, reason: "FAILED"});
    this.host.reportDiagnostic({code, message: JSON.stringify(failure)});
    this.emit({type: "FATAL_ERROR", failure});
    this.startBarrier?.reject(new PlayerRuntimeError(code, {cause: error}));
  }

  private clearStartBarrier() {
    this.startupObserver?.stop(this.state !== "MOUNTING"); this.startupObserver = null;
    this.startBarrier = null;
  }

  private transition(next: RuntimeStateV1) {
    if (next === this.state) {return;}
    const previous = this.state;
    this.state = next;
    this.emit({type: "STATE_CHANGED", previous, state: next});
  }

  private currentCheckpointAvailability() {
    if (this.nativeObservation?.isDialogOpen()) {return {available: false, reason: "BUSY" as const};}
    if (this.implementation.runtimeCore === "dosbox_pure") {return dosCheckpointAvailability(this.instance);}
    return emulatorCheckpointAvailability(this.envelope, this.instance, this.implementation.runtimeCore, this.lutroNativeSave);
  }

  private updateCheckpointAvailability(availability: RuntimeCheckpointAvailabilityV1) {
    if (JSON.stringify(availability) === JSON.stringify(this.checkpointAvailability)) {return;}
    this.checkpointAvailability = availability; this.emit({type: "CHECKPOINT_AVAILABILITY_CHANGED", availability});
  }

  private requestExit() {
    if (this.exitRequestedEmitted || this.state === "FAILED" || this.state === "EXITED") {return;}
    this.exitRequestedEmitted = true; this.emit({type: "EXIT_REQUESTED"});
  }

  private emit(event: RuntimeEventV1) {for (const listener of this.listeners) {listener(event);}}
}

function contractError(cause?: unknown) {return new PlayerRuntimeError("PLAYER_RUNTIME_CONTRACT_INVALID", {cause});}
function capabilityError() {return new PlayerRuntimeError("PLAYER_RUNTIME_CAPABILITY_UNSUPPORTED");}
