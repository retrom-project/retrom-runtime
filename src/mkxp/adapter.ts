import {rpgGameSaveFormat} from "../rpgmaker/format.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";
import {MkxpContent, fetchVerified} from "./content.js";
import {ContentIOError} from "../content-io/errors.js";
import {RuntimeFailureError} from "../provider/failure.js";
import { Nostalgist } from "nostalgist";
import type { MountedRuntimeAdapter, RuntimeExitReporter, RuntimeProgressReporter } from "../internal-adapter.js";
import {mkxpStatus, waitForMkxpExit, waitForMkxpFrame} from "./status.js";
import {createMkxpGameEditor} from "./editor.js";
import {decodeRpgCheckpoint} from "../checkpoint.js";
import {RpgGameSaves} from "../rpgmaker/game-saves.js";
import type {RuntimeRenderResolutionV1} from "../provider/module-api.js";
import {installRetroArchResolutionCap} from "../provider/retroarch-resolution.js";
import {loadOptionalPanCjkFallbackFont, loadOptionalTextHook} from "../provider/translation-hook.js";
import {readRpgSaveFiles, installRpgSaveFiles, type RpgSaveFileSystem} from "../rpgmaker/native-files.js";

import type {MkxpParameters} from "./parameters.js";

type MkxpRuntime = Pick<Nostalgist,
  "exit" | "getEmscriptenFS" | "start"
> & { getEmscriptenModule(): unknown; getEmscripten(): {exit(status: number): void} };

type MkxpPrepareOptions = Parameters<typeof Nostalgist.prepare>[0] & {
  emscriptenModule: NonNullable<Parameters<typeof Nostalgist.prepare>[0]["emscriptenModule"]> & {
    retromContentBridge: MkxpContent["bridge"];
    /** The core samples this realm's (Provider-filtered) Gamepad API instead of its own. */
    retromGamepadNavigator: Navigator;
    onExit: (status: number) => void;
    preRun: Array<(module: { ENV: Record<string, string> }) => void>;
  };
};

type MkxpMountDependencies = {
  fetchVerified: typeof fetchVerified;
  prepare: (options: MkxpPrepareOptions) => Promise<MkxpRuntime>;
};

const systemRoot = "/home/web_user/retroarch/userdata/system";
const saveRoot = "/home/web_user/retroarch/userdata/saves";
const remoteGamePath = "/retrom-content/game.mkxpz";
const fetchManifestPath = `${systemRoot}/mkxp-z/fetch.manifest`;
const textHookPath = `${systemRoot}/mkxp-z/translation.rthk`;
const fallbackFontPath = `${systemRoot}/mkxp-z/fallback.ttf`;
const fetchBaseDirectory = "/retrom-fetch";
const pauseToggleHotkey = { code: "F6", keyCode: 117 } as const;
// RetroArch keeps any key bound to a RetroPad or lightgun input away from the core's
// keyboard callback (lightgun defaults: Enter=start, RShift=select).
const keyboardRetroPadUnbound = Object.fromEntries(
  ["up", "down", "left", "right", "a", "b", "x", "y", "l", "r", "l2", "r2", "l3", "r3", "start", "select",
    "gun_start", "gun_select"]
    .map((input) => [`input_player1_${input}`, "nul"]),
);
const browserDependencies: MkxpMountDependencies = {
  fetchVerified,
  prepare: (options) => Nostalgist.prepare(options),
};

function defaultMkxpDiagnostic(diagnostic: { runtime: string; message: string }) {
  // RetroArch writes its complete native log stream to stderr, including
  // routine INFO startup lines. Nostalgist maps stderr to console.error by
  // default, which makes Next's development overlay report every healthy log
  // line as an application issue. Fatal worker/runtime failures still surface
  // independently as rejected promises and page errors.
  window.dispatchEvent(new CustomEvent("rpg-runtime:diagnostic", { detail: diagnostic }));
}

export async function mountMkxp(
  config: MkxpParameters,
  target: HTMLElement,
  restorePayload: Uint8Array | null,
  dependencies: MkxpMountDependencies = browserDependencies,
  onDiagnostic: (diagnostic: { runtime: string; message: string }) => void = defaultMkxpDiagnostic,
  reportProgress: RuntimeProgressReporter = () => undefined,
  reportExitRequested: RuntimeExitReporter = () => undefined,
  content?: AdapterContentOptions & {signal?: AbortSignal; onFailure?: (error: Error) => void; renderResolution?: RuntimeRenderResolutionV1},
) {
  if (!content) {throw new ContentIOError("ABI_MISMATCH");}
  const bridge = new MkxpContent(content, content.onFailure ?? (() => undefined), content.signal);
  try {
    return await mountMkxpUnchecked(
      config, target, restorePayload, dependencies, onDiagnostic, reportProgress, reportExitRequested, content, bridge,
    );
  }
  catch (error) {
    await bridge.close();
    onDiagnostic({ runtime: "mkxp-z", message: `RPG_RUNTIME_MOUNT_FAILED:${mountFailureMessage(error)}` });
    target.replaceChildren();
    throw error;
  }
}

function mountFailureMessage(error: unknown) {
  const value = error instanceof Error ? error.message : "unknown";
  return [...value].map((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 0x1f || codePoint === 0x7f ? " " : character;
  }).join("").trim().slice(0, 600) || "unknown";
}

async function mountMkxpUnchecked(
  config: MkxpParameters,
  target: HTMLElement,
  restorePayload: Uint8Array | null,
  dependencies: MkxpMountDependencies,
  onDiagnostic: (diagnostic: { runtime: string; message: string }) => void,
  reportProgress: RuntimeProgressReporter,
  reportExitRequested: RuntimeExitReporter,
  content: AdapterContentOptions & {signal?: AbortSignal; renderResolution?: RuntimeRenderResolutionV1},
  bridge: MkxpContent,
) {
  if (!window.crossOriginIsolated || typeof SharedArrayBuffer === "undefined") {
    throw new Error("RPG_RUNTIME_THREADS_REQUIRED");
  }
  const engine = config.rgssVersion === 1 ? "RPGXP" : config.rgssVersion === 2 ? "RPGVX" : "RPGVXAce";
  const restored = restorePayload ? await decodeRpgCheckpoint(restorePayload, engine) : null;
  // Nostalgist validates the element against the HTMLCanvasElement constructor
  // in its own module realm. The Player target lives in a same-origin child
  // document, so creating the canvas through target.ownerDocument makes a
  // genuine canvas fail that cross-realm instanceof check. Create it in the
  // adapter realm and let append() adopt it into the Player frame.
  // The core module runs in this realm, but the Player frame owns game input:
  // the Provider filters that frame's gamepads and adds its on-screen pad there.
  const inputWindow = target.ownerDocument.defaultView ?? window;
  const canvas = document.createElement("canvas");
  // Nostalgist assigns this exact ID during prepare. Use it from the first DOM
  // insertion so the Player never exposes a transient selector identity.
  canvas.id = "canvas";
  canvas.tabIndex = 0;
  const dimensions = config.rgssVersion === 1 ? [640, 480] : [544, 416];
  // The shared frame fitter observes backing dimensions as soon as we append.
  // Leaving the HTML default (300 x 150) would freeze a 2:1 initial viewport
  // in Nostalgist and letterbox the actual 4:3 / RGSS game a second time.
  [canvas.width, canvas.height] = dimensions;
  [canvas.style.width, canvas.style.height] = dimensions.map((value) => `${value}px`);
  target.append(canvas);
  const runtimeAssetBytes = config.core.jsSizeBytes + config.core.wasmSizeBytes;
  reportProgress({ phase: "RUNTIME_ASSET", loadedBytes: 0, totalBytes: runtimeAssetBytes });
  const [jsBytes, wasmBytes] = await Promise.all([
    dependencies.fetchVerified(
      config.core.jsUrl, config.core.jsSizeBytes, config.core.jsSha256, content, content.signal,
    ),
    dependencies.fetchVerified(
      config.core.wasmUrl, config.core.wasmSizeBytes, config.core.wasmSha256, content, content.signal,
    ),
  ]);
  reportProgress({ phase: "RUNTIME_ASSET", loadedBytes: runtimeAssetBytes, totalBytes: runtimeAssetBytes });
  const remoteContent = remoteContentManifest(config, bridge);
  const translation = await loadMkxpTranslation(content, config);
  reportProgress({ phase: "PROJECT_INDEX", loadedBytes: 0, totalBytes: remoteContent.manifest.byteLength });
  let gameException: string | null = null;
  const printDiagnostic = (...args: unknown[]) => {
    const message = args.map(String).join(" ");
    // Ruby exceptions and native sandbox aborts (traps, forced assertions) both end the game.
    if (gameException === null && (/^\[libretro ERROR\] \[mkxp-z exception\] (?!\s*from\b)/u.test(message) ||
      /^(?:\[libretro ERROR\] )?\[mkxp-z @ [^\]]+\] Fatal error: /u.test(message))) {
      gameException = message.slice(-500);
    }
    onDiagnostic({ runtime: "mkxp-z", message });
  };
  let hostCleanup = false;
  let started = false;
  let nativeExited = false;
  let exitPromise: Promise<void> | undefined;
  let status: ReturnType<typeof mkxpStatus> | undefined;
  let gameEditor: ReturnType<typeof createMkxpGameEditor> | undefined;
  let resolveNativeExit!: () => void;
  let saves: RpgGameSaves | null = null;
  const nativeExit = new Promise<void>((resolve) => {resolveNativeExit = resolve;});
  const resolutionCap = installRetroArchResolutionCap(window, canvas, content.renderResolution);
  const nostalgist = await prepareMkxpRuntime(dependencies, resolutionCap, {
    core: {
      name: "mkxp-z",
      js: new Blob([jsBytes.slice().buffer], { type: "text/javascript" }),
      wasm: new Blob([wasmBytes.slice().buffer], { type: "application/wasm" }),
    },
    element: canvas,
    emscriptenModule: {
      arguments: [remoteGamePath],
      retromContentBridge: bridge.bridge,
      retromGamepadNavigator: inputWindow.navigator,
      onExit: (status) => {
        if (nativeExited) {return;}
        nativeExited = true;
        resolveNativeExit();
        onDiagnostic({ runtime: "mkxp-z", message: `RPG_RUNTIME_CORE_EXIT:${status}` });
        if (hostCleanup) {return;}
        void (async () => {
          if (saves?.availability().available) {reportExitRequested({checkpoint: {...await saves.capture(), format: rpgGameSaveFormat}, screenshot: null});}
          else {reportExitRequested();}
        })().catch(error => {onDiagnostic({runtime: "mkxp-z", message: `RPG_GAME_SAVE_FINAL_EXPORT_FAILED:${mountFailureMessage(error)}`}); reportExitRequested();});
      },
      // Emscripten creates its ENV object after applying Module overrides and
      // overwrites a caller-provided Module.ENV. Populate the final object at
      // preRun instead, before RetroArch calls into the core and libc getenv().
      preRun: [(module) => {Object.assign(module.ENV, fetchEnvironment(translation));}],
      print: printDiagnostic,
      printErr: printDiagnostic,
    },
    retroarchConfig: {
      savefile_directory: saveRoot,
      savestate_directory: "/home/web_user/retroarch/userdata/states",
      system_directory: systemRoot,
      input_menu_toggle: "nul",
      input_save_state: "nul",
      input_load_state: "nul",
      input_pause_toggle: "f6",
      // The core reads the raw keyboard with mkxp-z's RGSS defaults (Enter/Space/Z
      // confirm, Escape/X cancel). RetroArch's keyboard-to-RetroPad defaults would
      // add a second, conflicting mapping (X confirm, Z cancel, Enter Alt).
      ...keyboardRetroPadUnbound,
      // RGSS C (confirm) / B (cancel) override rwebpad's positional defaults.
      // Gamepad bindings are independent of the keyboard binding above.
      input_player1_a_btn: "0",
      input_player1_b_btn: "1",
      input_player1_x_btn: "2",
      input_player1_y_btn: "3",
      log_verbosity: true,
    },
    retroarchCoreConfig: {
      "mkxp-z_rgssVersion": String(config.rgssVersion),
    },
  });
  bridge.attach(nostalgist.getEmscriptenModule() as Parameters<MkxpContent["attach"]>[0]);
  // Nostalgist 0.20.2 combines native force-exit and JS listener/blob cleanup.
  // Its public Emscripten facade must not re-enter global destruction after
  // onExit: the first exit has already terminated the supporting pthreads.
  const emscripten = nostalgist.getEmscripten();
  const forceExit = emscripten.exit;
  emscripten.exit = (status) => {if (!nativeExited) {forceExit.call(emscripten, status);}};
  const exitCore = () => exitPromise ??= Promise.resolve().then(async () => {
    hostCleanup = true;
    if (started && !nativeExited) {
      // Force-exit executes C++ global destructors before terminating workers.
      // Let the owning core loop unload game/audio/browser observers first.
      status!.requestExit();
      onDiagnostic({runtime: "mkxp-z", message: "RPG_RUNTIME_EXIT_REQUESTED"});
      await waitForMkxpExit(nativeExit);
      onDiagnostic({runtime: "mkxp-z", message: "RPG_RUNTIME_EXIT_ACKNOWLEDGED"});
    }
    stopGamepadForwarding();
    resolutionCap.cleanup();
    await bridge.close();
    await nostalgist.exit();
    onDiagnostic({runtime: "mkxp-z", message: "RPG_RUNTIME_EXIT_DISPOSED"});
  });
  const stopGamepadForwarding = forwardSyntheticGamepadEvents(inputWindow, window);
  const fileSystem = nostalgist.getEmscriptenFS() as MkxpFileSystem;
  try {
    const module = nostalgist.getEmscriptenModule();
    status = mkxpStatus(module,
      () => new RuntimeFailureError("RPG_RUNTIME_GAME_FAILED", "CORE", gameException === null ? [] : [gameException]));
    gameEditor = createMkxpGameEditor(module, {
      assertHealthy: status.assertHealthy,
      isExited: () => nativeExited || hostCleanup,
      isReading: () => bridge.reading,
    });
    installRuntimeFiles(fileSystem, remoteContent.manifest, translation);
    installRpgSaveFiles(fileSystem, saveRoot, restored?.entries ?? []);
    saves = new RpgGameSaves(engine, () => readRpgSaveFiles(fileSystem, saveRoot), restored,
      entry => /\.(rxdata|rvdata|rvdata2)$/iu.test(entry.key));
    started = true;
    await nostalgist.start();
    reportProgress({
      phase: "PROJECT_INDEX",
      loadedBytes: remoteContent.manifest.byteLength,
      totalBytes: remoteContent.manifest.byteLength,
    });
    await waitForMkxpFrame(status, 0, () => bridge.reading);
    // Nostalgist's postRun runs before the pthread necessarily installs
    // rwebpad's connection listener. Reconcile existing pads once the core is
    // presenting; later browser connection events remain owned by rwebpad.
    for (const gamepad of inputWindow.navigator.getGamepads?.() ?? []) {
      if (!gamepad?.connected) {continue;}
      const event = new Event("gamepadconnected");
      Object.defineProperty(event, "gamepad", {value: gamepad});
      window.dispatchEvent(event);
    }

  } catch (error) {
    try {await exitCore();}
    catch (cleanupError) {
      onDiagnostic({runtime: "mkxp-z", message: `RPG_RUNTIME_CLEANUP_FAILED:${mountFailureMessage(cleanupError)}`});
    }
    throw error;
  }
  return {
    checkpoint: async () => {status.assertHealthy(); return {...await saves!.capture(), format: rpgGameSaveFormat};},
    acknowledgeCheckpoint: async checkpoint => {
      if (checkpoint.format !== rpgGameSaveFormat) {throw new Error("RPG_GAME_SAVE_INVALID");}
      await saves!.acknowledge(checkpoint.bytes);
    },
    exit: async () => {
      await exitCore();
      target.replaceChildren();
    },
    getCanvas: () => canvas,
    // RetroArch's rwebpad reads the frame's standard Gamepad API, including the on-screen pad.
    touchGamepad: true,
    getCheckpointAvailability: () => {status.assertHealthy(); return saves!.availability();},
    getFrameCount: () => status.frames(),
    gameEditor: gameEditor!,
    pause: async () => {resolutionCap.setPaused(true); await pressPrivateHotkey(canvas, pauseToggleHotkey);},
    resume: async () => {await pressPrivateHotkey(canvas, pauseToggleHotkey); resolutionCap.setPaused(false);},
    setRenderResolution: async (mode) => {status.assertHealthy(); resolutionCap.setResolution(mode);},
    // Nostalgist's screenshot command calls RetroArch's exported GL function
    // from the browser main thread. The mkxp core owns its WebGL context on a
    // pthread, so that call has no GLctx and crashes in useProgram. Capturing
    // the displayed canvas stays on the browser side of that thread boundary.
    screenshot: () => canvasBlob(canvas),
    setVolume: null,
  } satisfies MountedRuntimeAdapter;
}

async function prepareMkxpRuntime(
  dependencies: MkxpMountDependencies,
  resolutionCap: ReturnType<typeof installRetroArchResolutionCap>,
  options: MkxpPrepareOptions,
): Promise<MkxpRuntime> {
  try {return await dependencies.prepare(options);}
  catch (error) {resolutionCap.cleanup(); throw error;}
}

/** Browsers deliver real pad connections to every window; Provider-made pads exist only in the input frame. */
function forwardSyntheticGamepadEvents(from: Window, to: Window) {
  if (from === to) {return () => undefined;}
  const forward = (event: Event) => {
    if (event.isTrusted || !("gamepad" in event)) {return;}
    const copy = new Event(event.type);
    Object.defineProperty(copy, "gamepad", {value: event.gamepad});
    to.dispatchEvent(copy);
  };
  from.addEventListener("gamepadconnected", forward);
  from.addEventListener("gamepaddisconnected", forward);
  return () => {
    from.removeEventListener("gamepadconnected", forward);
    from.removeEventListener("gamepaddisconnected", forward);
  };
}

type MkxpFileSystem = RpgSaveFileSystem & {analyzePath(path: string): {exists: boolean}};

type MkxpTranslationAssets = {textHook: Uint8Array | null; fallbackFont: Uint8Array | null};

async function loadMkxpTranslation(
  content: AdapterContentOptions & {signal?: AbortSignal},
  config: MkxpParameters,
): Promise<MkxpTranslationAssets> {
  const hook = await loadOptionalTextHook(content, config.translation, null, content.signal);
  if (!hook) {return {textHook: null, fallbackFont: null};}
  const fallbackFont = await loadOptionalPanCjkFallbackFont(content, hook, config.runtimeBaseUrl, content.signal);
  return {textHook: hook.binary, fallbackFont};
}

function writeRequiredFile(fileSystem: MkxpFileSystem, path: string, bytes: Uint8Array) {
  fileSystem.writeFile(path, bytes);
  if (!fileSystem.analyzePath(path).exists) {throw new Error("RPG_RUNTIME_CONTENT_UNAVAILABLE");}
}

function installRuntimeFiles(
  fileSystem: MkxpFileSystem,
  fetchManifest: Uint8Array,
  translation: MkxpTranslationAssets,
) {
  fileSystem.mkdirTree(`${systemRoot}/mkxp-z`);
  writeRequiredFile(fileSystem, fetchManifestPath, fetchManifest);
  if (translation.textHook) {writeRequiredFile(fileSystem, textHookPath, translation.textHook);}
  if (translation.fallbackFont) {writeRequiredFile(fileSystem, fallbackFontPath, translation.fallbackFont);}
}

function fetchEnvironment(translation: MkxpTranslationAssets) {
  return {
    FETCH_BASE_DIR: fetchBaseDirectory,
    FETCH_MANIFEST: fetchManifestPath,
    ...(translation.textHook ? {RETROM_TEXT_HOOK_PATH: textHookPath} : {}),
    ...(translation.fallbackFont ? {RETROM_FALLBACK_FONT_PATH: fallbackFontPath} : {}),
  };
}

function remoteContentManifest(config: MkxpParameters, bridge: MkxpContent) {
  bridge.register(config.projectArchive, remoteGamePath, "GAME");
  for (const [index, archive] of config.rtpArchives.entries()) {
    bridge.register(archive, `${systemRoot}/mkxp-z/RTP/${runtimePackFileName(index, archive.declaredName)}`, "FIRMWARE");
  }
  return {manifest: new TextEncoder().encode(bridge.manifest())};
}

function runtimePackFileName(index: number, declaredName: string) {
  if (index < 0 || index > 2 || !declaredName || declaredName.length > 240 ||
    declaredName.includes("/") || declaredName.includes("\\") || hasControlCharacter(declaredName) ||
    declaredName === "." || declaredName === "..") {
    throw new Error("RPG_RUNTIME_PACK_INVALID");
  }
  const suffix = declaredName.toLowerCase().endsWith(".mkxpz") ? "" : ".mkxpz";
  return `${declaredName}${suffix}`;
}

function hasControlCharacter(value: string) {
  return [...value].some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 31 || codePoint === 127;
  });
}

function canvasBlob(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => {
    if (blob) {resolve(blob);}
    else {reject(new Error("PLAYER_SCREENSHOT_UNAVAILABLE"));}
  }, "image/png"));
}

async function pressPrivateHotkey(
  canvas: HTMLCanvasElement,
  hotkey: typeof pauseToggleHotkey,
) {
  const KeyboardEventConstructor = canvas.ownerDocument.defaultView?.KeyboardEvent;
  if (!KeyboardEventConstructor) {throw new Error("RPG_RUNTIME_FAILED");}
  const options = {
    bubbles: true,
    cancelable: true,
    code: hotkey.code,
    key: hotkey.code,
    keyCode: hotkey.keyCode,
    which: hotkey.keyCode,
  };
  canvas.focus();
  canvas.dispatchEvent(new KeyboardEventConstructor("keydown", options));
  await new Promise((resolve) => setTimeout(resolve, 100));
  canvas.dispatchEvent(new KeyboardEventConstructor("keyup", options));
}
