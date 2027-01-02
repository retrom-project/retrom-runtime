// @vitest-environment node
import {readFileSync} from "node:fs";
import {describe, expect, it} from "vitest";
import {
  classifyBitmapFontGeometry,
  decodeArchiveFilenames,
  decodeMixedText,
  detectArchiveFilenameEncoding,
  detectMojibakeAnomalies,
  detectTextEncoding,
  isLikelyBinaryPayload,
  normalizeTextEncodingName,
  type ResolvedTextEncoding,
  type TextEncodingName,
} from "./text-encoding.js";

type GoldenFile = {
  schemaVersion: number;
  decodeCases: Array<{
    id: string;
    bytesHex: string;
    mode: TextEncodingName;
    corpusEncoding?: ResolvedTextEncoding;
    expectedEncoding?: ResolvedTextEncoding;
    expectedText?: string;
    expectBinary?: boolean;
  }>;
  mojibakeCases: Array<{
    id: string;
    text: string;
    expectAnomaly: boolean;
    expectedKind?: "mojibake" | "replacement" | "missing_glyph";
  }>;
  bitmapFontCases: Array<{
    id: string;
    glyphCount: number;
    expectedFormat: "gbk" | "sjis" | "unknown";
    expectedColumns: number;
    expectedRows: number;
    expectedPacked: boolean;
  }>;
  archiveLookupCases: Array<{
    id: string;
    bytesHex: string;
    corpusEncoding: ResolvedTextEncoding;
    expectedEncoding: ResolvedTextEncoding;
    expectedName: string;
  }>;
  zipFilenameCases: Array<{
    id: string;
    entriesHex: string[];
    expectedEncoding: ResolvedTextEncoding;
    expectedNames: string[];
    gbkMojibakeNames?: string[];
  }>;
};

const golden = JSON.parse(
  readFileSync(new URL("../../contracts/text-encoding/golden-cases.json", import.meta.url), "utf8"),
) as GoldenFile;

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);}
  return out;
}

describe("cross-core text encoding golden contract", () => {
  it("passes every decode vector in contracts/text-encoding/golden-cases.json", () => {
    expect(golden.schemaVersion).toBe(1);
    for (const item of golden.decodeCases) {
      const bytes = fromHex(item.bytesHex);
      if (item.expectBinary) {
        expect(isLikelyBinaryPayload(bytes), item.id).toBe(true);
        expect(detectTextEncoding(bytes).isBinary, item.id).toBe(true);
        continue;
      }
      expect(isLikelyBinaryPayload(bytes), item.id).toBe(false);
      const decoded = decodeMixedText(bytes, {mode: item.mode, corpusEncoding: item.corpusEncoding});
      expect(decoded.encoding, item.id).toBe(item.expectedEncoding);
      expect(decoded.text, item.id).toBe(item.expectedText);
    }
  });

  it("passes every mojibake positive & negative vector with zero false positives", () => {
    for (const item of golden.mojibakeCases) {
      const anomaly = detectMojibakeAnomalies(item.text);
      if (item.expectAnomaly) {
        expect(anomaly, item.id).not.toBeNull();
        expect(anomaly?.kind, item.id).toBe(item.expectedKind);
        expect(anomaly?.score, item.id).toBeGreaterThanOrEqual(0.75);
      } else {
        expect(anomaly, item.id).toBeNull();
      }
    }
  });

  it("classifies SJIS and GBK bitmap font geometries accurately", () => {
    for (const item of golden.bitmapFontCases) {
      expect(classifyBitmapFontGeometry(item.glyphCount), item.id).toEqual({
        format: item.expectedFormat,
        glyphCount: item.glyphCount,
        columns: item.expectedColumns,
        rows: item.expectedRows,
        packed: item.expectedPacked,
      });
    }
  });

  it("decouples CP932 archive/script lookups from GBK display corpora", () => {
    for (const item of golden.archiveLookupCases) {
      const bytes = fromHex(item.bytesHex);
      const decoded = decodeMixedText(bytes, {
        mode: "auto",
        corpusEncoding: item.corpusEncoding,
        purpose: "archive_lookup",
      });
      expect(decoded.encoding, item.id).toBe(item.expectedEncoding);
      expect(decoded.text, item.id).toBe(item.expectedName);
    }
  });

  it("disambiguates unmarked non-UTF-8 ZIP member filenames across CP932, GBK, Big5, and UTF-8", () => {
    for (const item of golden.zipFilenameCases) {
      const entries = item.entriesHex.map(fromHex);
      const detected = detectArchiveFilenameEncoding(entries);
      expect(detected.encoding, item.id).toBe(item.expectedEncoding);
      const decoded = decodeArchiveFilenames(entries);
      expect(decoded.encoding, item.id).toBe(item.expectedEncoding);
      expect(decoded.names, item.id).toEqual(item.expectedNames);
      for (const bad of item.gbkMojibakeNames ?? []) {
        expect(detectMojibakeAnomalies(bad)?.kind, `${item.id}:mojibake`).toBe("mojibake");
      }
    }
    const asciiOnly = [new TextEncoder().encode("data/Map001.json")];
    expect(detectArchiveFilenameEncoding(asciiOnly).encoding).toBe("utf8");
  });

  it("normalizes common encoding aliases and handles multi-sample corpus detection", () => {
    expect(normalizeTextEncodingName("Shift-JIS")).toBe("cp932");
    expect(normalizeTextEncodingName("gb18030")).toBe("gbk");
    expect(normalizeTextEncodingName("CP950")).toBe("big5");
    expect(normalizeTextEncodingName("UTF-8")).toBe("utf8");
    expect(normalizeTextEncodingName("AUTO")).toBe("auto");
    expect(normalizeTextEncodingName("latin1")).toBeNull();

    const ascii = new TextEncoder().encode("System24.fnt");
    expect(detectTextEncoding([ascii]).encoding).toBe("cp932");
    expect(detectTextEncoding([ascii], {preferUtf8: true}).encoding).toBe("utf8");
  });
});
