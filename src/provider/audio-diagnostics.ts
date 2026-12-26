import type {
  RuntimeAudioContextStateV1,
  RuntimeAudioDiagnosticsSnapshotV1,
  RuntimeAudioDiagnosticsV1,
} from "./module-api.js";
import {
  applyGainVolume,
  clampVolume,
  createMasterGain,
  MediaElementVolumeController,
} from "./master-volume.js";

type AudioWindow = Window & {
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
  OfflineAudioContext?: typeof OfflineAudioContext;
  AudioNode?: typeof AudioNode;
};

type TrackedContext = {
  context: AudioContext;
  analyser: AnalyserNode | null;
  gain: GainNode | null;
  buffer: Float32Array<ArrayBuffer> | null;
  nativeConnect: AudioNode["connect"] | null;
};

export type RuntimeAudioStreamTap = {
  tracks: MediaStreamTrack[];
  stop(): void;
};

const MAX_TRACKED_CONTEXTS = 16;
const ANALYSER_FFT_SIZE = 1024;
const SILENCE_DB = -90;
const SILENCE_RMS_THRESHOLD = 10 ** (SILENCE_DB / 20);
const CLIPPING_THRESHOLD = 0.995;
const VALID_STATES = new Set<string>(["running", "suspended", "closed", "interrupted"]);

export const unavailableAudioDiagnosticsSnapshot: RuntimeAudioDiagnosticsSnapshotV1 = Object.freeze({
  observable: false,
  state: "UNINITIALIZED",
  sampleRate: null,
  channelCount: null,
  activeContexts: 0,
  rms: null,
  peak: null,
  db: null,
  clipping: false,
  latencyMs: null,
});

export function createUnavailableAudioDiagnostics(): RuntimeAudioDiagnosticsV1 {
  return {
    read: () => ({...unavailableAudioDiagnosticsSnapshot}),
    stop: () => undefined,
  };
}

export function observeRuntimeAudioWindows(runtimeWindow: Window | null | undefined): RuntimeAudioObserver {
  const observer = createRuntimeAudioObserver();
  if (runtimeWindow) {observer.observeWindow(runtimeWindow);}
  if (typeof window !== "undefined" && runtimeWindow !== window) {observer.observeWindow(window);}
  return observer;
}

export class RuntimeAudioDiagnosticsController {
  private observer: RuntimeAudioObserver | null = null;
  private session: RuntimeAudioDiagnosticsV1 | null = null;

  observe(runtimeWindow: Window | null | undefined) {
    this.observer?.dispose();
    this.observer = observeRuntimeAudioWindows(runtimeWindow);
  }

  start(delegate?: (() => RuntimeAudioDiagnosticsV1) | null): RuntimeAudioDiagnosticsV1 {
    this.session?.stop();
    this.session = delegate ? delegate() : (this.observer?.startSession() ?? createUnavailableAudioDiagnostics());
    return this.session;
  }

  setVolume(value: number): boolean {
    if (!this.observer) {return false;}
    this.observer.setVolume(value);
    return true;
  }

  attachMediaStreamTap(onTrack?: (track: MediaStreamTrack) => void): RuntimeAudioStreamTap {
    return this.observer?.attachMediaStreamTap(onTrack) ?? {tracks: [], stop: () => undefined};
  }

  dispose() {
    this.session?.stop(); this.session = null;
    this.observer?.dispose(); this.observer = null;
  }
}

export interface RuntimeAudioObserver {
  observeWindow(target: Window | null | undefined): () => void;
  read(): RuntimeAudioDiagnosticsSnapshotV1;
  startSession(): RuntimeAudioDiagnosticsV1;
  setVolume(value: number): void;
  getVolume(): number;
  attachMediaStreamTap(onTrack?: (track: MediaStreamTrack) => void): RuntimeAudioStreamTap;
  dispose(): void;
}

export function createRuntimeAudioObserver(): RuntimeAudioObserver {
  const tracked: TrackedContext[] = [];
  const seenContexts = new WeakSet<AudioContext>();
  const destinationTaps = new WeakMap<AudioNode, AudioNode>();
  const observedWindows = new Set<Window>();
  const windowCleanups: Array<() => void> = [];
  const activeStreamTaps = new Set<(entry: TrackedContext) => void>();
  const mediaVolume = new MediaElementVolumeController();
  let volume = 1;
  let observable = false;
  let sawClosed = false;
  let disposed = false;

  function registerContext(context: AudioContext, win: AudioWindow, nativeConnect: AudioNode["connect"] | null) {
    if (disposed || seenContexts.has(context)) {return;}
    if (typeof win.OfflineAudioContext === "function" && context instanceof win.OfflineAudioContext) {return;}
    seenContexts.add(context);
    pruneClosed(tracked, () => {sawClosed = true;});
    if (tracked.length >= MAX_TRACKED_CONTEXTS) {tracked.shift();}
    const tap = createContextTap(context, nativeConnect, volume);
    const entryNode = tap.analyser ?? tap.gain;
    if (entryNode && context.destination) {
      destinationTaps.set(context.destination, entryNode);
    }
    tracked.push(tap);
    for (const attach of activeStreamTaps) {safeCall(() => attach(tap));}
  }

  function observeWindow(target: Window | null | undefined): () => void {
    if (disposed || !target || observedWindows.has(target)) {return () => undefined;}
    const win = target as AudioWindow;
    const cleanups = attachWindowAudioHooks(win, destinationTaps, (context, nativeConnect) => {
      registerContext(context, win, nativeConnect);
    });
    const mediaCleanup = mediaVolume.observe(target);
    if (!cleanups) {
      mediaCleanup();
      return () => undefined;
    }
    cleanups.push(mediaCleanup);

    observedWindows.add(target);
    observable = true;
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) {return;}
      cleaned = true;
      observedWindows.delete(target);
      for (const release of cleanups.reverse()) {safeCall(release);}
    };
    windowCleanups.push(cleanup);
    return cleanup;
  }

  function setVolume(value: number): void {
    if (disposed) {return;}
    volume = clampVolume(value);
    pruneClosed(tracked, () => {sawClosed = true;});
    for (const entry of tracked) {applyGainVolume(entry.gain, volume);}
    mediaVolume.setVolume(volume);
  }

  function getVolume(): number {
    return volume;
  }

  function read(): RuntimeAudioDiagnosticsSnapshotV1 {
    if (disposed || !observable) {return {...unavailableAudioDiagnosticsSnapshot};}
    pruneClosed(tracked, () => {sawClosed = true;});
    return buildSnapshot(tracked, sawClosed);
  }

  function startSession(): RuntimeAudioDiagnosticsV1 {
    let active = !disposed;
    return {
      read: () => (active && !disposed ? read() : {...unavailableAudioDiagnosticsSnapshot}),
      stop: () => {active = false;},
    };
  }

  function attachMediaStreamTap(onTrack?: (track: MediaStreamTrack) => void): RuntimeAudioStreamTap {
    if (disposed) {return {tracks: [], stop: () => undefined};}
    const tracks: MediaStreamTrack[] = [];
    const cleanups: Array<() => void> = [];
    const attached = new WeakSet<AudioContext>();
    let stopped = false;

    const attachEntry = (entry: TrackedContext) => {
      if (stopped || disposed || attached.has(entry.context) || !entry.analyser) {return;}
      if (typeof entry.context.createMediaStreamDestination !== "function") {return;}
      attached.add(entry.context);
      try {
        const destination = entry.context.createMediaStreamDestination();
        if (entry.nativeConnect) {Reflect.apply(entry.nativeConnect, entry.analyser, [destination]);}
        else {entry.analyser.connect(destination);}
        const entryTracks = destination.stream.getAudioTracks();
        for (const track of entryTracks) {
          tracks.push(track);
          if (onTrack) {safeCall(() => onTrack(track));}
        }
        cleanups.push(() => {
          safeCall(() => entry.analyser?.disconnect(destination));
          for (const track of entryTracks) {safeCall(() => track.stop());}
        });
      } catch { /* Stream capture must never disrupt audio playback. */ }
    };

    pruneClosed(tracked, () => {sawClosed = true;});
    for (const entry of tracked) {attachEntry(entry);}
    activeStreamTaps.add(attachEntry);

    const stop = () => {
      if (stopped) {return;}
      stopped = true;
      activeStreamTaps.delete(attachEntry);
      for (const release of cleanups.splice(0).reverse()) {safeCall(release);}
    };
    windowCleanups.push(stop);
    return {tracks, stop};
  }

  function dispose() {
    if (disposed) {return;}
    disposed = true;
    activeStreamTaps.clear();
    for (const cleanup of windowCleanups.splice(0).reverse()) {safeCall(cleanup);}
    mediaVolume.dispose();
    tracked.length = 0;
  }

  return {observeWindow, read, startSession, setVolume, getVolume, attachMediaStreamTap, dispose};
}

function attachWindowAudioHooks(
  win: AudioWindow,
  destinationTaps: WeakMap<AudioNode, AudioNode>,
  onConstruct: (context: AudioContext, nativeConnect: AudioNode["connect"] | null) => void,
): Array<() => void> | null {
  const primary = typeof win.AudioContext === "function" ? win.AudioContext : null;
  const legacy = typeof win.webkitAudioContext === "function" ? win.webkitAudioContext : null;
  if (!primary && !legacy) {return null;}

  const cleanups: Array<() => void> = [];
  const nodePatch = patchAudioNodePrototype(win, destinationTaps);
  if (nodePatch.cleanup) {cleanups.push(nodePatch.cleanup);}

  const register = (context: AudioContext) => onConstruct(context, nodePatch.nativeConnect);
  const wrappedPrimary = primary ? wrapAudioContext(primary, register) : null;
  const wrappedLegacy = !legacy ? null
    : legacy === primary && wrappedPrimary ? wrappedPrimary
    : wrapAudioContext(legacy, register);

  const primaryRestore = wrappedPrimary ? installProperty(win, "AudioContext", wrappedPrimary) : null;
  const legacyRestore = wrappedLegacy ? installProperty(win, "webkitAudioContext", wrappedLegacy) : null;
  if (primaryRestore) {cleanups.push(primaryRestore);}
  if (legacyRestore) {cleanups.push(legacyRestore);}
  if (!primaryRestore && !legacyRestore) {
    for (const cleanup of cleanups.reverse()) {safeCall(cleanup);}
    return null;
  }
  return cleanups;
}

function wrapAudioContext(
  Original: typeof AudioContext,
  onConstruct: (context: AudioContext) => void,
): typeof AudioContext {
  const Wrapped = new Proxy(Original, {
    construct(target, args, newTarget) {
      const context = Reflect.construct(target, args, newTarget === Wrapped ? target : newTarget) as AudioContext;
      try {onConstruct(context);} catch { /* Observation must never disrupt audio playback. */ }
      return context;
    },
  });
  return Wrapped;
}

function createContextTap(
  context: AudioContext,
  nativeConnect: AudioNode["connect"] | null,
  initialVolume: number,
): TrackedContext {
  const gain = createMasterGain(context, initialVolume, nativeConnect);
  const downstream = gain ?? context.destination;
  let analyser: AnalyserNode | null = null;
  let buffer: Float32Array<ArrayBuffer> | null = null;
  if (typeof context.createAnalyser === "function" && downstream) {
    try {
      const node = context.createAnalyser();
      node.fftSize = ANALYSER_FFT_SIZE;
      node.smoothingTimeConstant = 0;
      if (nativeConnect) {Reflect.apply(nativeConnect, node, [downstream]);}
      else {node.connect(downstream);}
      analyser = node;
      buffer = new Float32Array(new ArrayBuffer(node.fftSize * Float32Array.BYTES_PER_ELEMENT));
    } catch {
      analyser = null;
      buffer = null;
    }
  }
  return {context, analyser, gain, buffer, nativeConnect};
}

function patchAudioNodePrototype(
  win: AudioWindow,
  destinationTaps: WeakMap<AudioNode, AudioNode>,
): {nativeConnect: AudioNode["connect"] | null; cleanup: (() => void) | null} {
  const proto = win.AudioNode?.prototype;
  if (!proto || typeof proto.connect !== "function") {return {nativeConnect: null, cleanup: null};}
  const nativeConnect = proto.connect;
  const nativeDisconnect = typeof proto.disconnect === "function" ? proto.disconnect : null;

  const patchedConnect = function (this: AudioNode, ...args: unknown[]) {
    const destination = args[0];
    const tap = isAudioNodeTarget(destination) ? destinationTaps.get(destination) : undefined;
    if (tap && this !== tap) {
      Reflect.apply(nativeConnect, this, [tap, ...args.slice(1)]);
      return destination;
    }
    return Reflect.apply(nativeConnect, this, args);
  };

  const connectRestore = installProperty(proto, "connect", patchedConnect);
  if (!connectRestore) {return {nativeConnect, cleanup: null};}

  let disconnectRestore: (() => void) | null = null;
  if (nativeDisconnect) {
    const patchedDisconnect = function (this: AudioNode, ...args: unknown[]) {
      const destination = args[0];
      const tap = isAudioNodeTarget(destination) ? destinationTaps.get(destination) : undefined;
      if (tap && this !== tap) {
        try {return Reflect.apply(nativeDisconnect, this, [tap, ...args.slice(1)]);}
        catch { /* Fall back if the node was never routed via the tap. */ }
      }
      return Reflect.apply(nativeDisconnect, this, args);
    };
    disconnectRestore = installProperty(proto, "disconnect", patchedDisconnect);
  }

  return {
    nativeConnect,
    cleanup: () => {
      if (disconnectRestore) {safeCall(disconnectRestore);}
      safeCall(connectRestore);
    },
  };
}

function installProperty(target: object, key: string, replacement: unknown): (() => void) | null {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (descriptor && !descriptor.configurable) {return null;}
  try {
    Object.defineProperty(target, key, {
      configurable: true,
      enumerable: descriptor?.enumerable ?? false,
      writable: true,
      value: replacement,
    });
  } catch {
    return null;
  }
  return () => {
    const current = Object.getOwnPropertyDescriptor(target, key);
    if (current?.value !== replacement) {return;}
    if (descriptor) {Object.defineProperty(target, key, descriptor);}
    else {Reflect.deleteProperty(target, key);}
  };
}

function pruneClosed(tracked: TrackedContext[], onClosed: () => void) {
  for (let index = tracked.length - 1; index >= 0; index -= 1) {
    if (readContextState(tracked[index].context) === "closed") {
      tracked.splice(index, 1);
      onClosed();
    }
  }
}

function buildSnapshot(tracked: readonly TrackedContext[], sawClosed: boolean): RuntimeAudioDiagnosticsSnapshotV1 {
  if (tracked.length === 0) {
    return {
      observable: true,
      state: sawClosed ? "closed" : "UNINITIALIZED",
      sampleRate: null,
      channelCount: null,
      activeContexts: 0,
      rms: null,
      peak: null,
      db: null,
      clipping: false,
      latencyMs: null,
    };
  }

  const running = tracked.filter(entry => readContextState(entry.context) === "running");
  const primary = pickPrimaryContext(tracked, running);
  const state = readContextState(primary.context);
  const levels = running.length > 0 ? sampleRunningLevels(running) : null;

  return {
    observable: true,
    state,
    sampleRate: positiveInteger(primary.context.sampleRate),
    channelCount: positiveInteger(primary.context.destination?.channelCount),
    activeContexts: tracked.length,
    rms: levels ? levels.rms : null,
    peak: levels ? levels.peak : null,
    db: levels ? levels.db : null,
    clipping: levels ? levels.clipping : false,
    latencyMs: readLatencyMs(primary.context),
  };
}

function pickPrimaryContext(tracked: readonly TrackedContext[], running: readonly TrackedContext[]): TrackedContext {
  if (running.length > 0) {return running[running.length - 1];}
  const interrupted = tracked.find(entry => readContextState(entry.context) === "interrupted");
  return interrupted ?? tracked[tracked.length - 1];
}

function sampleRunningLevels(running: readonly TrackedContext[]) {
  let measured = false;
  let sumRmsSq = 0;
  let maxPeak = 0;
  for (const entry of running) {
    const level = readEntryLevel(entry);
    if (!level) {continue;}
    measured = true;
    sumRmsSq += level.rms * level.rms;
    if (level.peak > maxPeak) {maxPeak = level.peak;}
  }
  if (!measured) {return null;}
  const rms = Math.min(1, Math.sqrt(sumRmsSq));
  const peak = Math.min(1, maxPeak);
  const db = rms > SILENCE_RMS_THRESHOLD
    ? Math.max(SILENCE_DB, Math.min(0, Math.round(20 * Math.log10(rms) * 10) / 10))
    : SILENCE_DB;
  return {
    rms: Math.round(rms * 10_000) / 10_000,
    peak: Math.round(peak * 10_000) / 10_000,
    db,
    clipping: peak >= CLIPPING_THRESHOLD,
  };
}

function readEntryLevel(entry: TrackedContext): {rms: number; peak: number} | null {
  if (!entry.analyser || !entry.buffer || typeof entry.analyser.getFloatTimeDomainData !== "function") {
    return null;
  }
  try {
    entry.analyser.getFloatTimeDomainData(entry.buffer);
  } catch {
    return null;
  }
  let sumSq = 0;
  let peak = 0;
  for (let index = 0; index < entry.buffer.length; index += 1) {
    const sample = Math.abs(entry.buffer[index]);
    if (!Number.isFinite(sample)) {continue;}
    sumSq += sample * sample;
    if (sample > peak) {peak = sample;}
  }
  return {rms: Math.sqrt(sumSq / entry.buffer.length), peak};
}

function readContextState(context: AudioContext): RuntimeAudioContextStateV1 {
  const raw = String((context as {state?: unknown}).state ?? "suspended");
  return VALID_STATES.has(raw) ? raw as RuntimeAudioContextStateV1 : "suspended";
}

function readLatencyMs(context: AudioContext): number | null {
  const extended = context as AudioContext & {baseLatency?: unknown; outputLatency?: unknown};
  const base = nonNegativeFinite(extended.baseLatency);
  const output = nonNegativeFinite(extended.outputLatency);
  if (base === null && output === null) {return null;}
  const totalSeconds = (base ?? 0) + (output ?? 0);
  if (totalSeconds <= 0) {return null;}
  return Math.round(totalSeconds * 1000 * 10) / 10;
}

export function validAudioDiagnosticsSnapshot(value: unknown): value is RuntimeAudioDiagnosticsSnapshotV1 {
  if (!value || typeof value !== "object" || Array.isArray(value)) {return false;}
  const record = value as Record<string, unknown>;
  const validState = record.state === "UNINITIALIZED" || VALID_STATES.has(String(record.state));
  return typeof record.observable === "boolean" &&
    validState &&
    nullableNonNegative(record.sampleRate) &&
    nullableNonNegative(record.channelCount) &&
    typeof record.activeContexts === "number" && Number.isSafeInteger(record.activeContexts) && record.activeContexts >= 0 &&
    nullableUnit(record.rms) &&
    nullableUnit(record.peak) &&
    nullableDb(record.db) &&
    typeof record.clipping === "boolean" &&
    nullableNonNegative(record.latencyMs);
}

function isAudioNodeTarget(value: unknown): value is AudioNode {
  return Boolean(value) && typeof value === "object";
}

function positiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

function nonNegativeFinite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function nullableNonNegative(value: unknown): boolean {
  return value === null || nonNegativeFinite(value) !== null;
}

function nullableUnit(value: unknown): boolean {
  return value === null || (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1);
}

function nullableDb(value: unknown): boolean {
  return value === null || (typeof value === "number" && Number.isFinite(value) && value >= SILENCE_DB && value <= 0);
}

function safeCall(fn: () => void) {
  try {fn();} catch { /* Cleanup never fails runtime exit. */ }
}
