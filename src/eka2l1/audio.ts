export type Eka2l1AudioCore = {
  HEAPF32: Float32Array;
  _malloc(size: number): number;
  _free(ptr: number): void;
  _eka2l1_web_audio_read(outPtr: number, maxFrames: number): number;
  _eka2l1_web_set_master_volume(volume: number): void;
};

type AudioWindow = Window & {AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext};

const SAMPLE_RATE = 48000;
const PUMP_FRAMES = 512;

const WORKLET_SOURCE = `
class Eka2l1AudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.cap = 16384;
    this.prebuf = 1920; // ~40ms jitter buffer at 48kHz
    this.maxQueued = 7680; // ~160ms cap to keep latency bounded
    this.trimTarget = 3840; // ~80ms after trimming stale backlog
    this.buf = new Float32Array(this.cap * 2);
    this.r = 0;
    this.w = 0;
    this.avail = 0;
    this.primed = false;
    this.fadeIn = 0;
    this.port.onmessage = (e) => {
      const pcm = e.data;
      if (!(pcm instanceof Float32Array)) return;
      const frames = pcm.length >> 1;
      for (let i = 0; i < frames; i++) {
        if (this.avail >= this.cap) {
          this.r = (this.r + 1) % this.cap;
          this.avail--;
        }
        const idx = this.w * 2;
        this.buf[idx] = pcm[i * 2];
        this.buf[idx + 1] = pcm[i * 2 + 1];
        this.w = (this.w + 1) % this.cap;
        this.avail++;
      }
      if (this.avail > this.maxQueued) {
        const drop = this.avail - this.trimTarget;
        this.r = (this.r + drop) % this.cap;
        this.avail -= drop;
      }
    };
  }
  process(_inputs, outputs) {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const L = out[0];
    const R = out.length > 1 ? out[1] : null;
    const n = L.length;
    if (!this.primed) {
      if (this.avail < this.prebuf) {
        L.fill(0);
        if (R) R.fill(0);
        return true;
      }
      this.primed = true;
      this.fadeIn = 32;
    }
    if (this.avail < n) {
      const take = this.avail;
      const ramp = Math.max(1, Math.min(32, take));
      for (let i = 0; i < take; i++) {
        const idx = this.r * 2;
        const g = i >= take - ramp ? (take - 1 - i) / ramp : 1;
        L[i] = this.buf[idx] * g;
        if (R) R[i] = this.buf[idx + 1] * g;
        this.r = (this.r + 1) % this.cap;
        this.avail--;
      }
      for (let i = take; i < n; i++) {
        L[i] = 0;
        if (R) R[i] = 0;
      }
      this.primed = false;
      return true;
    }
    for (let i = 0; i < n; i++) {
      const idx = this.r * 2;
      let g = 1;
      if (this.fadeIn > 0) {
        g = (33 - this.fadeIn) / 32;
        this.fadeIn--;
      }
      L[i] = this.buf[idx] * g;
      if (R) R[i] = this.buf[idx + 1] * g;
      this.r = (this.r + 1) % this.cap;
      this.avail--;
    }
    return true;
  }
}
registerProcessor("eka2l1-audio", Eka2l1AudioProcessor);
`;

export class Eka2l1Audio {
  private readonly realm: AudioWindow;
  private readonly core: Eka2l1AudioCore;
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private node: AudioWorkletNode | null = null;
  private workletUrl: string | null = null;
  private pumpTimer = 0;
  private bufPtr = 0;
  private volume = 1;
  private paused = false;
  private stopped = false;
  private starting: Promise<void> | null = null;

  constructor(realm: Window, core: Eka2l1AudioCore) {
    this.realm = realm as AudioWindow;
    this.core = core;
  }

  unlock(): void {
    if (this.stopped || this.paused) {return;}
    if (!this.ctx && !this.starting) {
      this.starting = this.start().finally(() => {this.starting = null;});
      return;
    }
    if (this.ctx && this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => undefined);
    }
  }

  setVolume(value: number): void {
    if (!Number.isFinite(value)) {return;}
    this.volume = Math.max(0, Math.min(1, value));
    if (!this.stopped) {
      this.core._eka2l1_web_set_master_volume(Math.round(this.volume * 100));
    }
    if (this.gain && this.ctx) {
      this.gain.gain.setValueAtTime(this.volume, this.ctx.currentTime);
    }
  }

  async pause(): Promise<void> {
    this.paused = true;
    if (this.ctx && this.ctx.state === "running") {
      await this.ctx.suspend().catch(() => undefined);
    }
  }

  async resume(): Promise<void> {
    this.paused = false;
    if (!this.ctx && !this.stopped) {
      this.unlock();
      return;
    }
    if (this.ctx && this.ctx.state === "suspended" && !this.stopped) {
      await this.ctx.resume().catch(() => undefined);
    }
  }

  async dispose(): Promise<void> {
    if (this.stopped) {return;}
    this.stopped = true;
    if (this.pumpTimer) {
      this.realm.clearInterval(this.pumpTimer);
      this.pumpTimer = 0;
    }
    if (this.node) {
      try {this.node.disconnect();} catch { /* ignore */ }
      this.node = null;
    }
    if (this.gain) {
      try {this.gain.disconnect();} catch { /* ignore */ }
      this.gain = null;
    }
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx) {await ctx.close().catch(() => undefined);}
    if (this.workletUrl) {
      URL.revokeObjectURL(this.workletUrl);
      this.workletUrl = null;
    }
    if (this.bufPtr) {
      this.core._free(this.bufPtr);
      this.bufPtr = 0;
    }
  }

  private async start(): Promise<void> {
    const Ctor = this.realm.AudioContext ?? this.realm.webkitAudioContext;
    if (!Ctor || this.stopped) {return;}
    let ctx: AudioContext;
    try {ctx = new Ctor({sampleRate: SAMPLE_RATE});} catch {return;}
    if (!ctx.audioWorklet) {
      await ctx.close().catch(() => undefined);
      return;
    }
    const workletUrl = URL.createObjectURL(new Blob([WORKLET_SOURCE], {type: "text/javascript"}));
    try {
      await ctx.audioWorklet.addModule(workletUrl);
      if (this.stopped) {
        URL.revokeObjectURL(workletUrl);
        await ctx.close().catch(() => undefined);
        return;
      }
      const gain = ctx.createGain();
      gain.gain.value = this.volume;
      gain.connect(ctx.destination);
      const node = new AudioWorkletNode(ctx, "eka2l1-audio", {numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2]});
      node.connect(gain);
      this.ctx = ctx;
      this.gain = gain;
      this.node = node;
      this.workletUrl = workletUrl;
      this.bufPtr = this.core._malloc(PUMP_FRAMES * 2 * 4);
      this.core._eka2l1_web_set_master_volume(Math.round(this.volume * 100));
      if (!this.paused && ctx.state === "suspended") {
        await ctx.resume().catch(() => undefined);
      }
      this.drainStale();
      this.pumpTimer = this.realm.setInterval(() => this.pump(), 8);
    } catch {
      URL.revokeObjectURL(workletUrl);
      await ctx.close().catch(() => undefined);
    }
  }

  private drainStale(): void {
    if (!this.bufPtr) {return;}
    for (let i = 0; i < 64; i++) {
      if (this.core._eka2l1_web_audio_read(this.bufPtr, PUMP_FRAMES) <= 0) {break;}
    }
  }

  private pump(): void {
    if (this.stopped || this.paused || !this.node || !this.bufPtr || !this.ctx || this.ctx.state !== "running") {return;}
    for (let burst = 0; burst < 6; burst++) {
      const frames = this.core._eka2l1_web_audio_read(this.bufPtr, PUMP_FRAMES);
      if (frames <= 0) {break;}
      const start = this.bufPtr >>> 2;
      const copy = new Float32Array(frames * 2);
      copy.set(this.core.HEAPF32.subarray(start, start + frames * 2));
      this.node.port.postMessage(copy, [copy.buffer]);
    }
  }
}
