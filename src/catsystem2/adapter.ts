import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {MountedRuntimeAdapter, RuntimeExitReporter} from "../internal-adapter.js";
import {abortable} from "../content-io/abort.js";
import {withStartupTask} from "../provider/startup.js";
import {touchGamepadProfiles} from "../provider/touch-gamepad-layout.js";
import {CatSystem2Content, type CatSystem2File, type MountedCatSystem2File} from "./content.js";
import {loadCatSystem2, type CatSystem2Engine, type CatSystem2Core, type CatSystem2SceneWorkers} from "./core.js";
import {installCatSystem2Input} from "./input.js";
import {mountedMovieSource, preparedMovies, sidecarDirectory} from "./media.js";
import {catSystem2NativeSaves} from "./native-saves.js";

export type CatSystem2Parameters = {indexURL: string; contentDigest: string; runtimeBaseURL: string; storageNamespace: string};
type Dependencies = {load(url: string): Promise<CatSystem2Core>; audio(window: Window): AudioContext};
const defaultDependencies: Dependencies = {load: loadCatSystem2, audio: win => new (win as Window & {AudioContext: typeof AudioContext}).AudioContext()};

export async function mountCatSystem2(parameters: CatSystem2Parameters, target: HTMLElement, frameWindow: Window,
    restore: Uint8Array | null, content: AdapterContentOptions, reportExit: RuntimeExitReporter,
    dependencies: Dependencies = defaultDependencies): Promise<MountedRuntimeAdapter> {
  const saveCancellation = new AbortController();
  const saveSignal = content.signal ? AbortSignal.any([content.signal, saveCancellation.signal]) : saveCancellation.signal;
  const saves = catSystem2NativeSaves(parameters.contentDigest, restore, saveSignal);
  const project = new CatSystem2Content(content);
  const {surface, canvas, video, fit} = createSurface(frameWindow.document);
  let core: CatSystem2Core, engine: CatSystem2Engine | undefined, context: AudioContext | undefined;
  let input: ReturnType<typeof installCatSystem2Input> | undefined;
  let startupWorkers: CatSystem2SceneWorkers | undefined;
  let stopped = false, nativeClosed = false, operation = Promise.resolve();
  let closing: Promise<void> | undefined, finalizing: Promise<void> | undefined;
  const frames = frameLoop(frameWindow, {
    active: () => !stopped && !nativeClosed,
    frame: async count => {
      input?.samplePad();
      if (count) {await engine!.step(count);}
      if (stopped || nativeClosed) {return false;}
      await engine!.render(); fit();
      return true;
    },
    failure: error => {if (!stopped) {content.onFailure?.(asError(error));}},
  });
  const exit = () => closing ??= (async () => {
    stopped = true; saveCancellation.abort();
    input?.close(); content.signal?.removeEventListener("abort", cancel);
    const frame = frames.stop();
    const modal = Promise.resolve().then(() => engine?.cancelHostModal?.());
    const abandonedWorkers = startupWorkers;
    startupWorkers = undefined;
    const workers = Promise.resolve().then(() => abandonedWorkers?.close());
    const completed = await Promise.allSettled([modal, frame, operation, finalizing, project.close(), workers]);
    try {
      if (engine) {await engine.dispose();}
      else {await context?.close();}
    } finally {surface.remove();}
    const failed = completed.find(result => result.status === "rejected");
    if (failed) {throw failed.reason;}
  })();
  const cancel = () => {void exit().catch(error => content.onFailure?.(asError(error)));};
  const onClosed = () => {
    if (stopped || nativeClosed) {return;}
    nativeClosed = true;
    input?.close();
    const active = engine, frame = frames.stop();
    finalizing = Promise.all([frame, operation]).then(async () => {
      if (stopped) {return;}
      if (!active || !saves.availability(active).available) {reportExit(); return;}
      try {
        const checkpoint = await saves.export(active);
        if (!stopped) {reportExit({checkpoint, screenshot: null});}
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
      finally {if (!stopped && !nativeClosed) {frames.start();}}
    });
    operation = result.then(() => {}, () => {});
    return result;
  };
  try {
    const [modules, files] = await Promise.all([dependencies.load(parameters.runtimeBaseURL), project.load(parameters.indexURL, parameters.contentDigest)]);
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
    const mounted = new Map([...files].filter(([path]) => !path.startsWith(sidecarDirectory))
      .map(([path, file]) => {
        const range = new core.RangeFile(file.size, file.read);
        originals.set(range, file);
        return [path, range];
      }));
    const game = new core.GameFiles(mounted, {identity: parameters.contentDigest, convertedMovie: mountedMovieSource(originals, prepared)});
    await game.open();
    content.signal?.throwIfAborted();
    target.append(surface);
    context = dependencies.audio(frameWindow);
    const audio = context;
    const unlock = () => {if (audio.state === "suspended") {void audio.resume().catch(() => {});}};
    canvas.addEventListener("pointerdown", unlock); canvas.addEventListener("keydown", unlock);
    unlock();
    engine = new core.CatSystem2({game, audioContext: audio, canvas, video, onClosed, storageNamespace: parameters.storageNamespace,
      ...(content.contentSession.preloaded ? {prepareSceneWorkers: false, sceneWorkers: startupWorkers} : {})});
    if (engine.storageNamespace !== parameters.storageNamespace || typeof engine.cancelHostModal !== "function" ||
        typeof engine.gameSaveStatus !== "function" || typeof engine.exportGameSave !== "function") {
      throw new Error("RUNTIME_CATSYSTEM2_ABI_MISMATCH");
    }
    startupWorkers = undefined;
    await engine.initialize({gameSave: saves.gameSave, signal: saveSignal});
    saveSignal.throwIfAborted();
    saves.restored(engine);
    await engine.render(); fit();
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
      const capture = operation.then(() => {
        if (stopped || nativeClosed || !engine || request?.intent === "CAPTURE") {throw new Error("RUNTIME_CATSYSTEM2_SAVE_UNAVAILABLE");}
        return saves.export(engine);
      });
      operation = capture.then(() => {}, () => {});
      return capture;
    },
    acknowledgeCheckpoint: async checkpoint => {saves.acknowledge(checkpoint);},
    exit,
    getCanvas: () => stopped ? null : canvas,
    getFrameCount: () => frames.count,
    getCheckpointAvailability: () => saves.availability(stopped || nativeClosed ? undefined : engine),
    screenshot: () => exclusive(() => new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => {
      if (blob?.size) {resolve(blob);} else {reject(new Error("PLAYER_SCREENSHOT_UNAVAILABLE"));}
    }, "image/png"))),
    setInputFilter: async policy => input?.suppress(policy?.suppressInput === true),
    pause: async () => {await frames.stop();},
    resume: async () => frames.start(),
    setVolume: null,
  };
}

function asError(error: unknown) {return error instanceof Error ? error : new Error(String(error));}

function createSurface(document: Document) {
  const surface = document.createElement("div"), canvas = document.createElement("canvas"), video = document.createElement("video");
  surface.id = "stage";
  surface.style.cssText = "position:absolute;inset:0;margin:auto";
  canvas.style.cssText = "width:100%;height:100%";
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

function frameLoop(win: Window, options: {active(): boolean; frame(steps: number): Promise<boolean>; failure(error: unknown): void}) {
  let running = false, request: number | null = null, current = Promise.resolve();
  let previous: number | null = null, elapsed = 0, count = 1;
  const frame = (now: number) => {
    request = null;
    if (!running || !options.active()) {return;}
    elapsed += Math.min(100, previous === null ? 1000 / 60 : Math.max(0, now - previous)) * 0.06;
    previous = now;
    const steps = Math.min(6, Math.floor(elapsed));
    elapsed -= steps;
    current = options.frame(steps).then(presented => {
      if (presented) {count++;}
      if (running && options.active()) {request = win.requestAnimationFrame(frame);}
    }).catch(options.failure);
  };
  return {
    start: () => {
      if (running || !options.active()) {return;}
      running = true; previous = null; elapsed = 0; request = win.requestAnimationFrame(frame);
    },
    stop: () => {
      running = false;
      if (request !== null) {win.cancelAnimationFrame(request); request = null;}
      return current;
    },
    get count() {return count;},
  };
}
