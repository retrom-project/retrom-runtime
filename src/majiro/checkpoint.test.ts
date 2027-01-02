import {describe, expect, it} from "vitest";
import {
  decodeMajiroSave,
  encodeMajiroSave,
  isMajiroProgressSave,
  isMajiroSaveHeader,
  isMajiroSlotPath,
  majiroSaveFormat,
  type MajiroSaveSnapshot,
} from "./checkpoint.js";

const scope = "a".repeat(64);
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

function makeSav(version = "MajiroSavV1.103", extraLen = 64): Uint8Array {
  const bytes = new Uint8Array(Math.max(32, version.length + extraLen));
  for (let i = 0; i < version.length; i += 1) {bytes[i] = version.charCodeAt(i);}
  return bytes;
}

describe("majiro checkpoint codec", () => {
  it("classifies valid MajiroSavV1.10x slot files vs deferred system/readmark/config metadata", () => {
    const v103 = makeSav("MajiroSavV1.103");
    const v105 = makeSav("MajiroSavV1.105");
    expect(isMajiroSaveHeader(v103)).toBe(true);
    expect(isMajiroSaveHeader(v105)).toBe(true);
    expect(isMajiroSaveHeader(new Uint8Array(16))).toBe(false);
    expect(isMajiroSaveHeader(new TextEncoder().encode("NOT_A_MAJIRO_SAVE_HEADER_1234567890"))).toBe(false);

    for (const valid of [
      "majiro_0001.sav",
      "majiro_0123.sav",
      "save/majiro_001.sav",
      "majiro_quick.sav",
      "majiro_quick01.sav",
      "majiro_last.sav",
      "majiro_external.sav",
    ]) {
      expect(isMajiroSlotPath(valid), valid).toBe(true);
      expect(isMajiroProgressSave(valid, v103.byteLength, toBase64(v103)), valid).toBe(true);
    }

    for (const nonSlot of [
      "majiro_system.mss",
      "majiro_readmark.mss",
      "goei_config.dat",
      "majiro_0001.bak",
      "other.sav",
    ]) {
      expect(isMajiroSlotPath(nonSlot), nonSlot).toBe(false);
      expect(isMajiroProgressSave(nonSlot, v103.byteLength, toBase64(v103)), nonSlot).toBe(false);
    }

    const bogus = new TextEncoder().encode("BOGUS_PAYLOAD_WITH_32_PLUS_BYTES_HERE");
    expect(isMajiroProgressSave("majiro_0001.sav", bogus.byteLength, toBase64(bogus))).toBe(false);
    expect(isMajiroProgressSave("majiro_0001.sav", 16, toBase64(v103.subarray(0, 16)))).toBe(false);
  });

  it("round-trips snapshots with progress slots and rejects metadata-only or cross-scope snapshots", () => {
    expect(majiroSaveFormat).toBe("majiro-save-files-v1");
    const v103 = makeSav("MajiroSavV1.103");
    const sys = new TextEncoder().encode("MajiroSysV1.000\0system-flags");
    const snapshot: MajiroSaveSnapshot = {
      format: "majiro-save-files",
      version: 1,
      scope,
      files: [
        {path: "majiro_0001.sav", data: toBase64(v103)},
        {path: "majiro_system.mss", data: toBase64(sys)},
      ],
    };
    const encoded = encodeMajiroSave(snapshot, scope);
    expect(decodeMajiroSave(encoded, scope)).toEqual(snapshot);
    expect(() => decodeMajiroSave(encoded, "b".repeat(64))).toThrow("MAJIRO_CHECKPOINT_INVALID");

    const metadataOnly: MajiroSaveSnapshot = {
      format: "majiro-save-files",
      version: 1,
      scope,
      files: [
        {path: "majiro_readmark.mss", data: toBase64(sys)},
        {path: "majiro_system.mss", data: toBase64(sys)},
      ],
    };
    expect(() => encodeMajiroSave(metadataOnly, scope)).toThrow("MAJIRO_NO_SAVE");
  });
});
