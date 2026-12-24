import {describe, expect, it, vi} from "vitest";
import {RuntimeAudioDiagnosticsController} from "./audio-diagnostics.js";
import {captureRuntimeMediaStream} from "./media-stream-capture.js";

function createFakeAudioWindow() {
  const createdDestinations: Array<{stream: MediaStream; stop: ReturnType<typeof vi.fn>}> = [];
  class FakeAudioNode {
    connected: unknown[] = [];
    connect(target: unknown) {
      this.connected.push(target);
      return target;
    }
    disconnect(target?: unknown) {
      this.connected = target ? this.connected.filter(item => item !== target) : [];
    }
  }
  class FakeAnalyser extends FakeAudioNode {
    fftSize = 1024;
    smoothingTimeConstant = 0;
    getFloatTimeDomainData(buffer: Float32Array) {buffer.fill(0);}
  }
  class FakeAudioContext {
    state = "running";
    sampleRate = 48000;
    destination = Object.assign(new FakeAudioNode(), {channelCount: 2});
    createAnalyser() {return new FakeAnalyser();}
    createMediaStreamDestination() {
      const stop = vi.fn();
      const track = {kind: "audio", stop} as unknown as MediaStreamTrack;
      const stream = {getAudioTracks: () => [track], getTracks: () => [track]} as unknown as MediaStream;
      const entry = {stream, stop};
      createdDestinations.push(entry);
      return {stream};
    }
  }
  const win = {AudioNode: FakeAudioNode, AudioContext: FakeAudioContext} as unknown as Window & {
    AudioContext: typeof FakeAudioContext;
    AudioNode: typeof FakeAudioNode;
  };
  return {win, createdDestinations};
}

describe("captureRuntimeMediaStream", () => {
  it("captures canvas video and passively tapped Web Audio without disrupting diagnostics", () => {
    const {win, createdDestinations} = createFakeAudioWindow();
    const audio = new RuntimeAudioDiagnosticsController();
    audio.observe(win);

    // Construct an AudioContext before capture starts and connect a source to destination.
    const ctx = new win.AudioContext();
    const source = new win.AudioNode();
    source.connect(ctx.destination);

    const videoStop = vi.fn();
    const videoTrack = {kind: "video", stop: videoStop, contentHint: ""} as unknown as MediaStreamTrack;
    const addedTracks: MediaStreamTrack[] = [videoTrack];
    const fakeStream = {
      getVideoTracks: () => [videoTrack],
      getTracks: () => addedTracks,
      addTrack: (track: MediaStreamTrack) => {addedTracks.push(track);},
    } as unknown as MediaStream;
    const canvas = {captureStream: vi.fn(() => fakeStream)} as unknown as HTMLCanvasElement;

    const originalMediaStream = globalThis.MediaStream;
    Reflect.deleteProperty(globalThis, "MediaStream");
    try {
      const diag = audio.start();
      expect(diag.read().activeContexts).toBe(1);

      const handle = captureRuntimeMediaStream(() => canvas, audio);
      expect(handle).not.toBeNull();
      expect(canvas.captureStream).toHaveBeenCalledWith();
      expect(createdDestinations).toHaveLength(1);
      expect(addedTracks).toHaveLength(2);

      // Late AudioContext created while capture is active also attaches cleanly.
      new win.AudioContext();
      expect(createdDestinations).toHaveLength(2);
      expect(addedTracks).toHaveLength(3);

      // Stopping capture releases video + audio tap tracks without breaking diagnostics.
      handle!.stop();
      expect(videoStop).toHaveBeenCalledOnce();
      expect(createdDestinations[0].stop).toHaveBeenCalledOnce();
      expect(createdDestinations[1].stop).toHaveBeenCalledOnce();
      expect(diag.read().activeContexts).toBe(2);

      // Explicit fps overrides are supported up to 120 fps.
      const capped = captureRuntimeMediaStream(() => canvas, audio, {fps: 120});
      expect(capped).not.toBeNull();
      expect(canvas.captureStream).toHaveBeenLastCalledWith(120);
      capped!.stop();

      diag.stop();
      audio.dispose();
    } finally {
      if (originalMediaStream) {globalThis.MediaStream = originalMediaStream;}
    }
  });

  it("aligns odd-sized source canvases via an even-dimension proxy canvas for hardware NV12 encoders", () => {
    const {win} = createFakeAudioWindow();
    const audio = new RuntimeAudioDiagnosticsController();
    audio.observe(win);

    const drawImage = vi.fn();
    const videoStop = vi.fn();
    const proxyTrack = {kind: "video", stop: videoStop} as unknown as MediaStreamTrack;
    const proxyStream = {
      getVideoTracks: () => [proxyTrack],
      getTracks: () => [proxyTrack],
      addTrack: vi.fn(),
    } as unknown as MediaStream;
    const proxyCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({drawImage})),
      captureStream: vi.fn(() => proxyStream),
    };
    const cancelAnimationFrame = vi.fn();
    const requestAnimationFrame = vi.fn(() => 42);
    const sourceCanvas = {
      width: 759,
      height: 720,
      captureStream: vi.fn(),
      ownerDocument: {
        createElement: vi.fn(() => proxyCanvas),
        defaultView: {requestAnimationFrame, cancelAnimationFrame},
      },
    } as unknown as HTMLCanvasElement;

    const originalMediaStream = globalThis.MediaStream;
    Reflect.deleteProperty(globalThis, "MediaStream");
    try {
      const handle = captureRuntimeMediaStream(() => sourceCanvas, audio);
      expect(handle).not.toBeNull();
      expect(sourceCanvas.captureStream).not.toHaveBeenCalled();
      expect(proxyCanvas.width).toBe(758);
      expect(proxyCanvas.height).toBe(720);
      expect(proxyCanvas.captureStream).toHaveBeenCalledWith();
      expect(drawImage).toHaveBeenCalledWith(sourceCanvas, 0, 0, 758, 720, 0, 0, 758, 720);

      handle!.stop();
      expect(cancelAnimationFrame).toHaveBeenCalledWith(42);
      expect(videoStop).toHaveBeenCalledOnce();
      audio.dispose();
    } finally {
      if (originalMediaStream) {globalThis.MediaStream = originalMediaStream;}
    }
  });

  it("upscales low-resolution pixel canvases by an even integer factor with nearest-neighbor sampling", () => {
    const {win} = createFakeAudioWindow();
    const audio = new RuntimeAudioDiagnosticsController();
    audio.observe(win);

    const drawImage = vi.fn();
    const proxyCtx = {imageSmoothingEnabled: true, drawImage};
    const videoStop = vi.fn();
    const proxyTrack = {kind: "video", stop: videoStop} as unknown as MediaStreamTrack;
    const proxyStream = {
      getVideoTracks: () => [proxyTrack],
      getTracks: () => [proxyTrack],
      addTrack: vi.fn(),
    } as unknown as MediaStream;
    const proxyCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => proxyCtx),
      captureStream: vi.fn(() => proxyStream),
    };
    const cancelAnimationFrame = vi.fn();
    const requestAnimationFrame = vi.fn(() => 77);
    const sourceCanvas = {
      width: 320,
      height: 240,
      captureStream: vi.fn(),
      ownerDocument: {
        createElement: vi.fn(() => proxyCanvas),
        defaultView: {requestAnimationFrame, cancelAnimationFrame},
      },
    } as unknown as HTMLCanvasElement;

    const originalMediaStream = globalThis.MediaStream;
    Reflect.deleteProperty(globalThis, "MediaStream");
    try {
      // 320x240 -> 2x even integer upscale to 640x480 (1:1 native YUV 4:2:0 chroma).
      const handle = captureRuntimeMediaStream(() => sourceCanvas, audio);
      expect(handle).not.toBeNull();
      expect(sourceCanvas.captureStream).not.toHaveBeenCalled();
      expect(proxyCanvas.width).toBe(640);
      expect(proxyCanvas.height).toBe(480);
      expect(proxyCtx.imageSmoothingEnabled).toBe(false);
      expect(drawImage).toHaveBeenCalledWith(sourceCanvas, 0, 0, 320, 240, 0, 0, 640, 480);
      handle!.stop();

      // Tiny 128x128 canvas -> 4x even integer upscale to 512x512.
      (sourceCanvas as {width: number; height: number}).width = 128;
      (sourceCanvas as {width: number; height: number}).height = 128;
      drawImage.mockClear();
      const tiny = captureRuntimeMediaStream(() => sourceCanvas, audio);
      expect(proxyCanvas.width).toBe(512);
      expect(proxyCanvas.height).toBe(512);
      expect(drawImage).toHaveBeenCalledWith(sourceCanvas, 0, 0, 128, 128, 0, 0, 512, 512);
      tiny!.stop();

      // Already >= 640x480 even canvas stays zero-copy direct capture.
      const hdCanvas = {
        width: 640,
        height: 480,
        captureStream: vi.fn(() => proxyStream),
        ownerDocument: sourceCanvas.ownerDocument,
      } as unknown as HTMLCanvasElement;
      const hd = captureRuntimeMediaStream(() => hdCanvas, audio);
      expect(hd).not.toBeNull();
      expect(hdCanvas.captureStream).toHaveBeenCalledWith();
      hd!.stop();

      audio.dispose();
    } finally {
      if (originalMediaStream) {globalThis.MediaStream = originalMediaStream;}
    }
  });

  it("passes through <= 75Hz displays without dropping jittered 60fps frames and gates >= 90Hz displays to ~60fps", () => {
    const {win} = createFakeAudioWindow();
    const audio = new RuntimeAudioDiagnosticsController();
    audio.observe(win);

    const runProxyTicks = (deltasMs: number[], options?: {fps?: number}) => {
      const drawImage = vi.fn();
      const proxyCtx = {imageSmoothingEnabled: true, drawImage};
      const proxyTrack = {kind: "video", stop: vi.fn()} as unknown as MediaStreamTrack;
      const proxyStream = {
        getVideoTracks: () => [proxyTrack],
        getTracks: () => [proxyTrack],
        addTrack: vi.fn(),
      } as unknown as MediaStream;
      const proxyCanvas = {
        width: 0,
        height: 0,
        getContext: vi.fn(() => proxyCtx),
        captureStream: vi.fn(() => proxyStream),
      };
      const scheduledQueue: FrameRequestCallback[] = [];
      let nextId = 1;
      const requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
        scheduledQueue.push(cb);
        return nextId++;
      });
      const cancelAnimationFrame = vi.fn();
      const sourceCanvas = {
        width: 320,
        height: 240,
        captureStream: vi.fn(),
        ownerDocument: {
          createElement: vi.fn(() => proxyCanvas),
          defaultView: {requestAnimationFrame, cancelAnimationFrame},
        },
      } as unknown as HTMLCanvasElement;

      const handle = captureRuntimeMediaStream(() => sourceCanvas, audio, options);
      expect(handle).not.toBeNull();
      // Clear the synchronous initial paintFrame() before pumping rAF ticks.
      drawImage.mockClear();

      let now = 1000;
      const paintedAtTick: boolean[] = [];
      for (const dt of deltasMs) {
        now += dt;
        const cb = scheduledQueue.shift();
        const before = drawImage.mock.calls.length;
        cb?.(now);
        paintedAtTick.push(drawImage.mock.calls.length > before);
      }
      handle!.stop();
      return {paintedAtTick, totalPaints: drawImage.mock.calls.length};
    };

    const originalMediaStream = globalThis.MediaStream;
    Reflect.deleteProperty(globalThis, "MediaStream");
    try {
      // Jittered 60Hz (alternating short/long frames averaging ~16.67ms): zero frames dropped.
      const jitter60Pattern = [13.5, 19.8, 14.0, 19.3, 15.2, 18.1];
      const jitter60Deltas = Array.from({length: 120}, (_, i) => jitter60Pattern[i % jitter60Pattern.length]);
      const jitter60 = runProxyTicks(jitter60Deltas);
      expect(jitter60.totalPaints).toBe(120);

      // 75Hz display (13.33ms): passes through 1:1 without gating.
      const hz75 = runProxyTicks(Array.from({length: 75}, () => 1000 / 75));
      expect(hz75.totalPaints).toBe(75);

      // High-refresh displays (>= 90Hz): second 1-second window converges to ~60 paints/sec.
      for (const [hz, deltas] of [
        [90, Array.from({length: 180}, () => 1000 / 90)],
        [120, Array.from({length: 240}, () => 1000 / 120)],
        [120, Array.from({length: 240}, (_, i) => [8.0, 8.6, 8.2, 8.5][i % 4])],
        [144, Array.from({length: 288}, () => 1000 / 144)],
        [240, Array.from({length: 480}, () => 1000 / 240)],
      ] as const) {
        const result = runProxyTicks([...deltas]);
        const steadySecondPaints = result.paintedAtTick.slice(hz).filter(Boolean).length;
        expect(steadySecondPaints, `${hz}Hz steady paints/sec`).toBeGreaterThanOrEqual(59);
        expect(steadySecondPaints, `${hz}Hz steady paints/sec`).toBeLessThanOrEqual(61);
      }

      // Moving from a 120Hz monitor back to a 60Hz monitor resumes 1:1 pass-through.
      const transition = runProxyTicks([
        ...Array.from({length: 60}, () => 1000 / 120),
        ...Array.from({length: 40}, () => 1000 / 60),
      ]);
      const tail60Paints = transition.paintedAtTick.slice(80).filter(Boolean).length;
      expect(tail60Paints).toBe(20);

      // Background tab pause on 120Hz paints immediately on resume without a back-to-back double paint,
      // and stays gated at ~60fps afterward (even when paused right after a skipped odd tick).
      const tabResume = runProxyTicks([
        ...Array.from({length: 31}, () => 1000 / 120),
        5000,
        ...Array.from({length: 120}, () => 1000 / 120),
      ]);
      expect(tabResume.paintedAtTick[31]).toBe(true);
      expect(tabResume.paintedAtTick[32]).toBe(false);
      const afterResumePaints = tabResume.paintedAtTick.slice(32).filter(Boolean).length;
      expect(afterResumePaints).toBeGreaterThanOrEqual(59);
      expect(afterResumePaints).toBeLessThanOrEqual(61);

      // Non-monotonic or duplicate timestamps do not emit duplicate paints or shift lastTs backwards.
      const dupResult = runProxyTicks([16.67, 0, -5, 16.67, 16.67]);
      expect(dupResult.paintedAtTick).toEqual([true, false, false, true, true]);

      // Ultra-high refresh rates (> 480Hz, dt ~1ms) still trigger the 60fps gate instead of bypassing EMA.
      const ultraHz = runProxyTicks(Array.from({length: 2000}, () => 1.0));
      const ultraSecondPaints = ultraHz.paintedAtTick.slice(1000).filter(Boolean).length;
      expect(ultraSecondPaints).toBeGreaterThanOrEqual(59);
      expect(ultraSecondPaints).toBeLessThanOrEqual(61);

      // Explicit fps: 120 override is not throttled to 60fps on a 120Hz display.
      const explicit120 = runProxyTicks(Array.from({length: 120}, () => 1000 / 120), {fps: 120});
      expect(explicit120.totalPaints).toBe(120);

      audio.dispose();
    } finally {
      if (originalMediaStream) {globalThis.MediaStream = originalMediaStream;}
    }
  });

  it("survives transient 0x0 source canvas dimensions without stopping the proxy rAF loop", () => {
    const {win} = createFakeAudioWindow();
    const audio = new RuntimeAudioDiagnosticsController();
    audio.observe(win);

    const drawImage = vi.fn((src: {width: number; height: number}) => {
      if (src.width === 0 || src.height === 0) {
        throw new DOMException("InvalidStateError: 0-sized canvas");
      }
    });
    const proxyCtx = {imageSmoothingEnabled: true, drawImage};
    const proxyTrack = {kind: "video", stop: vi.fn()} as unknown as MediaStreamTrack;
    const proxyStream = {
      getVideoTracks: () => [proxyTrack],
      getTracks: () => [proxyTrack],
      addTrack: vi.fn(),
    } as unknown as MediaStream;
    const proxyCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => proxyCtx),
      captureStream: vi.fn(() => proxyStream),
    };
    const scheduledQueue: FrameRequestCallback[] = [];
    const requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      scheduledQueue.push(cb);
      return scheduledQueue.length;
    });
    const sourceCanvas = {
      width: 320,
      height: 240,
      captureStream: vi.fn(),
      ownerDocument: {
        createElement: vi.fn(() => proxyCanvas),
        defaultView: {requestAnimationFrame, cancelAnimationFrame: vi.fn()},
      },
    } as unknown as HTMLCanvasElement;

    const originalMediaStream = globalThis.MediaStream;
    Reflect.deleteProperty(globalThis, "MediaStream");
    try {
      const handle = captureRuntimeMediaStream(() => sourceCanvas, audio);
      expect(handle).not.toBeNull();
      drawImage.mockClear();

      // Transient 0x0 resize must skip drawing without throwing or stopping rAF scheduling.
      (sourceCanvas as {width: number; height: number}).width = 0;
      (sourceCanvas as {width: number; height: number}).height = 0;
      expect(() => scheduledQueue.shift()?.(1016)).not.toThrow();
      expect(drawImage).not.toHaveBeenCalled();
      expect(scheduledQueue).toHaveLength(1);

      // Once valid dimensions return (e.g. 640x480), the proxy resumes painting seamlessly.
      (sourceCanvas as {width: number; height: number}).width = 640;
      (sourceCanvas as {width: number; height: number}).height = 480;
      scheduledQueue.shift()?.(1033);
      expect(drawImage).toHaveBeenCalledTimes(1);
      expect(proxyCanvas.width).toBe(640);
      expect(proxyCanvas.height).toBe(480);

      handle!.stop();
      audio.dispose();
    } finally {
      if (originalMediaStream) {globalThis.MediaStream = originalMediaStream;}
    }
  });
});
