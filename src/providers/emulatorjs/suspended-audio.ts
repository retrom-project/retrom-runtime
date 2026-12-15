const AL_SOURCE_STATE = 4112;
const AL_PLAYING = 4114;
const AL_STOPPED = 4116;
const AL_BUFFERS_PROCESSED = 4118;
const AL_STATIC = 4136;

const GESTURE_EVENTS = ["pointerdown", "mousedown", "keydown", "touchstart"] as const;

type OpenALBuffer = {
  id: number;
  length: number;
  audioBuf: {duration: number; _loopStart?: number; _loopEnd?: number} | null;
};

type OpenALAudioNode = {
  stop?: () => void;
};

type OpenALContext = {
  audioCtx?: {
    state?: string;
    currentTime?: number;
    resume?: () => Promise<void> | void;
  } | null;
  sources?: Record<number, OpenALSource | undefined> | Array<OpenALSource | undefined>;
};

type OpenALSource = {
  type?: number;
  state: number;
  looping?: boolean;
  playbackRate?: number;
  bufStartTime: number;
  bufOffset: number;
  bufsProcessed: number;
  bufQueue: OpenALBuffer[];
  audioQueue?: OpenALAudioNode[];
  context?: OpenALContext | null;
};

export type EmulatorJsOpenAL = {
  currentCtx?: OpenALContext | null;
  contexts?: Record<number, OpenALContext | undefined> | Array<OpenALContext | undefined>;
  scheduleContextAudio?: (ctx: unknown) => void;
  scheduleSourceAudio: (src: unknown, lookahead?: number) => void;
  updateSourceTime: (src: unknown) => number;
  getSourceParam: (funcname: string, sourceId: number, param: number) => unknown;
  setSourceState: (src: unknown, state: number) => void;
};

export type SuspendedAudioGuardOptions = {
  hostWindow?: Window | null;
  now?: () => number;
};

function isContextRunning(src: OpenALSource | null | undefined): boolean {
  const state = src?.context?.audioCtx?.state;
  return state === undefined || state === "running";
}

function stopQueuedAudio(src: OpenALSource) {
  const queue = src.audioQueue;
  if (!queue || queue.length === 0) {return;}
  for (const node of queue) {
    try {node?.stop?.();} catch { /* Already stopped. */ }
  }
  queue.length = 0;
}

function lookupSource(ctx: OpenALContext | null | undefined, sourceId: number): OpenALSource | null {
  const sources = ctx?.sources;
  if (!sources) {return null;}
  const source = Array.isArray(sources) ? sources[sourceId] : sources[sourceId];
  return source ?? null;
}

function listContexts(al: EmulatorJsOpenAL): OpenALContext[] {
  const out = new Set<OpenALContext>();
  if (al.currentCtx) {out.add(al.currentCtx);}
  if (al.contexts) {
    for (const ctx of Object.values(al.contexts)) {
      if (ctx) {out.add(ctx);}
    }
  }
  return [...out];
}

function resolveGestureTargets(runtimeWindow: Window, hostWindow?: Window | null): EventTarget[] {
  const targets = new Set<EventTarget>([runtimeWindow]);
  if (hostWindow !== undefined) {
    if (hostWindow) {targets.add(hostWindow);}
    return [...targets];
  }
  try {
    if (runtimeWindow.parent && runtimeWindow.parent !== runtimeWindow) {
      // Accessing addEventListener verifies same-origin accessibility before attaching.
      if (typeof runtimeWindow.parent.addEventListener === "function") {
        targets.add(runtimeWindow.parent);
      }
    }
  } catch { /* Cross-origin parent cannot receive direct listeners. */ }
  if (typeof window !== "undefined" && window !== runtimeWindow) {
    targets.add(window);
  }
  return [...targets];
}

function advanceStaticLoopingOffset(src: OpenALSource, nowSec: number, rate: number) {
  const buf = src.bufQueue[0];
  if (!buf || buf.length === 0 || !buf.audioBuf) {src.bufOffset = 0; return;}
  const delta = Math.max(0, (nowSec - src.bufStartTime) * rate);
  const loopStart = buf.audioBuf._loopStart || 0;
  let loopEnd = buf.audioBuf._loopEnd || buf.audioBuf.duration;
  if (loopEnd <= loopStart) {loopEnd = buf.audioBuf.duration;}
  src.bufOffset = delta < loopEnd ? delta : loopStart + ((delta - loopStart) % (loopEnd - loopStart));
}

function wrapLoopingStartTime(src: OpenALSource, nowSec: number, rate: number) {
  if (!src.looping || src.bufQueue.length === 0) {return;}
  let totalDuration = 0;
  for (const buf of src.bufQueue) {
    if (buf.length > 0 && buf.audioBuf) {totalDuration += buf.audioBuf.duration / rate;}
  }
  if (totalDuration > 0 && nowSec - src.bufStartTime >= totalDuration) {
    src.bufStartTime += Math.floor((nowSec - src.bufStartTime) / totalDuration) * totalDuration;
  }
}

function advanceQueuedBuffers(al: EmulatorJsOpenAL, src: OpenALSource, nowSec: number, rate: number) {
  const queue = src.bufQueue;
  wrapLoopingStartTime(src, nowSec, rate);
  for (let steps = 0; steps < queue.length; steps++) {
    if (src.bufsProcessed >= queue.length) {
      if (src.looping) {src.bufsProcessed %= queue.length;}
      else {al.setSourceState(src, AL_STOPPED); return;}
    }
    const buf = queue[src.bufsProcessed];
    if (buf && buf.length > 0 && buf.audioBuf) {
      const nextStartTime = src.bufStartTime + buf.audioBuf.duration / rate;
      if (nowSec < nextStartTime) {
        src.bufOffset = Math.max(0, (nowSec - src.bufStartTime) * rate);
        return;
      }
      src.bufStartTime = nextStartTime;
    }
    src.bufOffset = 0;
    src.bufsProcessed++;
  }
  if (src.bufsProcessed >= queue.length && !src.looping) {al.setSourceState(src, AL_STOPPED);}
}

function advanceSilentSource(
  al: EmulatorJsOpenAL,
  src: OpenALSource,
  silentSources: WeakSet<OpenALSource>,
  nowSec: number,
): number {
  if (src.state !== AL_PLAYING) {return nowSec;}
  stopQueuedAudio(src);
  const rate = src.playbackRate && src.playbackRate > 0 ? src.playbackRate : 1;
  if (!silentSources.has(src) || !Number.isFinite(src.bufStartTime)) {
    silentSources.add(src);
    src.bufStartTime = nowSec - (src.bufOffset || 0) / rate;
    src.bufOffset = 0;
  }
  if (src.type === AL_STATIC && src.looping) {advanceStaticLoopingOffset(src, nowSec, rate);}
  else {advanceQueuedBuffers(al, src, nowSec, rate);}
  return nowSec;
}

/**
 * Prevents synchronous OpenAL (openal.c al_get_buffer -> retro_sleep) from deadlocking
 * when browser autoplay policy suspends WebAudio, and persistently unlocks suspended
 * contexts on trusted user gestures from either the host page or the emulator iframe.
 */
export function installEmulatorJsSuspendedAudioGuard(
  al: EmulatorJsOpenAL,
  runtimeWindow: Window,
  options: SuspendedAudioGuardOptions = {},
): () => void {
  if (
    typeof al.scheduleSourceAudio !== "function" ||
    typeof al.updateSourceTime !== "function" ||
    typeof al.getSourceParam !== "function" ||
    typeof al.setSourceState !== "function"
  ) {
    return () => undefined;
  }

  const now = options.now ?? (() => (runtimeWindow.performance ?? performance).now());
  const silentSources = new WeakSet<OpenALSource>();

  const origScheduleSourceAudio = al.scheduleSourceAudio;
  const origUpdateSourceTime = al.updateSourceTime;
  const origGetSourceParam = al.getSourceParam;
  const origSetSourceState = al.setSourceState;

  const resetSilentTransition = (src: OpenALSource) => {
    if (!silentSources.has(src)) {return;}
    silentSources.delete(src);
    stopQueuedAudio(src);
    src.bufStartTime = Number.NEGATIVE_INFINITY;
    src.bufOffset = 0;
  };

  al.updateSourceTime = function (rawSrc: unknown): number {
    const src = rawSrc as OpenALSource | null | undefined;
    if (src && !isContextRunning(src)) {
      return advanceSilentSource(al, src, silentSources, now() / 1000);
    }
    if (src) {resetSilentTransition(src);}
    return origUpdateSourceTime.call(this, rawSrc);
  };

  al.scheduleSourceAudio = function (rawSrc: unknown, lookahead?: number): void {
    const src = rawSrc as OpenALSource | null | undefined;
    if (src && !isContextRunning(src)) {
      stopQueuedAudio(src);
      al.updateSourceTime(src);
      return;
    }
    if (src) {resetSilentTransition(src);}
    origScheduleSourceAudio.call(this, rawSrc, lookahead);
  };

  al.getSourceParam = function (funcname: string, sourceId: number, param: number): unknown {
    if (param === AL_BUFFERS_PROCESSED || param === AL_SOURCE_STATE) {
      const src = lookupSource(al.currentCtx, sourceId);
      if (src && src.state === AL_PLAYING && (!isContextRunning(src) || silentSources.has(src))) {
        al.updateSourceTime(src);
      }
    }
    return origGetSourceParam.call(this, funcname, sourceId, param);
  };

  al.setSourceState = function (rawSrc: unknown, state: number): void {
    const src = rawSrc as OpenALSource | null | undefined;
    origSetSourceState.call(this, rawSrc, state);
    if (src && state !== AL_PLAYING) {silentSources.delete(src);}
  };

  let disposed = false;
  const resumeOnTrustedGesture: EventListener = (event) => {
    if (disposed || !event.isTrusted) {return;}
    for (const ctx of listContexts(al)) {
      const audioCtx = ctx.audioCtx;
      if (!audioCtx || (audioCtx.state !== "suspended" && audioCtx.state !== "interrupted")) {
        continue;
      }
      if (typeof audioCtx.resume !== "function") {continue;}
      try {
        void Promise.resolve(audioCtx.resume()).then(() => {
          if (disposed || audioCtx.state !== "running") {return;}
          if (typeof al.scheduleContextAudio === "function") {
            al.scheduleContextAudio(ctx);
          } else if (ctx.sources) {
            for (const src of Object.values(ctx.sources)) {
              if (src) {al.scheduleSourceAudio(src);}
            }
          }
        }).catch(() => undefined);
      } catch { /* Gesture was rejected; persistent listener will retry on next gesture. */ }
    }
  };

  const gestureTargets = resolveGestureTargets(runtimeWindow, options.hostWindow);
  for (const target of gestureTargets) {
    for (const eventName of GESTURE_EVENTS) {
      target.addEventListener(eventName, resumeOnTrustedGesture, true);
    }
  }

  return () => {
    if (disposed) {return;}
    disposed = true;
    for (const target of gestureTargets) {
      for (const eventName of GESTURE_EVENTS) {
        target.removeEventListener(eventName, resumeOnTrustedGesture, true);
      }
    }
    al.scheduleSourceAudio = origScheduleSourceAudio;
    al.updateSourceTime = origUpdateSourceTime;
    al.getSourceParam = origGetSourceParam;
    al.setSourceState = origSetSourceState;
  };
}
