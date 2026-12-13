import {describe, expect, it, vi} from "vitest";
import {
  createRuntimeAudioObserver,
  unavailableAudioDiagnosticsSnapshot,
  validAudioDiagnosticsSnapshot,
} from "./audio-diagnostics.js";
import {BridgeAudioDiagnostics} from "./bridge-audio-diagnostics.js";

class FakeAudioNode {
  readonly connections: Array<{target: unknown; args: unknown[]}> = [];
  connect(target: unknown, ...rest: unknown[]) {
    this.connections.push({target, args: rest});
    return target;
  }
  disconnect(target?: unknown) {
    if (target === undefined) {
      this.connections.length = 0;
      return;
    }
    const index = this.connections.findIndex(entry => entry.target === target);
    if (index < 0) {throw new Error("NOT_CONNECTED");}
    this.connections.splice(index, 1);
  }
}

class FakeAnalyserNode extends FakeAudioNode {
  fftSize = 2048;
  smoothingTimeConstant = 0.8;
  samples: number[] = [];
  getFloatTimeDomainData(target: Float32Array) {
    target.fill(0);
    for (let index = 0; index < Math.min(target.length, this.samples.length); index += 1) {
      target[index] = this.samples[index];
    }
  }
}

class FakeDestinationNode extends FakeAudioNode {
  channelCount = 2;
}

class FakeAudioContext {
  state: AudioContextState = "suspended";
  sampleRate = 48000;
  baseLatency = 0.00533;
  outputLatency = 0.01;
  readonly destination = new FakeDestinationNode();
  lastAnalyser: FakeAnalyserNode | null = null;

  createAnalyser() {
    this.lastAnalyser = new FakeAnalyserNode();
    return this.lastAnalyser;
  }
}

class FakeOfflineAudioContext extends FakeAudioContext {}

function fakeAudioWindow() {
  const win = {
    AudioContext: FakeAudioContext,
    webkitAudioContext: FakeAudioContext,
    OfflineAudioContext: FakeOfflineAudioContext,
    AudioNode: FakeAudioNode,
  };
  return win as unknown as Window & {
    AudioContext: typeof FakeAudioContext;
    webkitAudioContext: typeof FakeAudioContext;
    OfflineAudioContext: typeof FakeOfflineAudioContext;
    AudioNode: typeof FakeAudioNode;
  };
}

describe("RuntimeAudioObserver", () => {
  it("reports unavailable when a window has no Web Audio constructor", () => {
    const observer = createRuntimeAudioObserver();
    observer.observeWindow({} as Window);
    expect(observer.read()).toEqual(unavailableAudioDiagnosticsSnapshot);
    observer.dispose();
  });

  it("tracks AudioContext lifecycle, routes destination through the tap, and computes RMS/dB/clipping", () => {
    const win = fakeAudioWindow();
    const observer = createRuntimeAudioObserver();
    observer.observeWindow(win);

    expect(observer.read()).toMatchObject({
      observable: true,
      state: "UNINITIALIZED",
      activeContexts: 0,
      rms: null,
      db: null,
    });

    // OfflineAudioContext must not be tracked as live playback.
    new win.OfflineAudioContext();
    expect(observer.read().activeContexts).toBe(0);

    const ctx = new win.AudioContext();
    expect(ctx instanceof win.AudioContext).toBe(true);
    expect(ctx instanceof FakeAudioContext).toBe(true);
    expect(win.AudioContext).toBe(win.webkitAudioContext);
    expect(ctx.lastAnalyser).not.toBeNull();
    expect(ctx.lastAnalyser!.connections[0]?.target).toBe(ctx.destination);

    // Connecting to destination routes through the tap while returning destination.
    const source = new win.AudioNode();
    const returned = source.connect(ctx.destination, 0, 0);
    expect(returned).toBe(ctx.destination);
    expect(source.connections[0]).toEqual({target: ctx.lastAnalyser, args: [0, 0]});

    // Suspended context exposes metadata without active level samples.
    expect(observer.read()).toEqual({
      observable: true,
      state: "suspended",
      sampleRate: 48000,
      channelCount: 2,
      activeContexts: 1,
      rms: null,
      peak: null,
      db: null,
      clipping: false,
      latencyMs: 15.3,
    });

    // Running context measures RMS, peak, dB, and clipping.
    ctx.state = "running";
    ctx.lastAnalyser!.samples = new Array(1024).fill(0.5);
    const active = observer.read();
    expect(active).toMatchObject({
      observable: true,
      state: "running",
      sampleRate: 48000,
      channelCount: 2,
      activeContexts: 1,
      rms: 0.5,
      peak: 0.5,
      db: -6,
      clipping: false,
    });
    expect(validAudioDiagnosticsSnapshot(active)).toBe(true);

    // Clipping triggers at >= 0.995 peak.
    ctx.lastAnalyser!.samples = new Array(1024).fill(0.998);
    expect(observer.read().clipping).toBe(true);

    // Disconnect routes cleanly to the tap.
    source.disconnect(ctx.destination);
    expect(source.connections).toHaveLength(0);

    // Closed context is pruned and state transitions to closed.
    ctx.state = "closed";
    expect(observer.read()).toMatchObject({
      observable: true,
      state: "closed",
      activeContexts: 0,
      rms: null,
      db: null,
    });

    // Session stop ends observation idempotently.
    const session = observer.startSession();
    expect(session.read().observable).toBe(true);
    session.stop();
    session.stop();
    expect(session.read().observable).toBe(false);

    // Dispose restores native globals and prototype methods.
    observer.dispose();
    expect(win.AudioContext).toBe(FakeAudioContext);
    expect(win.webkitAudioContext).toBe(FakeAudioContext);
    expect(win.AudioNode.prototype.connect).toBe(FakeAudioNode.prototype.connect);
    expect(win.AudioNode.prototype.disconnect).toBe(FakeAudioNode.prototype.disconnect);
  });

  it("handles minimal AudioContext mocks without createAnalyser gracefully", () => {
    class MinimalAudioContext {
      state = "running";
      sampleRate = 44100;
      destination = {channelCount: 1};
    }
    const win = {AudioContext: MinimalAudioContext} as unknown as Window & {
      AudioContext: typeof MinimalAudioContext;
    };
    const observer = createRuntimeAudioObserver();
    observer.observeWindow(win);
    new win.AudioContext();
    expect(observer.read()).toEqual({
      observable: true,
      state: "running",
      sampleRate: 44100,
      channelCount: 1,
      activeContexts: 1,
      rms: null,
      peak: null,
      db: null,
      clipping: false,
      latencyMs: null,
    });
    observer.dispose();
  });

  it("validates audio diagnostics snapshots strictly", () => {
    expect(validAudioDiagnosticsSnapshot(unavailableAudioDiagnosticsSnapshot)).toBe(true);
    expect(validAudioDiagnosticsSnapshot(null)).toBe(false);
    expect(validAudioDiagnosticsSnapshot({...unavailableAudioDiagnosticsSnapshot, state: "bogus"})).toBe(false);
    expect(validAudioDiagnosticsSnapshot({...unavailableAudioDiagnosticsSnapshot, rms: 1.5})).toBe(false);
    expect(validAudioDiagnosticsSnapshot({...unavailableAudioDiagnosticsSnapshot, db: 3})).toBe(false);
  });

  it("bridges isolated audio diagnostics requests and updates cleanly", () => {
    const request = vi.fn(async () => ({}));
    const bridge = new BridgeAudioDiagnostics(request);
    expect(bridge.active).toBe(false);
    const session = bridge.start();
    expect(bridge.active).toBe(true);
    expect(request).toHaveBeenCalledWith("AUDIO_DIAGNOSTICS", {enabled: true});
    expect(session.read()).toEqual(unavailableAudioDiagnosticsSnapshot);

    const live = {
      observable: true, state: "running" as const, sampleRate: 48000, channelCount: 2,
      activeContexts: 1, rms: 0.25, peak: 0.4, db: -12, clipping: false, latencyMs: 12.5,
    };
    bridge.update(live);
    expect(session.read()).toEqual(live);
    bridge.update({invalid: true});
    expect(session.read()).toEqual(live);

    session.stop();
    session.stop();
    expect(bridge.active).toBe(false);
    expect(request).toHaveBeenLastCalledWith("AUDIO_DIAGNOSTICS", {enabled: false});
  });
});
