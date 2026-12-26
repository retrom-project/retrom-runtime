type MediaLike = {
  volume: number;
  muted: boolean;
};

export function clampVolume(value: number): number {
  if (!Number.isFinite(value)) {return 1;}
  if (value <= 0) {return 0;}
  if (value >= 1) {return 1;}
  return value;
}

export function createMasterGain(
  context: AudioContext,
  initialVolume: number,
  nativeConnect: AudioNode["connect"] | null,
): GainNode | null {
  if (typeof context.createGain !== "function" || !context.destination) {return null;}
  try {
    const gain = context.createGain();
    gain.gain.value = clampVolume(initialVolume);
    if (nativeConnect) {Reflect.apply(nativeConnect, gain, [context.destination]);}
    else {gain.connect(context.destination);}
    return gain;
  } catch {
    return null;
  }
}

export function applyGainVolume(gain: GainNode | null, value: number): void {
  if (!gain?.gain) {return;}
  try {gain.gain.value = clampVolume(value);} catch { /* Volume update never disrupts playback. */ }
}

/** Tracks HTMLMediaElement (<audio>/<video>) playback inside observed runtime documents. */
export class MediaElementVolumeController {
  private readonly documents = new Set<Document>();
  private readonly cleanups: Array<() => void> = [];
  private volume = 1;
  private applied = false;

  observe(win: Window | null | undefined): () => void {
    const doc = win?.document;
    if (!doc || this.documents.has(doc) || typeof doc.addEventListener !== "function") {
      return () => undefined;
    }
    this.documents.add(doc);
    const onPlay = (event: Event) => {
      if (!this.applied) {return;}
      if (isMediaLike(event.target)) {applyMediaVolume(event.target, this.volume);}
    };
    doc.addEventListener("play", onPlay, true);
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) {return;}
      cleaned = true;
      this.documents.delete(doc);
      try {doc.removeEventListener("play", onPlay, true);} catch { /* Cleanup never fails runtime exit. */ }
    };
    this.cleanups.push(cleanup);
    if (this.applied) {syncDocumentMedia(doc, this.volume);}
    return cleanup;
  }

  setVolume(value: number): void {
    this.volume = clampVolume(value);
    this.applied = true;
    for (const doc of this.documents) {syncDocumentMedia(doc, this.volume);}
  }

  getVolume(): number {
    return this.volume;
  }

  dispose(): void {
    for (const cleanup of this.cleanups.splice(0).reverse()) {cleanup();}
    this.documents.clear();
    this.applied = false;
    this.volume = 1;
  }
}

function syncDocumentMedia(doc: Document, volume: number): void {
  if (typeof doc.querySelectorAll !== "function") {return;}
  try {
    for (const element of doc.querySelectorAll("audio, video")) {
      if (isMediaLike(element)) {applyMediaVolume(element, volume);}
    }
  } catch { /* Document teardown never fails volume updates. */ }
}

function applyMediaVolume(media: MediaLike, volume: number): void {
  try {
    media.volume = volume;
    media.muted = volume === 0;
  } catch { /* Ignore detached or read-only media elements. */ }
}

function isMediaLike(value: unknown): value is MediaLike {
  if (!value || typeof value !== "object") {return false;}
  const candidate = value as Record<string, unknown>;
  return typeof candidate.volume === "number" && typeof candidate.muted === "boolean";
}
