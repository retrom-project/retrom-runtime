import type {MountedRuntimeAdapter} from "../internal-adapter.js";
import type {ContentReaderV1} from "../../contracts/content-io/v1/content-io.js";
import {verifiedContentAsset} from "../content-io/bootstrap.js";
import {fileContentSource, type AdapterContentOptions} from "../provider/content-inputs.js";
import {withStartupTask} from "../provider/startup.js";
import {prepareMameCore, type MameParameters} from "./core.js";
import {planArcadeContent} from "./files.js";
import {installInput} from "./input.js";
import {mameTouchGamepad} from "./touch-gamepad.js";
import {MameAudio} from "./audio.js";
import {captureVideo} from "./video.js";
import {checkpointFormat, checkpointLimit, decodeState, encodeState} from "./state.js";
import {MameWorkerClient} from "./worker-client.js";
import {decodeWorkerState, encodeWorkerState, type MameWorkerState} from "./worker-state.js";
import type {MameFrame, MameInputEvent, MameWorkerBoot} from "./worker.js";

const workerBootTimeoutMs = 300000;
const maxDeltaMs = 100;
const maxLagFrames = 3;

export async function mountMameWorker(config: Extract<MameParameters, {arcade: true}>, target: HTMLElement, win: Window,
  restorePayload: Uint8Array | null, content: AdapterContentOptions): Promise<MountedRuntimeAdapter> {
  const session = content.contentSession;
  if (!session.createSyncChannelGroup) {throw new Error("MAME_CONTENT_INVALID");}
  const plan = planArcadeContent(config);
  content.signal?.throwIfAborted();
  const hasMedia = Boolean(config.media?.length);
  const readers: ContentReaderV1[] = [], urls: string[] = [];
  let pendingPort: MessagePort | null = null;
  const client = new MameWorkerClient(), canvas = win.document.createElement("canvas");
  canvas.tabIndex = 0; canvas.setAttribute("aria-label", `MAME Arcade (${config.machine})`);
  let audio: MameAudio | undefined, input: ReturnType<typeof installInput> | undefined;
  let pacer: ReturnType<typeof createStepPacer> | undefined;
  let stopped = false, paused = false, frameCount = 1;
  let state: MameFrame, build: string;
  let exitPromise: Promise<void> | undefined;
  const identity = plan.identity;
  const events: MameInputEvent[] = [];
  const active = () => {if (stopped) {throw new Error("MAME_RUNTIME_STOPPED");}};
  const unlock = () => {if (!stopped && !paused) {void audio?.resume().catch(() => undefined);}};
  const exit = () => exitPromise ??= (async () => {
    stopped = true; pacer?.stop(); input?.stop();
    content.signal?.removeEventListener("abort", abort); win.removeEventListener("pointerdown", unlock); win.removeEventListener("keydown", unlock);
    pendingPort?.close(); pendingPort = null;
    await Promise.allSettled(readers.splice(0).map(reader => reader.close()));
    try {await client.request("STOP", null, [], 2000);} catch { /* Closing content already wakes blocked native reads. */ }
    client.close(); for (const url of urls.splice(0)) {URL.revokeObjectURL(url);} canvas.remove(); await audio?.stop();
  })();
  const abort = () => {void exit();};
  content.signal?.addEventListener("abort", abort, {once: true});
  try {
    const core = await prepareMameCore(config, content);
    build = core.manifest.build;
    const restore = restorePayload ? await (async () => {
      const decoded = await decodeState(identity, build, restorePayload);
      return hasMedia ? decodeWorkerState(decoded) : {native: decoded, files: []};
    })() : null;
    const contentMount = await withStartupTask(content.startup, "CONTENT_MOUNT", async () => {
      const mounted: {fileId: string; path: string; size: number}[] = [];
      for (const entry of plan.rangeFiles) {
        content.signal?.throwIfAborted();
        const policy = session.inputPolicy(entry.role);
        const reader = await session.open(fileContentSource(entry.source, policy, entry.purpose), policy, content.signal);
        if (stopped) {await reader.close(); throw new DOMException("Aborted", "AbortError");}
        readers.push(reader);
        mounted.push({fileId: reader.id, path: entry.path, size: entry.source.sizeBytes});
      }
      content.signal?.throwIfAborted();
      const channel = await session.createSyncChannelGroup!(mounted.map(file => file.fileId));
      if (stopped) {channel.port.close(); throw new DOMException("Aborted", "AbortError");}
      pendingPort = channel.port;
      return {channel, files: mounted};
    });
    const syncURL = URL.createObjectURL(await verifiedContentAsset(new URL(config.runtimeBaseUrl, globalThis.location?.href).href,
      content.assetIndex, "sync-client.mjs", content.signal));
    if (stopped) {URL.revokeObjectURL(syncURL); throw new DOMException("Aborted", "AbortError");}
    urls.push(syncURL);
    const offscreen = canvas.transferControlToOffscreen();
    const payload: MameWorkerBoot = {code: core.loaded[0], wasm: core.loaded[1], family: core.loaded[2], build, assetBaseURL: core.base.href,
      files: plan.files, canvas: offscreen, syncClientURL: syncURL, content: contentMount,
      sessionState: hasMedia, restore, maxStateBytes: checkpointLimit - 108};
    const buffers = [...core.loaded, ...plan.files.map(file => file.bytes), ...(restore ? [restore.native, ...restore.files.map(file => file.bytes)] : [])].map(bytes => bytes.buffer as ArrayBuffer);
    content.signal?.throwIfAborted(); active();
    const transferPort = contentMount.channel.port;
    pendingPort = null;
    state = await withStartupTask(content.startup, "CORE_INITIALIZATION", () => client.request<MameFrame>("BOOT", payload,
      [...new Set(buffers), offscreen, transferPort], workerBootTimeoutMs, content.startupActivity));
    validateFrame(state);
    audio = new MameAudio(state.rate, win);
    input = installInput(win, {
      _retrom_mame_key: (id, down) => events.push(["_retrom_mame_key", id, down]),
      _retrom_mame_button: (id, down) => events.push(["_retrom_mame_button", id, down]),
      _retrom_mame_axis: (id, value) => events.push(["_retrom_mame_axis", id, value]),
    }, config.machine, true);
    active(); target.append(canvas); canvas.focus();
    win.addEventListener("pointerdown", unlock); win.addEventListener("keydown", unlock); unlock();
    pacer = createStepPacer({
      win,
      fps: () => state.fps,
      step: () => {
        input!.input.poll(win.document.hidden ? [] : Array.from(win.navigator.getGamepads?.() ?? []));
        return client.request<MameFrame>("STEP", {count: 1, events: events.splice(0)});
      },
      onFrame: next => {
        state = next; frameCount += 1;
        for (const samples of state.audio) {audio!.pushSamples(samples);}
      },
      onError: async error => {
        if (!stopped) {await exit(); content.onFailure?.(error instanceof Error ? error : new Error("MAME_EXECUTION_FAILED"));}
      },
    });
    pacer.start();
  } catch (error) {await exit(); throw error;}
  return {
    touchGamepad: mameTouchGamepad(config.machine, true),
    exit, getCanvas: () => stopped ? null : canvas, getFrameCount: () => frameCount, getDisplayAspectRatio: () => state.aspect,
    getCheckpointAvailability: () => stopped ? {available: false, blocker: "NOT_READY"} : state.checkpointSize > 0 && state.checkpointSize <= checkpointLimit - 108
      ? {available: true, blocker: null} : {available: false, blocker: "UNSUPPORTED"},
    checkpoint: async () => {active(); const snapshot = await client.request<MameWorkerState>("SAVE");
      const payload = hasMedia ? encodeWorkerState(snapshot) : snapshot.native;
      const bytes = await encodeState(identity, build, payload); active(); return {bytes, format: checkpointFormat};},
    pause: async () => {active(); paused = true; await pacer!.pause(); active(); input!.input.clear();
      await client.request("STEP", {count: 0, events: events.splice(0)}); await audio!.pause();},
    resume: async () => {active(); if (!paused) {return;} paused = false; unlock(); pacer!.resume();},
    screenshot: async () => {active(); return captureVideo(canvas, state.aspect);},
    setVolume: value => audio!.setVolume(value),
  };
}

type StepPacerOptions = {
  win: Window;
  fps: () => number;
  step: () => Promise<MameFrame>;
  onFrame: (next: MameFrame) => void;
  onError: (error: unknown) => Promise<void>;
};

function createStepPacer(options: StepPacerOptions) {
  let active = true, paused = false, animation = 0, generation = 0;
  let lastTime: number | null = null, accumulator = 0;
  let stepping = false, inFlight: Promise<void> = Promise.resolve();
  const frameMs = () => 1000 / options.fps();
  const schedule = () => {
    if (!active || paused || animation) {return;}
    animation = options.win.requestAnimationFrame(onAnimationFrame);
  };
  const onAnimationFrame = (time: number) => {
    animation = 0;
    if (!active || paused) {return;}
    const duration = frameMs();
    const delta = lastTime === null ? duration : Math.max(0, Math.min(maxDeltaMs, time - lastTime));
    lastTime = time;
    accumulator = Math.min(accumulator + delta, duration * maxLagFrames);
    schedule();
    pump();
  };
  const pump = () => {
    if (!active || paused || stepping) {return;}
    const duration = frameMs();
    if (accumulator < duration - Math.min(2, duration * 0.12)) {return;}
    accumulator -= duration;
    stepping = true;
    const token = generation;
    inFlight = options.step().then(next => {
      stepping = false;
      if (!active || paused || token !== generation) {return;}
      options.onFrame(next);
      pump();
    }, async error => {
      stepping = false;
      if (active) {await options.onError(error);}
    });
  };
  return {
    start: () => schedule(),
    pause: async () => {
      paused = true; generation += 1;
      options.win.cancelAnimationFrame(animation); animation = 0;
      await inFlight;
    },
    resume: () => {
      if (!active || !paused) {return;}
      paused = false; lastTime = null; accumulator = 0;
      schedule();
    },
    stop: () => {
      active = false; paused = true; generation += 1;
      options.win.cancelAnimationFrame(animation); animation = 0;
    },
  };
}

function validateFrame(state: MameFrame) {
  if (!Number.isFinite(state.fps) || state.fps < 20 || state.fps > 120 || !Number.isFinite(state.rate) || state.rate < 8000 || state.rate > 96000 ||
    !Number.isFinite(state.aspect) || state.aspect <= 0 || state.aspect > 10) {throw new Error("MAME_AV_INVALID");}
}
