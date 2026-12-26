import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {MountedRuntimeAdapter, RuntimeExitReporter} from "../internal-adapter.js";
import {abortable} from "../content-io/abort.js";
import {ContentIOError} from "../content-io/errors.js";
import {reclaimContentCache} from "../content-io/store/reclaim.js";
import {withStartupTask} from "../provider/startup.js";
import {readCoreDiagnosticSnapshot} from "../provider/core-diagnostic-snapshot.js";
import {touchGamepadProfiles} from "../provider/touch-gamepad-layout.js";
import {loadOptionalTextHook, type TranslationBlobSource} from "../provider/translation-hook.js";
import {CatSystem2Content, type CatSystem2File, type MountedCatSystem2File} from "./content.js";
import {loadCatSystem2, type CatSystem2Engine, type CatSystem2Core, type CatSystem2SceneWorkers} from "./core.js";
import {installCatSystem2Input} from "./input.js";
import {catSystem2DerivedMediaDir, mountedMovieSource, preparedMovies} from "./media.js";
import {catSystem2NativeSaves} from "./native-saves.js";
import {catSystem2SaveIdentity, type CatSystem2TextEncoding} from "./options.js";

export type CatSystem2Parameters = {indexURL: string; indexDigest: string; contentDigest: string; runtimeBaseURL: string; storageNamespace: string;
  overlayRoot?: string; overlayFontPath?: string; textCodepagePath?: string; enginePath?: string; textEncoding?: CatSystem2TextEncoding;
  translation?: TranslationBlobSource | null};
type Dependencies = {load(url: string): Promise<CatSystem2Core>; audio(window: Window): AudioContext};
const defaultDependencies: Dependencies = {load: loadCatSystem2, audio: win => new (win as Window & {AudioContext: typeof AudioContext}).AudioContext()};

export async function mountCatSystem2(parameters: CatSystem2Parameters, target: HTMLElement, frameWindow: Window,
    restore: Uint8Array | null, content: AdapterContentOptions, reportExit: RuntimeExitReporter,
    dependencies: Dependencies = defaultDependencies): Promise<MountedRuntimeAdapter> {
  const saveCancellation = new AbortController();
  const saveSignal = content.signal ? AbortSignal.any([content.signal, saveCancellation.signal]) : saveCancellation.signal;
  const project = new CatSystem2Content(content);
  const {surface, canvas, video, fit} = createSurface(frameWindow.document);
  const frameCapture = createFrameCapture(frameWindow.document, canvas, () => frameWindow.performance.now());
  const saves = catSystem2NativeSaves(catSystem2SaveIdentity(parameters.contentDigest, parameters.overlayRoot), restore, saveSignal, {
    isBlankFrame: frameCapture.isBlankFrame,
    captureScreenshot: frameCapture.captureNonBlank,
  });
  let core: CatSystem2Core, engine: CatSystem2Engine | undefined, context: AudioContext | undefined;
  let input: ReturnType<typeof installCatSystem2Input> | undefined;
  let startupWorkers: CatSystem2SceneWorkers | undefined;
  let stopped = false, nativeClosed = false, paused = false, operation = Promise.resolve();
  let closing: Promise<void> | undefined, finalizing: Promise<void> | undefined;
  const frames = frameLoop(frameWindow, {
    active: () => !stopped && !nativeClosed,
    beginWait: () => engine?.beginFrameWait() ?? null,
    sampleWait: wait => engine!.frameWaitTime(wait),
    suspend: () => engine?.suspendFramePacing(),
    frame: async (count, wait, timer) => {
      input?.samplePad();
      if (wait) {await engine!.step(count, wait, timer);}
      else if (count) {await engine!.step(count);}
      if (stopped || nativeClosed) {return false;}
      await engine!.render(); fit(); frameCapture.observe();
      return true;
    },
    failure: error => {if (!stopped) {content.onFailure?.(asError(error));}},
  });
  const exit = () => closing ??= (async () => {
    stopped = true; saveCancellation.abort();
    input?.close(); content.signal?.removeEventListener("abort", cancel);
    const frame = frames.stop(false);
    const modal = Promise.resolve().then(() => engine?.cancelHostModal?.());
    const abandonedWorkers = startupWorkers;
    startupWorkers = undefined;
    const workers = Promise.resolve().then(() => abandonedWorkers?.close());
    let projectClosed: Promise<void> | undefined;
    const closeProject = () => projectClosed ??= project.close();
    let drainTimer: ReturnType<typeof setTimeout> | undefined;
    if (!engine) {void closeProject().catch(() => {});}
    else {drainTimer = setTimeout(() => {void closeProject().catch(() => {});}, 3000);}
    const completed = await Promise.allSettled([modal, frame, operation, finalizing, workers]);
    if (drainTimer !== undefined) {clearTimeout(drainTimer);}
    const contentAborted = Boolean(projectClosed || content.signal?.aborted);
    let disposeError: unknown;
    try {
      if (engine) {await engine.dispose();}
      else {await context?.close();}
    } catch (error) {
      if (!isAbortOnly(error, contentAborted)) {disposeError = error;}
    } finally {frameCapture.dispose(); surface.remove();}
    const projectResult = await Promise.allSettled([closeProject()]);
    if (disposeError) {throw disposeError;}
    const failed = [...completed, ...projectResult].find(result => result.status === "rejected");
    if (failed) {throw failed.reason;}
  })();
  const cancel = () => {void exit().catch(error => content.onFailure?.(asError(error)));};
  const onClosed = () => {
    if (stopped || nativeClosed) {return;}
    nativeClosed = true;
    input?.close();
    const active = engine, frame = frames.stop(false);
    finalizing = Promise.all([frame, operation]).then(async () => {
      if (stopped) {return;}
      if (!active || !saves.availability(active).available) {reportExit(); return;}
      try {
        const checkpoint = await saves.export(active);
        const screenshot = checkpoint.screenshot && checkpoint.screenshot !== "UNCHANGED" ? checkpoint.screenshot : null;
        if (!stopped) {reportExit({checkpoint, screenshot});}
      } catch (error) {
        if (!stopped) {content.onFailure?.(asError(error));}
      }
    });
  };
  const exclusive = <T>(run: (active: CatSystem2Engine) => Promise<T>) => {
    const result = operation.then(async () => {
      await frames.stop();
      if (stopped || nativeClosed || !engine) {throw new Error("RUNTIME_CATSYSTEM2_STOPPED");}
      try {return await run(engine);}
      finally {if (!stopped && !nativeClosed && !paused) {frames.start();}}
    });
    operation = result.then(() => {}, () => {});
    return result;
  };
  try {
    const [modules, files, compiledHook] = await Promise.all([
      dependencies.load(parameters.runtimeBaseURL),
      project.load(parameters.indexURL, parameters.indexDigest),
      loadOptionalTextHook(content, parameters.translation, parameters.overlayRoot ?? null, content.signal),
    ]);
    core = modules;
    if (content.contentSession.preloaded) {
      const prepare = core.prepareBrowserModules;
      if (!prepare) {throw new Error("RUNTIME_CATSYSTEM2_ABI_MISMATCH");}
      const signal = content.signal;
      await withStartupTask(content.startup, "CORE_ASSETS", () => abortable(prepare({signal, prepareSceneWorkers: true}).then(workers => {
        if (signal?.aborted || stopped) {workers?.close();}
        else {startupWorkers = workers;}
      }), signal));
    }
    const prepared = await preparedMovies(files, content.signal);
    const originals = new WeakMap<CatSystem2File, MountedCatSystem2File>();
    const mounted = new Map([...files].filter(([path]) => !path.startsWith(catSystem2DerivedMediaDir))
      .map(([path, file]) => {
        const range = new core.RangeFile(file.size, file.read);
        originals.set(range, file);
        return [path, range];
      }));
    const game = new core.GameFiles(mounted, {identity: parameters.contentDigest, convertedMovie: mountedMovieSource(originals, prepared),
      overlayRoots: parameters.overlayRoot ? [parameters.overlayRoot] : [],
      overlayFontPath: parameters.overlayFontPath, textCodepagePath: parameters.textCodepagePath, enginePath: parameters.enginePath});
    await game.open();
    content.signal?.throwIfAborted();
    target.append(surface);
    context = dependencies.audio(frameWindow);
    const audio = context;
    const unlock = () => {if (!paused && !stopped && audio.state === "suspended") {void audio.resume?.().catch(() => {});}};
    canvas.addEventListener("pointerdown", unlock); canvas.addEventListener("keydown", unlock);
    unlock();
    engine = new core.CatSystem2({game, audioContext: audio, canvas, video, onClosed, storageNamespace: parameters.storageNamespace,
      textEncoding: parameters.textEncoding,
      ...(compiledHook ? {textHook: compiledHook.binary} : {}),
      frameSource: {now: () => frameWindow.performance.now()},
      reclaimStorage: ({targetBytes}) => reclaimContentCache({targetBytes, signal: saveSignal}),
      ...(content.contentSession.preloaded ? {prepareSceneWorkers: false, sceneWorkers: startupWorkers} : {})});
    assertCatSystem2EngineAbi(engine, parameters.storageNamespace);
    startupWorkers = undefined;
    await engine.initialize({gameSave: saves.gameSave, signal: saveSignal});
    saveSignal.throwIfAborted();
    saves.restored(engine);
    await engine.render(); fit(); frameCapture.observe(true);
    input = installCatSystem2Input(frameWindow, canvas, engine);
    content.signal?.addEventListener("abort", cancel, {once: true});
    content.signal?.throwIfAborted();
    frames.start();
    canvas.focus({preventScroll: true});
  } catch (error) {await exit(); throw error;}
  return {
    canvasLayout: "CORE",
    touchGamepad: touchGamepadProfiles.twoButton,
    checkpoint: request => {
      const capture = operation.then(async () => {
        if (stopped || nativeClosed || !engine || request?.intent === "CAPTURE") {throw new Error("RUNTIME_CATSYSTEM2_SAVE_UNAVAILABLE");}
        const initial = saves.availability(engine);
        if (!initial.available && initial.blocker !== "BUSY") {throw new Error("RUNTIME_CATSYSTEM2_SAVE_UNAVAILABLE");}
        await frames.stop();
        if (stopped || nativeClosed || !engine) {throw new Error("RUNTIME_CATSYSTEM2_SAVE_UNAVAILABLE");}
        try {return await saves.export(engine);}
        finally {if (!stopped && !nativeClosed && !paused) {frames.start();}}
      });
      operation = capture.then(() => {}, () => {});
      return capture;
    },
    acknowledgeCheckpoint: async checkpoint => {saves.acknowledge(checkpoint);},
    exit,
    getCanvas: () => stopped ? null : canvas,
    getFrameCount: () => frames.count,
    getCheckpointAvailability: () => saves.availability(stopped || nativeClosed ? undefined : engine),
    getDiagnosticSnapshot: () => stopped || nativeClosed || !engine ? null : readCoreDiagnosticSnapshot(engine),
    screenshot: () => exclusive(() => new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => {
      if (blob?.size) {resolve(blob);} else {reject(new Error("PLAYER_SCREENSHOT_UNAVAILABLE"));}
    }, "image/png"))),
    setInputFilter: async policy => input?.suppress(policy?.suppressInput === true),
    pause: async () => {paused = true; await frames.stop(); if (!stopped && context?.state === "running") {await context.suspend?.().catch(() => {});}},
    resume: async () => {if (stopped) {return;} paused = false; if (context?.state === "suspended") {void context.resume?.().catch(() => {});} frames.start();},
    setVolume: null,
  };
}

function assertCatSystem2EngineAbi(engine: CatSystem2Engine, storageNamespace: string) {
  if (engine.storageNamespace !== storageNamespace || typeof engine.cancelHostModal !== "function" ||
      typeof engine.gameSaveStatus !== "function" || typeof engine.exportGameSave !== "function" ||
      typeof engine.beginFrameWait !== "function" || typeof engine.frameWaitTime !== "function" ||
      typeof engine.suspendFramePacing !== "function") {
    throw new Error("RUNTIME_CATSYSTEM2_ABI_MISMATCH");
  }
}

function asError(error: unknown) {return error instanceof Error ? error : new Error(String(error));}

const MAX_SCREENSHOT_BYTES = 16 * 1024 * 1024;
const INITIAL_VISIBLE_INTERVAL_MS = 400;
const REFRESH_VISIBLE_INTERVAL_MS = 4000;
const MAX_LAST_VISIBLE_WIDTH = 640;

function validPngBlob(blob: Blob | null): blob is Blob {
  return Object.prototype.toString.call(blob) === "[object Blob]" &&
    blob!.size > 0 && blob!.size <= MAX_SCREENSHOT_BYTES && blob!.type === "image/png";
}

function canvasToPng(source: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise(resolve => {
    try {
      source.toBlob(blob => resolve(validPngBlob(blob) ? blob : null), "image/png");
    } catch {
      resolve(null);
    }
  });
}

function createFrameCapture(document: Document, canvas: HTMLCanvasElement, now: () => number) {
  let sampleCanvas: HTMLCanvasElement | undefined;
  let sampleContext: CanvasRenderingContext2D | null | undefined;
  let lastVisibleCanvas: HTMLCanvasElement | undefined;
  let lastVisibleContext: CanvasRenderingContext2D | null | undefined;
  let hasLastVisible = false;
  let lastSampleAt = -Infinity;

  const maxChannel = (): number | null => {
    if (canvas.width <= 0 || canvas.height <= 0) {return null;}
    try {
      if (sampleContext === undefined) {
        sampleCanvas = document.createElement("canvas");
        sampleCanvas.width = 16; sampleCanvas.height = 9;
        sampleContext = sampleCanvas.getContext("2d", {willReadFrequently: true});
      }
      if (!sampleContext) {return null;}
      sampleContext.clearRect(0, 0, 16, 9);
      sampleContext.drawImage(canvas, 0, 0, 16, 9);
      const pixels = sampleContext.getImageData(0, 0, 16, 9).data;
      let peak = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] > peak) {peak = pixels[i];}
        if (pixels[i + 1] > peak) {peak = pixels[i + 1];}
        if (pixels[i + 2] > peak) {peak = pixels[i + 2];}
      }
      return peak;
    } catch {
      return null;
    }
  };

  const observe = (force = false) => {
    if (canvas.width <= 0 || canvas.height <= 0) {return;}
    const timestamp = now();
    const interval = hasLastVisible ? REFRESH_VISIBLE_INTERVAL_MS : INITIAL_VISIBLE_INTERVAL_MS;
    if (!force && timestamp - lastSampleAt < interval) {return;}
    lastSampleAt = timestamp;
    const peak = maxChannel();
    if (peak === null || peak <= 4 || (hasLastVisible && peak <= 24)) {return;}
    try {
      if (lastVisibleContext === undefined) {
        lastVisibleCanvas = document.createElement("canvas");
        lastVisibleContext = lastVisibleCanvas.getContext("2d");
      }
      if (!lastVisibleCanvas || !lastVisibleContext) {return;}
      const scale = canvas.width > MAX_LAST_VISIBLE_WIDTH ? MAX_LAST_VISIBLE_WIDTH / canvas.width : 1;
      const targetWidth = Math.max(1, Math.round(canvas.width * scale));
      const targetHeight = Math.max(1, Math.round(canvas.height * scale));
      if (lastVisibleCanvas.width !== targetWidth || lastVisibleCanvas.height !== targetHeight) {
        lastVisibleCanvas.width = targetWidth;
        lastVisibleCanvas.height = targetHeight;
      }
      lastVisibleContext.clearRect(0, 0, targetWidth, targetHeight);
      lastVisibleContext.drawImage(canvas, 0, 0, targetWidth, targetHeight);
      hasLastVisible = true;
    } catch {
      // Ignore transient canvas readback failures.
    }
  };

  return {
    observe,
    isBlankFrame: () => {
      const peak = maxChannel();
      return peak !== null && peak <= 4;
    },
    captureNonBlank: async (): Promise<Blob | null> => {
      const peak = maxChannel();
      if (peak !== null && peak > 4) {return canvasToPng(canvas);}
      if (hasLastVisible && lastVisibleCanvas) {return canvasToPng(lastVisibleCanvas);}
      return null;
    },
    dispose: () => {
      hasLastVisible = false;
      if (sampleCanvas) {sampleCanvas.width = 0; sampleCanvas.height = 0;}
      if (lastVisibleCanvas) {lastVisibleCanvas.width = 0; lastVisibleCanvas.height = 0;}
    },
  };
}

function isAbortOnly(error: unknown, contentAborted: boolean, seen = new Set<unknown>()): boolean {
  if (!error || typeof error !== "object" || seen.has(error)) {return false;}
  seen.add(error);
  if (contentAborted && error instanceof ContentIOError && error.code === "CONTENT_IO_ABORTED") {return true;}
  const {name, errors, cause} = error as {name?: unknown; errors?: unknown; cause?: unknown};
  if (name === "AbortError") {return true;}
  if (name === "AggregateError") {
    return Array.isArray(errors) && errors.length > 0 && errors.every(entry => isAbortOnly(entry, contentAborted, seen));
  }
  return cause !== undefined && isAbortOnly(cause, contentAborted, seen);
}

function createSurface(document: Document) {
  const surface = document.createElement("div"), canvas = document.createElement("canvas"), video = document.createElement("video");
  surface.id = "stage";
  surface.style.cssText = "position:absolute;inset:0;margin:auto";
  canvas.style.cssText = "display:block;width:100%;height:100%;outline:none";
  canvas.tabIndex = 0;
  canvas.setAttribute("aria-label", "CatSystem2");
  video.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:contain";
  video.hidden = true;
  video.playsInline = true;
  surface.append(canvas, video);
  let ratio = 0;
  const fit = () => {
    const next = canvas.width / canvas.height;
    if (!Number.isFinite(next) || next <= 0 || next === ratio) {return;}
    ratio = next;
    surface.style.width = `min(100%, ${ratio * 100}vh)`;
    surface.style.height = `min(100%, ${100 / ratio}vw)`;
  };
  return {surface, canvas, video, fit};
}

function frameLoop(win: Window, options: {active(): boolean; beginWait(): object | null;
  sampleWait(wait: object): number | null; suspend(): void;
  frame(steps: number, wait: object | null, timer: number | null): Promise<boolean>; failure(error: unknown): void}) {
  let running = false, inFlight = false, request: number | null = null, current = Promise.resolve();
  let previous: number | null = null, elapsed = 0, count = 1;
  let wait: object | null = null;
  const schedule = () => {wait = options.beginWait(); request = win.requestAnimationFrame(frame);};
  const frame = (now: number) => {
    request = null;
    if (!running || !options.active()) {return;}
    let timer: number | null;
    try {timer = wait ? options.sampleWait(wait) : null;}
    catch (error) {options.failure(error); return;}
    elapsed += Math.min(100, previous === null ? 1000 / 60 : Math.max(0, now - previous)) * 0.06;
    previous = now;
    const steps = Math.min(6, Math.floor(elapsed));
    elapsed -= steps;
    const returnedWait = wait; wait = null;
    inFlight = true;
    current = options.frame(steps, returnedWait, timer).then(presented => {
      inFlight = false;
      if (presented) {count++;}
      if (running && options.active()) {schedule();}
    }, error => {
      inFlight = false;
      options.failure(error);
    });
  };
  return {
    start: () => {
      if (running || !options.active()) {return;}
      running = true; previous = null; elapsed = 0;
      if (!inFlight) {schedule();}
    },
    stop: (suspend = true) => {
      running = false;
      if (request !== null) {win.cancelAnimationFrame(request); request = null;}
      wait = null;
      return suspend ? current.then(() => {if (options.active()) {options.suspend();}}) : current;
    },
    get count() {return count;},
  };
}
