import {afterEach, describe, expect, it} from "vitest";
import {
  installFrameTextDiagnostics,
  TextDiagnosticsCollector,
  unavailableTextDiagnosticsSnapshot,
  validTextDiagnosticsSnapshot,
} from "./text-diagnostics.js";

afterEach(() => {
  Reflect.deleteProperty(window, "__retromTextDiagnostics");
});

describe("TextDiagnosticsCollector", () => {
  it("tracks surfaces, deduplicates 60 FPS repeats, tracks bitmap fonts, and flags mojibake/missing glyphs", () => {
    const collector = new TextDiagnosticsCollector();
    expect(collector.hasActivity).toBe(false);
    expect(collector.snapshot()).toEqual(unavailableTextDiagnosticsSnapshot);

    // Clean samples across dialogue, bitmap_font, and ui — repeated frames deduplicate cleanly.
    const cleanBitmap = {
      surface: "bitmap_font" as const,
      text: "目覚めると、俺は白い海に漂っていた",
      encoding: "fnt-gbk",
      font: "System24.fnt",
      fontGeometry: "127x191",
      bitmapGlyphs: 17,
      missingGlyphs: 0,
      source: "01：レイン編01.bin",
    };
    collector.record(cleanBitmap);
    collector.record(cleanBitmap);
    collector.record({surface: "dialogue", text: "「おはよう、今日もいい天気だな」", encoding: "cp932"});
    collector.record({surface: "ui", text: "一般设置 自动载入功能", encoding: "gbk"});

    const cleanSnap = collector.snapshot();
    expect(validTextDiagnosticsSnapshot(cleanSnap)).toBe(true);
    expect(cleanSnap).toEqual({
      observable: true,
      sampleCount: 3,
      surfaces: {bitmap_font: 1, dialogue: 1, ui: 1},
      missingGlyphCount: 0,
      replacementCharCount: 0,
      mojibakeAnomalyCount: 0,
      bitmapFontGlyphs: {"System24.fnt": {geometry: "127x191", glyphs: 17, missing: 0}},
      recentAnomalies: [],
    });

    // Inject pre-fix BALDRSKY DIVE2 mojibake, Unicode replacement char, and missing bitmap glyph.
    collector.record({
      surface: "bitmap_font",
      text: "枰齋偪傲偐墹偵懶偠夗循旖傑偁偠倍",
      encoding: "fnt-sjis",
      font: "System24.fnt",
      fontGeometry: "127x191",
      bitmapGlyphs: 16,
      missingGlyphs: 2,
      source: "01：レイン編01.bin",
    });
    collector.record({surface: "dialogue", text: "无法显示\ufffd字符", encoding: "gbk"});

    const dirtySnap = collector.snapshot();
    expect(dirtySnap.sampleCount).toBe(5);
    expect(dirtySnap.missingGlyphCount).toBe(2);
    expect(dirtySnap.replacementCharCount).toBe(1);
    expect(dirtySnap.mojibakeAnomalyCount).toBe(1);
    expect(dirtySnap.bitmapFontGlyphs["System24.fnt"]).toEqual({geometry: "127x191", glyphs: 33, missing: 2});
    expect(dirtySnap.recentAnomalies.map(a => a.kind)).toEqual(["missing_glyph", "mojibake", "replacement"]);
    expect(dirtySnap.recentAnomalies[1]).toMatchObject({
      surface: "bitmap_font",
      kind: "mojibake",
      reason: "cp932_as_gbk_cluster",
      font: "System24.fnt",
    });

    collector.clear();
    expect(collector.hasActivity).toBe(false);
  });

  it("caps recentAnomalies ring buffer at 16 entries and installs/cleans up frame accessor", () => {
    const collector = new TextDiagnosticsCollector({alwaysObservable: true});
    expect(collector.snapshot().observable).toBe(true);
    for (let i = 0; i < 24; i++) {
      collector.record({surface: "dialogue", text: `异常行${i}：\ufffd`});
    }
    expect(collector.snapshot().recentAnomalies).toHaveLength(16);

    const dispose = installFrameTextDiagnostics(window, () => collector.snapshot());
    const reader = (window as Window & {__retromTextDiagnostics?: () => unknown}).__retromTextDiagnostics;
    expect(typeof reader).toBe("function");
    expect(reader?.()).toMatchObject({observable: true, sampleCount: 24, replacementCharCount: 24});
    dispose();
    expect((window as Window & {__retromTextDiagnostics?: unknown}).__retromTextDiagnostics).toBeUndefined();
  });
});
