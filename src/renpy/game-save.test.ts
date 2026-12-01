import {describe, expect, it} from "vitest";
import {
  decodeRenpyGameSave,
  encodeRenpyGameSave,
  extractRenpySaveScreenshot,
  isRenpyManualSavePath,
  isRenpyProgressPath,
  isRenpySaveEntryPath,
} from "./game-save.js";

const digest = "a".repeat(64);

function makeStoreZip(entries: Array<[string, Uint8Array]>): Uint8Array {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;
  const enc = new TextEncoder();
  for (const [name, data] of entries) {
    const nameBytes = enc.encode(name);
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    localParts.push(local);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);
    offset += local.length;
  }
  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const total = new Uint8Array(offset + cdSize + 22);
  let pos = 0;
  for (const p of [...localParts, ...cdParts, eocd]) {total.set(p, pos); pos += p.length;}
  return total;
}

describe("Ren'Py native save codec", () => {
  it("classifies progress, manual, auto, and transient save paths", () => {
    expect(isRenpyProgressPath("saves/game-1/1-1-LT1.save")).toBe(true);
    expect(isRenpyManualSavePath("saves/game-1/1-1-LT1.save")).toBe(true);
    expect(isRenpyManualSavePath("saves/game-1/quick-1-LT1.save")).toBe(true);
    expect(isRenpyProgressPath("saves/game-1/auto-1-LT1.save")).toBe(true);
    expect(isRenpyManualSavePath("saves/game-1/auto-1-LT1.save")).toBe(false);
    expect(isRenpyManualSavePath("saves/game-1/_auto-LT1.save")).toBe(false);
    expect(isRenpyManualSavePath("saves/game-1/_reload-1-LT1.save")).toBe(false);
    expect(isRenpyManualSavePath("saves/game-1/_quit-LT1.save")).toBe(false);
    expect(isRenpySaveEntryPath("saves/game-1/_auto-LT1.save")).toBe(false);
    expect(isRenpySaveEntryPath("saves/game-1/_reload-1-LT1.save")).toBe(false);
    expect(isRenpyProgressPath("saves/game-1/persistent")).toBe(false);
    expect(isRenpySaveEntryPath("saves/game-1/1-1-LT1.save.tmp")).toBe(false);
    expect(isRenpySaveEntryPath("saves/tokens/token.txt")).toBe(false);
    expect(isRenpySaveEntryPath("overlay/characters/monika.chr")).toBe(true);
    expect(isRenpySaveEntryPath("overlay/CAN YOU HEAR ME.txt")).toBe(true);
    expect(isRenpySaveEntryPath("deleted/characters/sayori.chr")).toBe(true);
  });

  it("round-trips save files plus root overlay mutations (including 0-byte overlays) and rejects persistent-only payloads", () => {
    const entries = [
      ["deleted/characters/sayori.chr", new Uint8Array([1])],
      ["overlay/characters/monika.chr", new Uint8Array([9, 8, 7])],
      ["overlay/have a nice weekend!", new Uint8Array(0)],
      ["saves/ddlc/1-1-LT1.save", new Uint8Array([1, 2, 3, 4])],
      ["saves/ddlc/persistent", new Uint8Array([5, 6])],
    ] as const;
    const encoded = encodeRenpyGameSave(digest, entries);
    const decoded = decodeRenpyGameSave(encoded, digest);
    expect(decoded.map(([p]) => p)).toEqual(entries.map(([p]) => p));
    expect(decoded[2][1]).toEqual(new Uint8Array(0));
    expect(decoded[3][1]).toEqual(new Uint8Array([1, 2, 3, 4]));

    expect(() => encodeRenpyGameSave(digest, [["saves/ddlc/persistent", new Uint8Array([1])]]))
      .toThrow("RUNTIME_RENPY_SAVE_INVALID");
    expect(() => decodeRenpyGameSave(encoded, "b".repeat(64)))
      .toThrow("RUNTIME_RENPY_SAVE_INVALID");
  });

  it("extracts screenshot.png from a Ren'Py .save ZIP", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const zip = makeStoreZip([["log", new Uint8Array([65])], ["screenshot.png", png]]);
    const extracted = await extractRenpySaveScreenshot(zip);
    expect(extracted).toEqual(png);
    expect(await extractRenpySaveScreenshot(new Uint8Array([0, 1, 2]))).toBeNull();
  });
});
