import {describe, expect, it, vi} from "vitest";
import {installEmulatorJsSuspendedAudioGuard, type EmulatorJsOpenAL} from "./suspended-audio.js";

type FakeBuffer = {id: number; length: number; audioBuf: {duration: number} | null};
type FakeAudioNode = {stop: ReturnType<typeof vi.fn<() => void>>; _startTime: number; _duration: number; _skipCount: number};
type FakeSource = {
  type: number;
  state: number;
  looping: boolean;
  playbackRate: number;
  bufStartTime: number;
  bufOffset: number;
  bufsProcessed: number;
  bufQueue: FakeBuffer[];
  audioQueue: FakeAudioNode[];
  context: FakeContext;
};
type FakeContext = {
  audioCtx: {state: AudioContextState; currentTime: number; resume: ReturnType<typeof vi.fn<() => Promise<void>>>};
  sources: Record<number, FakeSource>;
};

function createFakeOpenAL(initialState: AudioContextState = "suspended") {
  const scheduledStarts: Array<{source: FakeSource; startTime: number}> = [];
  const audioCtx = {
    state: initialState,
    currentTime: 0,
    resume: vi.fn<() => Promise<void>>(() => {
      audioCtx.state = "running";
      return Promise.resolve();
    }),
  };
  const ctx: FakeContext = {audioCtx, sources: {}};
  const al: EmulatorJsOpenAL = {
    currentCtx: ctx,
    contexts: {1: ctx},
    scheduleContextAudio(target) {
      const sources = (target as FakeContext).sources;
      for (const id of Object.keys(sources)) {al.scheduleSourceAudio(sources[Number(id)]);}
    },
    scheduleSourceAudio(rawSrc) {
      const src = rawSrc as FakeSource;
      if (src.state !== 4114) {return;}
      const currentTime = al.updateSourceTime(src);
      let startTime = src.bufStartTime;
      for (const node of src.audioQueue) {startTime = node._startTime + node._duration;}
      for (let i = src.bufsProcessed + src.audioQueue.length; i < src.bufQueue.length; i++) {
        const buf = src.bufQueue[i];
        if (!buf?.audioBuf) {continue;}
        const sTime = Math.max(startTime, currentTime);
        const node: FakeAudioNode = {stop: vi.fn<() => void>(), _startTime: sTime, _duration: buf.audioBuf.duration, _skipCount: 0};
        scheduledStarts.push({source: src, startTime: sTime});
        src.audioQueue.push(node);
        startTime = sTime + buf.audioBuf.duration;
      }
    },
    updateSourceTime(rawSrc) {
      const src = rawSrc as FakeSource;
      const currentTime = src.context.audioCtx.currentTime;
      if (src.state !== 4114) {return currentTime;}
      if (!Number.isFinite(src.bufStartTime)) {
        src.bufStartTime = currentTime - src.bufOffset / src.playbackRate;
        src.bufOffset = 0;
      }
      while (src.audioQueue.length > 0) {
        const node = src.audioQueue[0]!;
        const end = node._startTime + node._duration;
        if (currentTime < end) {break;}
        src.audioQueue.shift();
        src.bufStartTime = end;
        src.bufOffset = 0;
        src.bufsProcessed++;
      }
      if (src.bufsProcessed >= src.bufQueue.length && !src.looping) {al.setSourceState(src, 4116);}
      return currentTime;
    },
    getSourceParam(_fn, id, param) {
      const src = ctx.sources[id];
      if (!src) {return null;}
      if (param === 4112) {return src.state;}
      if (param === 4118) {return src.bufsProcessed;}
      return null;
    },
    setSourceState(rawSrc, state) {
      const src = rawSrc as FakeSource;
      if (state === 4114) {
        if (src.state === 4114 || src.state === 4116) {src.bufsProcessed = 0; src.bufOffset = 0;}
        src.audioQueue.forEach(node => node.stop());
        src.audioQueue.length = 0;
        src.state = 4114;
        src.bufStartTime = Number.NEGATIVE_INFINITY;
        al.scheduleSourceAudio(src);
      } else if (state === 4116) {
        src.state = 4116;
        src.bufsProcessed = src.bufQueue.length;
        src.bufStartTime = Number.NEGATIVE_INFINITY;
        src.bufOffset = 0;
        src.audioQueue.forEach(node => node.stop());
        src.audioQueue.length = 0;
      }
    },
  };
  const makeBuffer = (id: number, duration = 0.0058): FakeBuffer => ({id, length: 256, audioBuf: {duration}});
  const src: FakeSource = {
    type: 4137, state: 4114, looping: false, playbackRate: 1,
    bufStartTime: Number.NEGATIVE_INFINITY, bufOffset: 0, bufsProcessed: 0,
    bufQueue: [makeBuffer(1), makeBuffer(2), makeBuffer(3)],
    audioQueue: [],
    context: ctx,
  };
  ctx.sources[1] = src;
  return {al, ctx, audioCtx, src, scheduledStarts, makeBuffer};
}

describe("EmulatorJS OpenAL suspended AudioContext guard", () => {
  it("drains OpenAL buffers on wall clock without scheduling WebAudio nodes while suspended, then transitions cleanly when resumed", () => {
    let wallMs = 1000;
    const {al, audioCtx, src, scheduledStarts, makeBuffer} = createFakeOpenAL("suspended");
    const cleanup = installEmulatorJsSuspendedAudioGuard(al, window, {hostWindow: null, now: () => wallMs});
    try {
      // Queueing / scheduling while suspended must NEVER call audioSrc.start() into a suspended AudioContext.
      al.scheduleSourceAudio(src);
      expect(scheduledStarts).toHaveLength(0);
      expect(al.getSourceParam("alGetSourcei", 1, 4118)).toBe(0);
      expect(al.getSourceParam("alGetSourcei", 1, 4112)).toBe(4114);

      // Advance wall clock by 12 ms (~2 buffers of 5.8 ms): buffers drain in real time so al_get_buffer() never deadlocks.
      wallMs += 12;
      expect(al.getSourceParam("alGetSourcei", 1, 4118)).toBe(2);
      expect(al.getSourceParam("alGetSourcei", 1, 4112)).toBe(4114);
      expect(scheduledStarts).toHaveLength(0);

      // Simulate unqueueing the 2 processed buffers and pushing 2 fresh buffers.
      src.bufQueue.splice(0, 2);
      src.bufsProcessed -= 2;
      src.bufQueue.push(makeBuffer(4), makeBuffer(5));
      al.scheduleSourceAudio(src);
      expect(scheduledStarts).toHaveLength(0);

      // AudioContext unlocks (suspended -> running): silent clock resets and live buffers schedule immediately on audioCtx.currentTime.
      audioCtx.state = "running";
      audioCtx.currentTime = 2.5;
      al.scheduleSourceAudio(src);
      expect(scheduledStarts).toHaveLength(3);
      expect(scheduledStarts[0]?.startTime).toBeCloseTo(2.5, 6);
      expect(src.bufStartTime).toBeCloseTo(2.5, 6);

      // Once running, normal WebAudio currentTime progression advances processed buffers.
      audioCtx.currentTime = 2.5 + 0.006;
      al.updateSourceTime(src);
      expect(src.bufsProcessed).toBe(1);
    } finally {
      cleanup();
    }
  });

  it("stops live queued nodes and falls back to silent pacing if a running AudioContext becomes suspended mid-session", () => {
    let wallMs = 5000;
    const {al, audioCtx, src, scheduledStarts} = createFakeOpenAL("running");
    const cleanup = installEmulatorJsSuspendedAudioGuard(al, window, {hostWindow: null, now: () => wallMs});
    try {
      audioCtx.currentTime = 1.0;
      al.scheduleSourceAudio(src);
      expect(scheduledStarts).toHaveLength(3);
      const liveNodes = [...src.audioQueue];

      // OS/browser interrupts AudioContext mid-session.
      audioCtx.state = "suspended";
      al.scheduleSourceAudio(src);
      for (const node of liveNodes) {expect(node.stop).toHaveBeenCalledTimes(1);}
      expect(src.audioQueue).toHaveLength(0);

      // Continues draining all 3 buffers cleanly to AL_STOPPED instead of deadlocking.
      wallMs += 30;
      expect(al.getSourceParam("alGetSourcei", 1, 4112)).toBe(4116);
      expect(al.getSourceParam("alGetSourcei", 1, 4118)).toBe(3);
    } finally {
      cleanup();
    }
  });

  it("resumes suspended contexts persistently on trusted gestures from either host or iframe window, ignoring synthetic events, and cleans up", async () => {
    const {al, audioCtx, src, scheduledStarts} = createFakeOpenAL("suspended");
    const hostListeners = new Map<string, Set<EventListener>>();
    const frameListeners = new Map<string, Set<EventListener>>();
    const makeWindow = (store: Map<string, Set<EventListener>>) => ({
      addEventListener(type: string, listener: EventListener) {
        let set = store.get(type);
        if (!set) {set = new Set(); store.set(type, set);}
        set.add(listener);
      },
      removeEventListener(type: string, listener: EventListener) {
        store.get(type)?.delete(listener);
      },
    }) as unknown as Window;
    const hostWin = makeWindow(hostListeners);
    const frameWin = makeWindow(frameListeners);

    // First resume attempt rejects once (e.g. non-activating key); listener must stay attached (NOT {once: true}).
    audioCtx.resume
      .mockImplementationOnce(() => Promise.reject(new Error("blocked")))
      .mockImplementation(() => {audioCtx.state = "running"; audioCtx.currentTime = 4.0; return Promise.resolve();});

    const cleanup = installEmulatorJsSuspendedAudioGuard(al, frameWin, {hostWindow: hostWin, now: () => 100});
    const origSchedule = al.scheduleSourceAudio;
    al.scheduleSourceAudio(src);
    expect(scheduledStarts).toHaveLength(0);

    // Untrusted synthetic events must be ignored and must not call resume().
    for (const listener of frameListeners.get("keydown") ?? []) {listener({isTrusted: false} as Event);}
    expect(audioCtx.resume).not.toHaveBeenCalled();

    // First trusted keydown on HOST window attempts resume (and fails once), listener stays attached.
    for (const listener of hostListeners.get("keydown") ?? []) {listener({isTrusted: true} as Event);}
    await Promise.resolve();
    expect(audioCtx.resume).toHaveBeenCalledTimes(1);
    expect(audioCtx.state).toBe("suspended");

    // Second trusted pointerdown on HOST window succeeds and immediately schedules live audio.
    for (const listener of hostListeners.get("pointerdown") ?? []) {listener({isTrusted: true} as Event);}
    await Promise.resolve();
    expect(audioCtx.resume).toHaveBeenCalledTimes(2);
    expect(audioCtx.state).toBe("running");
    expect(scheduledStarts).toHaveLength(3);

    cleanup();
    // All capture listeners removed and original AL methods restored.
    for (const set of hostListeners.values()) {expect(set.size).toBe(0);}
    for (const set of frameListeners.values()) {expect(set.size).toBe(0);}
    expect(al.scheduleSourceAudio).not.toBe(origSchedule);
  });
});
