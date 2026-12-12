import {parseMidi, type ParsedMidi} from "./midi.js";

export const MR_SOUND_MIDI = 0;
export const MR_SOUND_WAV = 1;
export const MR_SOUND_MP3 = 2;
export const MR_SOUND_PCM = 4;

type AudioWindow = Window & {AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext};

export class VmrpAudio {
  private readonly realm: AudioWindow;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private volume = 1;
  private paused = false;
  private stopped = false;
  private midiState: {
    parsed: ParsedMidi;
    loop: boolean;
    nextIndex: number;
    cycleStart: number;
    timer: number;
    nodes: Set<OscillatorNode>;
  } | null = null;
  private bufferSources = new Map<number, AudioBufferSourceNode>();
  private playTokens = new Map<number, number>();

  constructor(realm: Window) {
    this.realm = realm as AudioWindow;
  }

  private ensureContext(): AudioContext | null {
    if (this.stopped) {return null;}
    if (this.ctx) {return this.ctx;}
    const Ctor = this.realm.AudioContext ?? this.realm.webkitAudioContext;
    if (!Ctor) {return null;}
    try {
      const ctx = new Ctor();
      const master = ctx.createGain();
      master.gain.value = this.volume;
      master.connect(ctx.destination);
      this.ctx = ctx;
      this.master = master;
      return ctx;
    } catch {return null;}
  }

  unlock(): void {
    if (this.paused || this.stopped || !this.ctx) {return;}
    if (this.ctx.state === "suspended") {void this.ctx.resume().catch(() => undefined);}
  }

  setVolume(value: number): void {
    if (!Number.isFinite(value)) {return;}
    this.volume = Math.max(0, Math.min(1, value));
    if (this.master && this.ctx) {
      this.master.gain.setValueAtTime(this.volume, this.ctx.currentTime);
    }
  }

  play(type: number, data: Uint8Array, loop: boolean): number {
    if (this.stopped || data.byteLength === 0) {return 0;}
    this.stop(type);
    const ctx = this.ensureContext();
    if (!ctx || !this.master) {return 0;}
    if (!this.paused && ctx.state === "suspended") {void ctx.resume().catch(() => undefined);}
    if (type === MR_SOUND_MIDI) {
      const parsed = parseMidi(data);
      if (parsed && parsed.notes.length > 0) {this.startMidi(ctx, parsed, loop);}
      return 0;
    }
    if (type === MR_SOUND_PCM) {
      this.playPcm(ctx, data, loop);
      return 0;
    }
    if (type === MR_SOUND_WAV || type === MR_SOUND_MP3) {
      this.playEncoded(ctx, type, data, loop);
    }
    return 0;
  }

  stop(type: number): number {
    this.playTokens.set(type, (this.playTokens.get(type) ?? 0) + 1);
    if (type === MR_SOUND_MIDI) {
      this.stopMidi();
      return 0;
    }
    const src = this.bufferSources.get(type);
    if (src) {
      this.bufferSources.delete(type);
      try {src.stop(); src.disconnect();} catch { /* ignore */ }
    }
    return 0;
  }

  async pause(): Promise<void> {
    this.paused = true;
    if (this.ctx && this.ctx.state === "running") {
      await this.ctx.suspend().catch(() => undefined);
    }
  }

  async resume(): Promise<void> {
    this.paused = false;
    if (this.ctx && this.ctx.state === "suspended" && !this.stopped) {
      await this.ctx.resume().catch(() => undefined);
    }
  }

  async dispose(): Promise<void> {
    if (this.stopped) {return;}
    this.stopped = true;
    this.stopMidi();
    for (const type of [...this.bufferSources.keys()]) {this.stop(type);}
    const ctx = this.ctx;
    this.ctx = null;
    this.master = null;
    if (ctx) {await ctx.close().catch(() => undefined);}
  }

  private startMidi(ctx: AudioContext, parsed: ParsedMidi, loop: boolean): void {
    const state = {
      parsed, loop, nextIndex: 0, cycleStart: ctx.currentTime + 0.02,
      timer: 0, nodes: new Set<OscillatorNode>(),
    };
    this.midiState = state;
    const pump = () => {
      if (this.midiState !== state || this.stopped || !this.ctx || !this.master) {return;}
      if (this.paused) {return;}
      const now = this.ctx.currentTime;
      const horizon = now + 0.35;
      while (state.nextIndex < state.parsed.notes.length) {
        const note = state.parsed.notes[state.nextIndex];
        const start = state.cycleStart + note.startSec;
        if (start > horizon) {break;}
        state.nextIndex++;
        if (note.channel === 9 || start + note.durationSec < now) {continue;}
        this.scheduleNote(this.ctx, this.master, state.nodes, note.note, note.velocity, Math.max(now, start), note.durationSec);
      }
      if (state.nextIndex >= state.parsed.notes.length && state.loop && now >= state.cycleStart + state.parsed.durationSec - 0.25) {
        state.cycleStart += state.parsed.durationSec;
        state.nextIndex = 0;
      }
    };
    pump();
    state.timer = this.realm.setInterval(pump, 100);
  }

  private scheduleNote(
    ctx: AudioContext,
    dest: GainNode,
    nodes: Set<OscillatorNode>,
    midiNote: number,
    velocity: number,
    start: number,
    duration: number,
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(440 * Math.pow(2, (midiNote - 69) / 12), start);
    const amp = Math.max(0.01, (velocity / 127) * 0.14);
    const end = start + Math.min(duration, 4);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(amp, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, end + 0.02);
    osc.connect(gain);
    gain.connect(dest);
    nodes.add(osc);
    osc.onended = () => {nodes.delete(osc); gain.disconnect();};
    osc.start(start);
    osc.stop(end + 0.03);
  }

  private stopMidi(): void {
    const state = this.midiState;
    if (!state) {return;}
    this.midiState = null;
    this.realm.clearInterval(state.timer);
    for (const osc of state.nodes) {
      try {osc.stop(); osc.disconnect();} catch { /* ignore */ }
    }
    state.nodes.clear();
  }

  private playPcm(ctx: AudioContext, data: Uint8Array, loop: boolean): void {
    if (!this.master) {return;}
    const samples = Math.floor(data.byteLength / 2);
    if (samples < 1) {return;}
    const buf = ctx.createBuffer(1, samples, 8000);
    const ch = buf.getChannelData(0);
    const view = new DataView(data.buffer, data.byteOffset, samples * 2);
    for (let i = 0; i < samples; i++) {ch[i] = view.getInt16(i * 2, true) / 32768;}
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = loop;
    src.connect(this.master);
    src.start();
    this.bufferSources.set(MR_SOUND_PCM, src);
  }

  private playEncoded(ctx: AudioContext, type: number, data: Uint8Array, loop: boolean): void {
    const token = (this.playTokens.get(type) ?? 0) + 1;
    this.playTokens.set(type, token);
    const copy = data.slice().buffer;
    void ctx.decodeAudioData(copy).then(decoded => {
      if (this.stopped || !this.master || this.playTokens.get(type) !== token) {return;}
      const src = ctx.createBufferSource();
      src.buffer = decoded;
      src.loop = loop;
      src.connect(this.master);
      src.start();
      this.bufferSources.set(type, src);
    }).catch(() => undefined);
  }
}
