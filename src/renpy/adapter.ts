import type {MountedRuntimeAdapter, RuntimeExitReporter} from "../internal-adapter.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";
import {loadOptionalTextHook, type TranslationBlobSource} from "../provider/translation-hook.js";
import {touchGamepadProfiles} from "../provider/touch-gamepad-layout.js";
import {hashBytes} from "../runtime/identity.js";
import {RenpyContent, type RenpyEngineAssets} from "./content.js";
import {attachRenpyDerivedMediaBridge, detachRenpyDerivedMediaBridge, type RenpyDerivedMediaHost} from "./media.js";
import {resolveRenpyEngine, type RenpyEngineOption} from "./engine-detect.js";
import {installRenpyInput} from "./input.js";
import {
  applyRootOverlayToFS,
  collectRenpySnapshot,
  RenpyNativeSaves,
  restoreRenpySavesToFS,
  type EmscriptenFS,
} from "./native-saves.js";
import {
  captureCanvasPng,
  createRenpyTextInputOverlay,
  installRenpyWebGLAndPacing,
  loadScript,
  readRootInitialHashes,
  requireJspi,
} from "./runtime-host.js";
import {createRenpyStartupWatchdog, type RenpyStartupWatchdog} from "./startup-watchdog.js";
import {
  buildRenpy7ExtractInitScript,
  buildRenpy7ExtractStepScript,
  RenpyScriptPrefetcher,
} from "./script-prefetch.js";

export type RenpyParameters = {
  projectIndexURL: string;
  contentDigest: string;
  runtimeBaseURL: string;
  engineVersion: RenpyEngineOption;
  translation?: TranslationBlobSource | null;
};

type RenpyEmscriptenModule = {
  canvas: HTMLCanvasElement;
  locateFile(path: string): string;
  instantiateWasm(
    imports: {a: Record<string, unknown>},
    receiveInstance: (inst: {exports: Record<string, unknown>}, mod: WebAssembly.Module) => void,
  ): Record<string, unknown>;
  preRun: Array<() => void>;
  postRun?: Array<() => void>;
  print(text: string): void;
  printErr(text: string): void;
  setStatus(text: string): void;
  onAbort?: (reason: unknown) => void;
  ccall?: (ident: string, returnType: string, argTypes: string[], args: unknown[], opts?: {async?: boolean}) => unknown;
};

type RenpyHostWindow = Window & Record<string, unknown> & RenpyDerivedMediaHost & {
  FS?: EmscriptenFS & {syncfs?: (populate: boolean, cb?: (err: unknown) => void) => void};
  Module?: Partial<RenpyEmscriptenModule>;
  DEFAULT_GAME_FILENAME?: string;
  gameZipURL?: string;
  webglContextLost?: boolean;
  webglContextRestored?: boolean;
  isFullscreen?: () => number;
  setFullscreen?: (enable: boolean) => void;
  progress?: (done: number, total: number) => void;
  presplashEnd?: () => void;
  atExit?: () => void;
  startInput?: (prompt: string, value: string, allow: string | null, exclude: string | null, mask: boolean) => void;
  endInput?: () => void;
  gameExtractAndRun?: () => void;
  __retromGetManifestJson?: () => string;
  __retromGetTextHookJson?: () => string | null;
  __retromFetchRange?: (relpath: string, offset: number, length: number, outPath: string, background?: boolean) => number;
  __retromFetchStatus?: (id: number) => number;
  __retromFetchError?: (id: number) => string;
  __retromLastError?: () => string;
  __retromApplyRootOverlay?: (initialPaths: string[]) => void;
  __retromOnRenpySave?: (filename: string) => void;
  __retromOnNormalExit?: () => void;
};

const readyTimeoutMs = 90_000;
const postPresplashFrameTimeoutMs = 15_000;

export async function mountRenpy(
  parameters: RenpyParameters,
  target: HTMLElement,
  frameWindow: Window,
  restore: Uint8Array | null,
  contentOptions: AdapterContentOptions,
  reportExit: RuntimeExitReporter,
): Promise<MountedRuntimeAdapter> {
  if (target.ownerDocument !== frameWindow.document) {throw new Error("RENPY_RUNTIME_TARGET_INVALID");}
  const {Suspending, promising} = requireJspi(frameWindow);

  const abortController = new AbortController();
  const signal = contentOptions.signal
    ? AbortSignal.any([abortController.signal, contentOptions.signal])
    : abortController.signal;

  const saves = new RenpyNativeSaves({identity: parameters.contentDigest, restore, signal});
  const content = new RenpyContent(contentOptions);
  const host = frameWindow as RenpyHostWindow;
  const doc = frameWindow.document;

  const surface = doc.createElement("div");
  Object.assign(surface.style, {
    position: "relative", width: "100%", height: "100%", overflow: "hidden",
    background: "#000", display: "flex", alignItems: "center", justifyContent: "center",
  });
  const canvas = doc.createElement("canvas");
  canvas.id = "canvas";
  canvas.tabIndex = 0;
  canvas.setAttribute("aria-label", "Ren'Py game");
  Object.assign(canvas.style, {
    background: "#000", display: "block", width: "100%", height: "100%",
    outline: "none", touchAction: "none",
  });
  canvas.addEventListener("contextmenu", event => event.preventDefault());
  surface.append(canvas);
  target.replaceChildren(surface);

  const textOverlay = createRenpyTextInputOverlay(doc, surface);
  let stopped = false;
  let ready = false;
  let exitReported = false;
  let failed = false;
  let rejectReady: ((error: Error) => void) | null = null;
  let closing: Promise<void> | undefined;
  let engineBlobUrls: string[] = [];
  const scripts: HTMLScriptElement[] = [];
  let initialRootHashes = new Map<string, string>();
  let pendingOverlay: {overlayEntries: Array<readonly [string, Uint8Array]>; deletedRootPaths: string[]} | null = null;
  let scanTimer = 0;
  let scriptPrefetch: RenpyScriptPrefetcher | null = null;

  const getFs = () => host.FS ?? (host.Module as (Partial<RenpyEmscriptenModule> & {FS?: RenpyHostWindow["FS"]}) | undefined)?.FS;

  const pacer = installRenpyWebGLAndPacing(frameWindow, canvas, () => stopped);
  const input = installRenpyInput(frameWindow, canvas);

  const fail = (error: unknown) => {
    if (failed || stopped || exitReported) {return;}
    failed = true;
    const err = error instanceof Error ? error : new Error(String(error));
    rejectReady?.(err);
    contentOptions.onFailure?.(err);
  };

  const scanSaves = (explicitSaveHint = false) => {
    const fs = getFs();
    if (stopped || !fs) {return;}
    try {
      const snapshot = collectRenpySnapshot(fs, initialRootHashes);
      saves.observeSnapshot(snapshot, explicitSaveHint);
    } catch { /* ignore transient FS state during write */ }
  };

  const exit = () => closing ??= (async () => {
    stopped = true;
    scriptPrefetch?.clear();
    scriptPrefetch = null;
    abortController.abort();
    if (scanTimer) {frameWindow.clearInterval(scanTimer); scanTimer = 0;}
    input.close();
    pacer.close();
    textOverlay.remove();
    for (const url of engineBlobUrls) {URL.revokeObjectURL(url);}
    engineBlobUrls = [];
    for (const script of scripts) {script.remove();}
    scripts.length = 0;
    delete host.__retromGetTextHookJson;
    detachRenpyDerivedMediaBridge(host);
    surface.remove();
    await content.close();
  })();

  const onAbort = () => {void exit().catch(fail);};
  contentOptions.signal?.addEventListener("abort", onAbort, {once: true});

  try {
    const manifest = await content.load(parameters.projectIndexURL, parameters.contentDigest);
    const engine = await resolveRenpyEngine(
      parameters.engineVersion,
      manifest,
      (path, maxBytes) => content.readRange(path, 0, maxBytes),
    );
    const [assets, compiledHook, derivedMedia] = await Promise.all([
      content.loadEngineAssets(parameters.runtimeBaseURL, engine),
      loadOptionalTextHook(contentOptions, parameters.translation, null, signal),
      content.loadDerivedMedia(),
    ]);
    const textHookJson = compiledHook ? JSON.stringify(compiledHook.json) : null;
    scriptPrefetch = new RenpyScriptPrefetcher(
      manifest,
      (path, size) => content.readRange(path, 0, size),
      signal,
    );
    scriptPrefetch.start();

    const manifestJson = JSON.stringify(manifest);
    const reqStates = new Map<number, {status: number; error: string}>();
    const fetchWaiters = new Set<() => void>();
    const notifyFetchWaiters = () => {
      if (fetchWaiters.size === 0) {return;}
      const list = [...fetchWaiters];
      fetchWaiters.clear();
      for (const wake of list) {wake();}
    };
    let nextReqId = 1;
    let lastError = "";
    let startupWatchdog: RenpyStartupWatchdog | null = null;

    host.__retromGetManifestJson = () => manifestJson;
    host.__retromGetTextHookJson = () => textHookJson;
    attachRenpyDerivedMediaBridge(host, derivedMedia);
    host.__retromLastError = () => lastError;
    host.__retromFetchStatus = id => {
      const st = reqStates.get(id);
      if (!st) {return -1;}
      if (st.status === 1) {reqStates.delete(id);}
      return st.status;
    };
    host.__retromFetchError = id => {
      const err = reqStates.get(id)?.error ?? "unknown";
      reqStates.delete(id);
      return err;
    };
    host.__retromFetchRange = (relpath, offset, length, outPath, background = false) => {
      if (stopped) {lastError = "RENPY_RUNTIME_STOPPED"; return -1;}
      try {
        const fs = getFs();
        const syncBytes = scriptPrefetch?.takeSync(relpath, offset, length)
          ?? content.tryReadSync(relpath, offset, length);
        if (syncBytes !== null && fs) {
          try {fs.unlink(outPath);} catch { /* ignore */ }
          fs.writeFile(outPath, syncBytes, {canOwn: true});
          if (!background && !ready && pacer.needsStartupYield()) {
            const id = nextReqId++;
            const state = {status: 0, error: ""};
            reqStates.set(id, state);
            pacer.setPendingFetches(1);
            pacer.scheduleStartupYield(() => {
              state.status = stopped ? -1 : 1;
              if (stopped) {state.error = "STOPPED";}
              pacer.setPendingFetches(-1);
              notifyFetchWaiters();
            });
            return id;
          }
          return 0;
        }
      } catch (err) {
        lastError = String(err);
        return -1;
      }
      const id = nextReqId++;
      const state = {status: 0, error: ""};
      reqStates.set(id, state);
      if (!background) {
        pacer.setPendingFetches(1);
        startupWatchdog?.enterTransfer();
      }
      const fetchPromise = scriptPrefetch?.claimInFlight(relpath, offset, length)
        ?? content.readRange(relpath, offset, length);
      void fetchPromise
        .then(bytes => {
          const fs = getFs();
          if (stopped || !fs) {state.status = -1; state.error = "STOPPED"; return;}
          try {fs.unlink(outPath);} catch { /* ignore */ }
          fs.writeFile(outPath, bytes, {canOwn: true});
          state.status = 1;
        })
        .catch(err => {
          state.error = String(err);
          lastError = state.error;
          state.status = -1;
        })
        .finally(() => {
          if (!background) {
            startupWatchdog?.leaveTransfer();
            pacer.setPendingFetches(-1);
            notifyFetchWaiters();
          }
        });
      return id;
    };

    host.__retromApplyRootOverlay = (initialPaths: string[]) => {
      const fs = getFs();
      if (!fs) {return;}
      initialRootHashes = readRootInitialHashes(fs, initialPaths, hashBytes);
      if (pendingOverlay) {
        applyRootOverlayToFS(fs, pendingOverlay.overlayEntries, pendingOverlay.deletedRootPaths);
        pendingOverlay = null;
      }
    };
    host.__retromOnRenpySave = (filename: string) => {
      const isBackground = filename.startsWith("auto-") || filename.startsWith("_");
      scanSaves(!isBackground);
    };

    const handleNormalExit = () => {
      if (stopped || exitReported) {return;}
      exitReported = true;
      void (async () => {
        try {
          scanSaves(false);
          const fs = getFs();
          if (fs && saves.hasDirtyProgress()) {
            const snapshot = collectRenpySnapshot(fs, initialRootHashes);
            const checkpoint = await saves.exportCheckpoint(
              snapshot,
              () => captureCanvasPng(canvas).catch(() => null),
              true,
            );
            const img = checkpoint.screenshot instanceof Blob ? checkpoint.screenshot : null;
            if (!stopped) {reportExit({checkpoint, screenshot: img});}
            return;
          }
          if (!stopped) {reportExit();}
        } catch (err) {
          fail(err);
        }
      })();
    };
    host.__retromOnNormalExit = handleNormalExit;

    host.webglContextLost = false;
    host.webglContextRestored = false;
    canvas.addEventListener("webglcontextlost", e => {
      host.webglContextRestored = false;
      host.webglContextLost = true;
      e.preventDefault();
    });
    canvas.addEventListener("webglcontextrestored", () => {
      host.webglContextLost = false;
      host.webglContextRestored = true;
    });
    host.isFullscreen = () => doc.fullscreenElement ? 1 : 0;
    host.setFullscreen = () => {};
    host.progress = () => {};
    host.startInput = (p, v, a, ex, m) => textOverlay.startInput(p, v, a, ex, m);
    host.endInput = () => textOverlay.endInput();
    host.atExit = () => {
      if (!stopped && !exitReported) {handleNormalExit();}
    };

    const readyPromise = new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = (err?: Error) => {
        if (settled) {return;}
        settled = true;
        rejectReady = null;
        startupWatchdog?.stop();
        startupWatchdog = null;
        if (err) {reject(err);} else {resolve();}
      };
      rejectReady = done;
      startupWatchdog = createRenpyStartupWatchdog(frameWindow, readyTimeoutMs, () => done(new Error("RENPY_STARTUP_TIMEOUT")));
      signal.addEventListener("abort", () => done(new Error("RENPY_STARTUP_ABORTED")), {once: true});

      host.presplashEnd = () => {
        const fs = getFs();
        if (fs && fs.analyzePath("/game.zip").exists) {
          try {fs.unlink("/game.zip");} catch { /* ignore */ }
        }
        const deadline = Date.now() + postPresplashFrameTimeoutMs;
        const waitFrame = () => {
          if (stopped || settled) {return;}
          if (pacer.getFrameCount() > 0 || Date.now() >= deadline) {
            done();
            return;
          }
          frameWindow.setTimeout(waitFrame, 50);
        };
        waitFrame();
      };
    });

    await bootEngine({
      assets,
      includeBundledCjkFont: textHookJson !== null,
      canvas,
      doc,
      frameWindow,
      host,
      getFs,
      scripts,
      engineBlobUrls,
      signal,
      Suspending,
      promising,
      saves,
      onPendingOverlay: ov => {pendingOverlay = ov;},
      onSyncFs: () => scanSaves(false),
      onFatal: fail,
      isStopped: () => stopped,
      hasPendingFetches: () => pacer.getPendingFetches() > 0,
      registerFetchWaiter: wake => {
        fetchWaiters.add(wake);
        return () => {fetchWaiters.delete(wake);};
      },
    });

    await readyPromise;
    signal.throwIfAborted();
    ready = true;
    scriptPrefetch?.clear();
    scriptPrefetch = null;
    scanSaves(false);
    scanTimer = frameWindow.setInterval(() => scanSaves(false), 1000);
    canvas.focus({preventScroll: true});
  } catch (error) {
    await exit();
    throw error;
  }

  return {
    canvasLayout: "CORE",
    touchGamepad: touchGamepadProfiles.twoButton,
    checkpoint: async request => {
      const fs = getFs();
      if (stopped || !ready || !fs || request?.intent === "CAPTURE") {
        throw new Error("RUNTIME_RENPY_SAVE_UNAVAILABLE");
      }
      const snapshot = collectRenpySnapshot(fs, initialRootHashes);
      saves.observeSnapshot(snapshot, false);
      return saves.exportCheckpoint(snapshot, () => captureCanvasPng(canvas).catch(() => null), false);
    },
    acknowledgeCheckpoint: async checkpoint => {saves.acknowledge(checkpoint);},
    exit,
    getCanvas: () => stopped ? null : canvas,
    getFrameCount: () => pacer.getFrameCount(),
    getCheckpointAvailability: () => saves.availability(ready && !stopped && !exitReported),
    screenshot: () => captureCanvasPng(canvas),
    setInputFilter: async policy => input.suppress(policy?.suppressInput === true),
    pause: async () => {},
    resume: async () => {},
    setVolume: null,
  };
}

type BootOptions = {
  assets: RenpyEngineAssets;
  includeBundledCjkFont: boolean;
  canvas: HTMLCanvasElement;
  doc: Document;
  frameWindow: Window;
  host: RenpyHostWindow;
  getFs: () => RenpyHostWindow["FS"];
  scripts: HTMLScriptElement[];
  engineBlobUrls: string[];
  signal: AbortSignal;
  Suspending: new <T extends (...args: never[]) => unknown>(fn: T) => T;
  promising: <T extends (...args: never[]) => unknown>(fn: T) => (...args: Parameters<T>) => Promise<ReturnType<T>>;
  saves: RenpyNativeSaves;
  onPendingOverlay: (ov: {overlayEntries: Array<readonly [string, Uint8Array]>; deletedRootPaths: string[]}) => void;
  onSyncFs: () => void;
  onFatal: (error: unknown) => void;
  isStopped: () => boolean;
  hasPendingFetches: () => boolean;
  registerFetchWaiter: (wake: () => void) => () => void;
};

async function bootEngine(opts: BootOptions) {
  const {assets, canvas, doc, frameWindow, host, getFs, scripts, engineBlobUrls, signal, Suspending, promising, saves} = opts;
  const sleepSuspending = new (Suspending as unknown as new (fn: (ms: number) => Promise<void>) => (ms: number) => void)(
    (ms: number) => new Promise<void>(resolve => {
      if (opts.isStopped()) {return;}
      if (ms <= 1 && opts.hasPendingFetches()) {
        let settled = false;
        let removeWaiter = () => {};
        const wake = () => {
          if (settled) {return;}
          settled = true;
          frameWindow.clearTimeout(timer);
          removeWaiter();
          if (!opts.isStopped()) {resolve();}
        };
        const timer = frameWindow.setTimeout(wake, 50);
        removeWaiter = opts.registerFetchWaiter(wake);
        return;
      }
      frameWindow.setTimeout(() => {if (!opts.isStopped()) {resolve();}}, ms);
    }),
  );

  const initSaveDir = () => {
    const fs = getFs();
    if (!fs) {return;}
    for (const dir of ["/home", "/home/web_user", "/home/web_user/.renpy"]) {
      if (!fs.analyzePath(dir).exists) {try {fs.mkdir(dir);} catch { /* ignore */ }}
    }
    if (saves.restoredEntries) {
      const ov = restoreRenpySavesToFS(fs, saves.restoredEntries);
      opts.onPendingOverlay(ov);
    }
    // Never sync to browser-global IDBFS; host-owned Retrom saves own persistence.
    fs.syncfs = (_populate: boolean, cb?: (err: unknown) => void) => {
      if (!_populate) {opts.onSyncFs();}
      if (typeof cb === "function") {cb(null);}
    };
  };

  if (assets.engine === "renpy8") {
    const dataUrl = URL.createObjectURL(new Blob([assets.dataBytes as Uint8Array<ArrayBuffer>], {type: "application/octet-stream"}));
    engineBlobUrls.push(dataUrl);
    host.Module = {
      canvas,
      locateFile: (path: string) => path.endsWith(".data") ? dataUrl : path,
      print: () => {},
      printErr: () => {},
      setStatus: () => {},
      onAbort: reason => opts.onFatal(new Error(`RENPY_WASM_ABORT:${String(reason)}`)),
      instantiateWasm: (imports, receiveInstance) => {
        imports.a["M"] = sleepSuspending;
        imports.a["fi"] = () => 0;
        imports.a["Ta"] = () => 0;
        void WebAssembly.instantiate(assets.wasmBytes as Uint8Array<ArrayBuffer>, imports as WebAssembly.Imports)
          .then(({instance, module}) => {
            const wrapped = Object.assign({}, instance.exports) as Record<string, unknown>;
            const rawMain = instance.exports["Wi"];
            if (typeof rawMain === "function") {
              const pMain = promising(rawMain as (...args: never[]) => unknown);
              wrapped["Wi"] = (...args: never[]) => {
                pMain(...args).catch(err => {if (!opts.isStopped()) {opts.onFatal(err);}});
                return 0;
              };
            }
            receiveInstance({exports: wrapped}, module);
          })
          .catch(opts.onFatal);
        return {};
      },
      preRun: [() => {
        initSaveDir();
        const fs = getFs();
        if (fs) {
          fs.writeFile("/game.zip", assets.engineZipBytes.slice(), {canOwn: true});
        }
      }],
    };
    scripts.push(await loadScript(doc, assets.jsUrl, signal));
    return;
  }

  // Ren'Py 7.8.7 (Python 2.7 / SDL2)
  const pyappUrl = URL.createObjectURL(new Blob([assets.pyappDataBytes as Uint8Array<ArrayBuffer>], {type: "application/octet-stream"}));
  const pythonHomeUrl = URL.createObjectURL(new Blob([assets.pythonHomeDataBytes as Uint8Array<ArrayBuffer>], {type: "application/octet-stream"}));
  const engineZipUrl = URL.createObjectURL(new Blob([assets.engineZipBytes as Uint8Array<ArrayBuffer>], {type: "application/zip"}));
  engineBlobUrls.push(pyappUrl, pythonHomeUrl, engineZipUrl);

  host.DEFAULT_GAME_FILENAME = engineZipUrl;
  host.gameExtractAndRun = () => {
    if (opts.isStopped() || !host.Module?.ccall) {return;}
    const initRet = host.Module.ccall("PyRun_SimpleString", "number", ["string"], [
      buildRenpy7ExtractInitScript(opts.includeBundledCjkFont),
    ]);
    if (initRet !== 0) {
      opts.onFatal(new Error("RENPY7_ENGINE_EXTRACT_FAILED"));
      return;
    }
    const stepScript = buildRenpy7ExtractStepScript();
    const runStep = () => {
      if (opts.isStopped() || !host.Module?.ccall) {return;}
      const ret = host.Module.ccall("PyRun_SimpleString", "number", ["string"], [stepScript]);
      if (ret !== 0) {
        opts.onFatal(new Error("RENPY7_ENGINE_EXTRACT_FAILED"));
        return;
      }
      if (getFs()?.analyzePath("/game.zip").exists) {
        frameWindow.setTimeout(runStep, 2);
        return;
      }
      frameWindow.setTimeout(() => {
        if (!opts.isStopped()) {
          host.Module?.ccall?.("pyapp_runmain", "", [], [], {async: true});
        }
      }, 2);
    };
    runStep();
  };

  host.Module = {
    canvas,
    locateFile: (path: string) => {
      if (path.endsWith("pyapp.data")) {return pyappUrl;}
      if (path.endsWith("pythonhome.data")) {return pythonHomeUrl;}
      return path;
    },
    print: () => {},
    printErr: () => {},
    setStatus: () => {},
    onAbort: reason => opts.onFatal(new Error(`RENPY_WASM_ABORT:${String(reason)}`)),
    instantiateWasm: (imports, receiveInstance) => {
      imports.a["A"] = sleepSuspending;
      void WebAssembly.instantiate(assets.wasmBytes as Uint8Array<ArrayBuffer>, imports as WebAssembly.Imports)
        .then(({instance, module}) => {
          const wrapped = Object.assign({}, instance.exports) as Record<string, unknown>;
          for (const key of ["ci", "di"]) {
            const rawFn = instance.exports[key];
            if (typeof rawFn === "function") {
              const pFn = promising(rawFn as (...args: never[]) => unknown);
              wrapped[key] = (...args: never[]) => {
                pFn(...args).catch(err => {if (!opts.isStopped()) {opts.onFatal(err);}});
                return 0;
              };
            }
          }
          receiveInstance({exports: wrapped}, module);
        })
        .catch(opts.onFatal);
      return {};
    },
    preRun: [initSaveDir],
  };

  scripts.push(await loadScript(doc, assets.pythonHomeDataJsUrl, signal));
  scripts.push(await loadScript(doc, assets.pyappDataJsUrl, signal));
  scripts.push(await loadScript(doc, assets.jsUrl, signal));
}
