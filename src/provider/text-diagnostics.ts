import {detectMojibakeAnomalies, type MojibakeAnomalyKind} from "./text-encoding.js";

export type TextDiagnosticSurface = "dialogue" | "bitmap_font" | "ui" | "overlay" | "choice" | "backlog";

export type CoreTextSample = {
  surface: TextDiagnosticSurface;
  text: string;
  encoding?: string | null;
  font?: string | null;
  fontGeometry?: string | null;
  missingGlyphs?: number;
  bitmapGlyphs?: number;
  source?: string | null;
};

export type TextDiagnosticAnomaly = {
  atMs: number;
  surface: TextDiagnosticSurface;
  kind: MojibakeAnomalyKind;
  score: number;
  font: string | null;
  encoding: string | null;
  source: string | null;
  sample: string;
  reason: string;
};

export type BitmapFontGlyphStats = {
  geometry: string | null;
  glyphs: number;
  missing: number;
};

export type TextDiagnosticsSnapshot = {
  observable: boolean;
  sampleCount: number;
  surfaces: Partial<Record<TextDiagnosticSurface, number>>;
  missingGlyphCount: number;
  replacementCharCount: number;
  mojibakeAnomalyCount: number;
  bitmapFontGlyphs: Record<string, BitmapFontGlyphStats>;
  recentAnomalies: TextDiagnosticAnomaly[];
};

const VALID_SURFACES = new Set<string>(["dialogue", "bitmap_font", "ui", "overlay", "choice", "backlog"]);
const MAX_RECENT_ANOMALIES = 16;
const MAX_DEDUP_KEYS = 64;
const MAX_BITMAP_FONTS = 32;
const MAX_SAMPLE_CHARS = 120;

export const unavailableTextDiagnosticsSnapshot: TextDiagnosticsSnapshot = Object.freeze({
  observable: false,
  sampleCount: 0,
  surfaces: {},
  missingGlyphCount: 0,
  replacementCharCount: 0,
  mojibakeAnomalyCount: 0,
  bitmapFontGlyphs: {},
  recentAnomalies: [],
});

export class TextDiagnosticsCollector {
  private readonly alwaysObservable: boolean;
  private sampleCount = 0;
  private readonly surfaces: Partial<Record<TextDiagnosticSurface, number>> = {};
  private missingGlyphCount = 0;
  private replacementCharCount = 0;
  private mojibakeAnomalyCount = 0;
  private readonly bitmapFontGlyphs = new Map<string, BitmapFontGlyphStats>();
  private readonly recentAnomalies: TextDiagnosticAnomaly[] = [];
  private readonly recentDedup = new Set<string>();
  private readonly anomalyDedup = new Set<string>();
  private lastSignature = "";

  constructor(options: {alwaysObservable?: boolean} = {}) {
    this.alwaysObservable = options.alwaysObservable === true;
  }

  get hasActivity(): boolean {
    return this.alwaysObservable || this.sampleCount > 0 || this.missingGlyphCount > 0 ||
      this.replacementCharCount > 0 || this.mojibakeAnomalyCount > 0 || this.bitmapFontGlyphs.size > 0;
  }

  record(raw: CoreTextSample): void {
    const sample = normalizeSample(raw);
    if (!sample || !this.acceptSignature(sample)) {return;}
    this.sampleCount += 1;
    this.surfaces[sample.surface] = (this.surfaces[sample.surface] ?? 0) + 1;
    this.missingGlyphCount += sample.missingGlyphs;
    if (sample.font && isBitmapFontSample(sample)) {
      this.recordBitmapFont(sample.font, sample.fontGeometry, sample.bitmapGlyphs, sample.missingGlyphs);
    }
    this.recordSampleAnomalies(sample);
  }

  private acceptSignature(sample: NormalizedSample): boolean {
    const signature = `${sample.surface}\0${sample.font ?? ""}\0${sample.encoding ?? ""}\0${sample.missingGlyphs}\0${sample.bitmapGlyphs}\0${sample.text}`;
    if (signature === this.lastSignature || this.recentDedup.has(signature)) {return false;}
    this.lastSignature = signature;
    this.recentDedup.add(signature);
    if (this.recentDedup.size > MAX_DEDUP_KEYS) {
      const oldest = this.recentDedup.values().next().value;
      if (oldest !== undefined) {this.recentDedup.delete(oldest);}
    }
    return true;
  }

  private recordSampleAnomalies(sample: NormalizedSample): void {
    if (sample.missingGlyphs > 0) {
      this.pushAnomaly({
        atMs: Date.now(),
        surface: sample.surface,
        kind: "missing_glyph",
        score: 1,
        font: sample.font,
        encoding: sample.encoding,
        source: sample.source,
        sample: truncateSample(sample.text),
        reason: sample.surface === "bitmap_font" ? "missing_bitmap_glyph" : "missing_glyph",
      });
    }
    const anomaly = detectMojibakeAnomalies(sample.text);
    if (!anomaly) {return;}
    if (anomaly.kind === "replacement") {this.replacementCharCount += anomaly.replacementCount;}
    else {this.mojibakeAnomalyCount += 1;}
    this.pushAnomaly({
      atMs: Date.now(),
      surface: sample.surface,
      kind: anomaly.kind,
      score: anomaly.score,
      font: sample.font,
      encoding: sample.encoding,
      source: sample.source,
      sample: truncateSample(sample.text),
      reason: anomaly.reason,
    });
  }

  snapshot(): TextDiagnosticsSnapshot {
    if (!this.hasActivity) {return {...unavailableTextDiagnosticsSnapshot};}
    const bitmapFontGlyphs: Record<string, BitmapFontGlyphStats> = {};
    for (const [name, stats] of this.bitmapFontGlyphs) {
      bitmapFontGlyphs[name] = {...stats};
    }
    return {
      observable: true,
      sampleCount: this.sampleCount,
      surfaces: {...this.surfaces},
      missingGlyphCount: this.missingGlyphCount,
      replacementCharCount: this.replacementCharCount,
      mojibakeAnomalyCount: this.mojibakeAnomalyCount,
      bitmapFontGlyphs,
      recentAnomalies: this.recentAnomalies.map(item => ({...item})),
    };
  }

  clear(): void {
    this.sampleCount = 0;
    for (const key of Object.keys(this.surfaces) as TextDiagnosticSurface[]) {delete this.surfaces[key];}
    this.missingGlyphCount = 0;
    this.replacementCharCount = 0;
    this.mojibakeAnomalyCount = 0;
    this.bitmapFontGlyphs.clear();
    this.recentAnomalies.length = 0;
    this.recentDedup.clear();
    this.anomalyDedup.clear();
    this.lastSignature = "";
  }

  private recordBitmapFont(font: string, geometry: string | null, glyphs: number, missing: number): void {
    let entry = this.bitmapFontGlyphs.get(font);
    if (!entry) {
      if (this.bitmapFontGlyphs.size >= MAX_BITMAP_FONTS) {return;}
      entry = {geometry, glyphs: 0, missing: 0};
      this.bitmapFontGlyphs.set(font, entry);
    }
    if (geometry && !entry.geometry) {entry.geometry = geometry;}
    entry.glyphs += glyphs;
    entry.missing += missing;
  }

  private pushAnomaly(entry: TextDiagnosticAnomaly): void {
    const key = `${entry.surface}\0${entry.kind}\0${entry.font ?? ""}\0${entry.sample}`;
    if (this.anomalyDedup.has(key)) {return;}
    this.anomalyDedup.add(key);
    if (this.anomalyDedup.size > MAX_DEDUP_KEYS) {
      const oldest = this.anomalyDedup.values().next().value;
      if (oldest !== undefined) {this.anomalyDedup.delete(oldest);}
    }
    this.recentAnomalies.push(entry);
    if (this.recentAnomalies.length > MAX_RECENT_ANOMALIES) {
      this.recentAnomalies.shift();
    }
  }
}

type NormalizedSample = {
  surface: TextDiagnosticSurface;
  text: string;
  encoding: string | null;
  font: string | null;
  fontGeometry: string | null;
  missingGlyphs: number;
  bitmapGlyphs: number;
  source: string | null;
};

function normalizeSample(raw: CoreTextSample): NormalizedSample | null {
  if (!raw || typeof raw !== "object" || !VALID_SURFACES.has(raw.surface)) {return null;}
  const text = typeof raw.text === "string" ? raw.text : "";
  const missingGlyphs = nonNegativeInt(raw.missingGlyphs);
  const bitmapGlyphs = nonNegativeInt(raw.bitmapGlyphs);
  if (!text.trim() && missingGlyphs === 0 && bitmapGlyphs === 0) {return null;}
  return {
    surface: raw.surface,
    text,
    encoding: cleanLabel(raw.encoding, 32),
    font: cleanLabel(raw.font, 128),
    fontGeometry: cleanLabel(raw.fontGeometry, 64),
    missingGlyphs,
    bitmapGlyphs,
    source: cleanLabel(raw.source, 128),
  };
}

function isBitmapFontSample(sample: NormalizedSample): boolean {
  return sample.surface === "bitmap_font" || sample.bitmapGlyphs > 0 || sample.fontGeometry !== null;
}

type TextDiagnosticsWindow = Window & {
  __retromTextDiagnostics?: () => TextDiagnosticsSnapshot;
};

/** Expose a passive read-only snapshot accessor on the runtime frame window for QA probes. */
export function installFrameTextDiagnostics(
  frameWindow: Window | null | undefined,
  read: () => TextDiagnosticsSnapshot,
): () => void {
  if (!frameWindow) {return () => undefined;}
  const target = frameWindow as TextDiagnosticsWindow;
  const previous = Object.getOwnPropertyDescriptor(target, "__retromTextDiagnostics");
  if (previous && !previous.configurable) {return () => undefined;}
  try {
    Object.defineProperty(target, "__retromTextDiagnostics", {
      configurable: true,
      enumerable: false,
      writable: false,
      value: read,
    });
  } catch {
    return () => undefined;
  }
  let cleaned = false;
  return () => {
    if (cleaned) {return;}
    cleaned = true;
    try {
      const current = Object.getOwnPropertyDescriptor(target, "__retromTextDiagnostics");
      if (current?.value !== read) {return;}
      if (previous) {Object.defineProperty(target, "__retromTextDiagnostics", previous);}
      else {Reflect.deleteProperty(target, "__retromTextDiagnostics");}
    } catch { /* Cleanup must never disrupt runtime exit. */ }
  };
}

export function validTextDiagnosticsSnapshot(value: unknown): value is TextDiagnosticsSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) {return false;}
  const rec = value as Record<string, unknown>;
  return typeof rec.observable === "boolean" &&
    validNonNegativeInt(rec.sampleCount) &&
    isPlainObject(rec.surfaces) &&
    validNonNegativeInt(rec.missingGlyphCount) &&
    validNonNegativeInt(rec.replacementCharCount) &&
    validNonNegativeInt(rec.mojibakeAnomalyCount) &&
    isPlainObject(rec.bitmapFontGlyphs) &&
    Array.isArray(rec.recentAnomalies);
}

function validNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function nonNegativeInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function cleanLabel(value: unknown, maxLen: number): string | null {
  if (typeof value !== "string") {return null;}
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.slice(0, maxLen) : null;
}

function truncateSample(text: string): string {
  const clean = text.replace(/\r?\n/gu, " ").trim();
  return clean.length > MAX_SAMPLE_CHARS ? `${clean.slice(0, MAX_SAMPLE_CHARS)}…` : clean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
