export type MidiNote = {
  startSec: number;
  durationSec: number;
  note: number;
  velocity: number;
  channel: number;
};

export type ParsedMidi = {
  durationSec: number;
  notes: MidiNote[];
};

type RawEvent = {
  tick: number;
  kind: "tempo" | "on" | "off";
  value: number;
  channel: number;
  velocity: number;
};

export function parseMidi(bytes: Uint8Array): ParsedMidi | null {
  if (bytes.byteLength < 14) {return null;}
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, false) !== 0x4d546864 || view.getUint32(4, false) !== 6) {return null;}
  const trackCount = view.getUint16(10, false);
  const division = view.getUint16(12, false);
  if (!division || (division & 0x8000) !== 0) {return null;}
  const raw: RawEvent[] = [];
  let offset = 14;
  for (let t = 0; t < trackCount && offset + 8 <= bytes.byteLength; t++) {
    const id = view.getUint32(offset, false);
    const len = view.getUint32(offset + 4, false);
    offset += 8;
    const end = Math.min(bytes.byteLength, offset + len);
    if (id === 0x4d54726b) {readTrack(bytes, offset, end, raw);}
    offset = end;
  }
  return buildNotes(raw, division);
}

function readVarInt(bytes: Uint8Array, state: {pos: number}, end: number): number {
  let value = 0;
  for (let i = 0; i < 4 && state.pos < end; i++) {
    const b = bytes[state.pos++];
    value = (value << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) {break;}
  }
  return value;
}

function readMetaEvent(bytes: Uint8Array, state: {pos: number}, end: number, tick: number, out: RawEvent[]): void {
  if (state.pos >= end) {return;}
  const meta = bytes[state.pos++];
  const len = readVarInt(bytes, state, end);
  if (meta === 0x51 && len === 3 && state.pos + 3 <= end) {
    const us = (bytes[state.pos] << 16) | (bytes[state.pos + 1] << 8) | bytes[state.pos + 2];
    out.push({tick, kind: "tempo", value: us || 500000, channel: 0, velocity: 0});
  }
  state.pos = Math.min(end, state.pos + len);
}

function readTrack(bytes: Uint8Array, start: number, end: number, out: RawEvent[]): void {
  const state = {pos: start};
  let tick = 0, running = 0;
  while (state.pos < end) {
    tick += readVarInt(bytes, state, end);
    if (state.pos >= end) {break;}
    let status = bytes[state.pos];
    if (status & 0x80) {state.pos++; if (status < 0xf0) {running = status;}} else {status = running;}
    if (status === 0xff) {readMetaEvent(bytes, state, end, tick, out); continue;}
    if (status === 0xf0 || status === 0xf7) {state.pos = Math.min(end, state.pos + readVarInt(bytes, state, end)); continue;}
    const type = status >> 4, channel = status & 0x0f;
    if (type === 0x0c || type === 0x0d) {state.pos = Math.min(end, state.pos + 1); continue;}
    if (state.pos + 2 > end) {break;}
    const p1 = bytes[state.pos++], p2 = bytes[state.pos++];
    if (type === 0x09 && p2 > 0) {out.push({tick, kind: "on", value: p1, channel, velocity: p2});}
    else if (type === 0x08 || (type === 0x09 && p2 === 0)) {out.push({tick, kind: "off", value: p1, channel, velocity: 0});}
  }
}

function buildNotes(events: RawEvent[], ticksPerBeat: number): ParsedMidi {
  events.sort((a, b) => a.tick - b.tick);
  let lastTick = 0, sec = 0, usPerBeat = 500000;
  const active = new Map<number, {startSec: number; velocity: number; channel: number; note: number}>();
  const notes: MidiNote[] = [];
  for (const ev of events) {
    sec += ((ev.tick - lastTick) / ticksPerBeat) * (usPerBeat / 1_000_000);
    lastTick = ev.tick;
    if (ev.kind === "tempo") {usPerBeat = ev.value; continue;}
    const key = (ev.channel << 8) | ev.value;
    if (ev.kind === "on") {
      const prev = active.get(key);
      if (prev) {notes.push({...prev, durationSec: Math.max(0.03, sec - prev.startSec)});}
      active.set(key, {startSec: sec, velocity: ev.velocity, channel: ev.channel, note: ev.value});
    } else {
      const prev = active.get(key);
      if (prev) {
        notes.push({...prev, durationSec: Math.max(0.03, sec - prev.startSec)});
        active.delete(key);
      }
    }
  }
  for (const prev of active.values()) {
    notes.push({...prev, durationSec: Math.max(0.05, Math.min(1.5, sec - prev.startSec + 0.15))});
  }
  notes.sort((a, b) => a.startSec - b.startSec);
  const durationSec = Math.max(0.1, notes.reduce((m, n) => Math.max(m, n.startSec + n.durationSec), sec));
  return {durationSec, notes};
}
