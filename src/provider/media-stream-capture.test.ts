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
});
