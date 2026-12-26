// @vitest-environment jsdom
import {describe, expect, it} from "vitest";
import {createRuntimeAudioObserver} from "./audio-diagnostics.js";

class FakeNode {
  readonly connections: Array<{target: unknown; args: unknown[]}> = [];
  connect(target: unknown, ...rest: unknown[]) {
    this.connections.push({target, args: rest});
    return target;
  }
  disconnect(target?: unknown) {
    if (target === undefined) {this.connections.length = 0; return;}
    const idx = this.connections.findIndex(entry => entry.target === target);
    if (idx >= 0) {this.connections.splice(idx, 1);}
  }
}

class FakeGainNode extends FakeNode {
  readonly gain = {value: 1};
}

class FakeAnalyserNode extends FakeNode {
  fftSize = 2048;
  smoothingTimeConstant = 0.8;
  samples: number[] = [];
  getFloatTimeDomainData(target: Float32Array) {
    target.fill(0);
    for (let i = 0; i < Math.min(target.length, this.samples.length); i++) {
      target[i] = this.samples[i];
    }
  }
}

class FakeAudioContextWithGain {
  state: AudioContextState = "running";
  sampleRate = 48000;
  readonly destination = new FakeNode();
  lastAnalyser: FakeAnalyserNode | null = null;
  lastGain: FakeGainNode | null = null;
  createAnalyser() {
    this.lastAnalyser = new FakeAnalyserNode();
    return this.lastAnalyser;
  }
  createGain() {
    this.lastGain = new FakeGainNode();
    return this.lastGain;
  }
}

describe("RuntimeAudioObserver unified master volume", () => {
  it("routes source -> analyser -> masterGain -> destination, updates volume live, and inherits for late contexts", () => {
    const win = {
      AudioContext: FakeAudioContextWithGain,
      webkitAudioContext: FakeAudioContextWithGain,
      AudioNode: FakeNode,
      document,
    } as unknown as Window & {
      AudioContext: typeof FakeAudioContextWithGain;
      AudioNode: typeof FakeNode;
    };
    const observer = createRuntimeAudioObserver();
    observer.observeWindow(win);

    const ctx1 = new win.AudioContext();
    expect(ctx1.lastGain).not.toBeNull();
    expect(ctx1.lastGain!.gain.value).toBe(1);
    expect(ctx1.lastGain!.connections[0]?.target).toBe(ctx1.destination);
    expect(ctx1.lastAnalyser!.connections[0]?.target).toBe(ctx1.lastGain);

    const source = new win.AudioNode();
    expect(source.connect(ctx1.destination)).toBe(ctx1.destination);
    expect(source.connections[0]?.target).toBe(ctx1.lastAnalyser);

    observer.setVolume(0.35);
    expect(observer.getVolume()).toBe(0.35);
    expect(ctx1.lastGain!.gain.value).toBe(0.35);

    // Diagnostics still observes pre-gain signal even when muted.
    observer.setVolume(0);
    expect(ctx1.lastGain!.gain.value).toBe(0);
    ctx1.lastAnalyser!.samples = new Array(1024).fill(0.5);
    expect(observer.read().rms).toBe(0.5);

    // Late-created AudioContext inherits the active master volume immediately.
    const ctx2 = new win.AudioContext();
    expect(ctx2.lastGain!.gain.value).toBe(0);
    observer.setVolume(0.75);
    expect(ctx1.lastGain!.gain.value).toBe(0.75);
    expect(ctx2.lastGain!.gain.value).toBe(0.75);

    observer.dispose();
  });

  it("syncs volume and mute state to existing and newly playing HTMLMediaElement nodes", () => {
    const win = {
      AudioContext: FakeAudioContextWithGain,
      AudioNode: FakeNode,
      document,
    } as unknown as Window;
    const observer = createRuntimeAudioObserver();
    observer.observeWindow(win);

    const video = document.createElement("video");
    document.body.append(video);
    observer.setVolume(0.4);
    expect(video.volume).toBeCloseTo(0.4, 5);
    expect(video.muted).toBe(false);

    observer.setVolume(0);
    expect(video.volume).toBe(0);
    expect(video.muted).toBe(true);

    const audio = document.createElement("audio");
    document.body.append(audio);
    audio.dispatchEvent(new Event("play"));
    expect(audio.volume).toBe(0);
    expect(audio.muted).toBe(true);

    observer.setVolume(0.6);
    expect(audio.volume).toBeCloseTo(0.6, 5);
    expect(audio.muted).toBe(false);

    video.remove();
    audio.remove();
    observer.dispose();
  });
});
