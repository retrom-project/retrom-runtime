import {expect, it} from "vitest";
import {
  decodeN2SystemSave,
  encodeN2SystemSave,
  isN2SystemSlotEntry,
  isN2SystemSlotPath,
  isN2SystemSlotPayload,
  n2systemSaveFormat,
  n2systemSaveMaximum,
  parseN2SystemSlotPath,
  type N2SystemSaveSnapshot,
} from "./checkpoint.js";

const scope = "a".repeat(64);

const toBase64 = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) {binary += String.fromCharCode(byte);}
  return btoa(binary);
};

const makeSlotJson = (slot: number, extra: Record<string, unknown> = {}) =>
  JSON.stringify({format: "n2system-slot", schema: 1, slot, entry: "0_boot.nss", title: "装甲恶鬼村正", ...extra});

const sample = (): N2SystemSaveSnapshot => ({
  format: "n2system-save-files",
  version: 1,
  scope,
  files: [
    {path: "0001/thum.npf", data: toBase64("NPSFthumb")},
    {path: "aux/config.txt", data: toBase64("volume=80\n")},
    {path: "common/val.npf", data: toBase64("NPSF\x01\x00\x00\x00payload")},
    {path: "n2system-v1/common.json", data: toBase64(JSON.stringify({schema: 1, flags: {}, read: {}}))},
    {path: "n2system-v1/slots/0001.json", data: toBase64(makeSlotJson(1))},
    {path: "n2system-v1/slots/9999.json", data: toBase64(makeSlotJson(9999))},
  ],
});

it("validates N2System numbered slot paths and JSON payloads strictly", () => {
  expect(n2systemSaveFormat).toBe("n2system-save-files-v1");
  expect(n2systemSaveMaximum).toBe(128 * 1024 * 1024);

  expect(parseN2SystemSlotPath("n2system-v1/slots/0001.json")).toBe(1);
  expect(parseN2SystemSlotPath("n2system-v1/slots/0042.json")).toBe(42);
  expect(parseN2SystemSlotPath("n2system-v1/slots/9998.json")).toBe(9998);
  expect(isN2SystemSlotPath("n2system-v1/slots/0001.json")).toBe(true);
  expect(isN2SystemSlotPath("n2system-v1/slots/9998.json")).toBe(true);

  for (const nonSlot of [
    "n2system-v1/slots/0000.json",
    "n2system-v1/slots/9999.json",
    "n2system-v1/slots/10000.json",
    "n2system-v1/slots/1.json",
    "n2system-v1/slots/0001.JSON",
    "n2system-v1/common.json",
    "common/val.npf",
    "0001/thum.npf",
    "slots/0001.json",
  ]) {
    expect(parseN2SystemSlotPath(nonSlot), nonSlot).toBeNull();
    expect(isN2SystemSlotPath(nonSlot), nonSlot).toBe(false);
  }

  const slot1Bytes = new TextEncoder().encode(`  ${makeSlotJson(1)}`);
  expect(isN2SystemSlotPayload(slot1Bytes, 1)).toBe(true);
  expect(isN2SystemSlotPayload(slot1Bytes, 2)).toBe(false);
  expect(isN2SystemSlotPayload(new TextEncoder().encode(JSON.stringify({format: "other", schema: 1, slot: 1})))).toBe(false);
  expect(isN2SystemSlotPayload(new TextEncoder().encode(JSON.stringify({format: "n2system-slot", schema: 2, slot: 1})))).toBe(false);
  expect(isN2SystemSlotPayload(new TextEncoder().encode(JSON.stringify({format: "n2system-slot", schema: 1, slot: 0})))).toBe(false);
  expect(isN2SystemSlotPayload(new TextEncoder().encode(JSON.stringify({format: "n2system-slot", schema: 1, slot: 9999})))).toBe(false);
  expect(isN2SystemSlotPayload(new TextEncoder().encode(JSON.stringify({format: "n2system-slot", schema: 1, slot: 9998})), 9998)).toBe(true);
  expect(isN2SystemSlotPayload(new TextEncoder().encode("{}"))).toBe(false);
  expect(isN2SystemSlotPayload(new TextEncoder().encode("[1,2,3,4,5,6,7,8,9,10,11,12]"))).toBe(false);
  expect(isN2SystemSlotPayload(new Uint8Array([0x7b, 0xff, 0xfe, ...new Array(30).fill(0x20)]))).toBe(false);

  const encoded = toBase64(makeSlotJson(7));
  const encodedBytes = new TextEncoder().encode(makeSlotJson(7)).byteLength;
  expect(isN2SystemSlotEntry("n2system-v1/slots/0007.json", encodedBytes, encoded)).toBe(true);
  expect(isN2SystemSlotEntry("n2system-v1/slots/0008.json", encodedBytes, encoded)).toBe(false);
  expect(isN2SystemSlotEntry("n2system-v1/slots/0007.json", encodedBytes, "not-valid-base64!!!")).toBe(false);

  const bytes = encodeN2SystemSave(sample(), scope);
  expect(decodeN2SystemSave(bytes, scope)).toEqual(sample());
});

it("never counts common.json, common/val.npf, thum.npf, slot 0000, slot 9999, or bogus slot JSON as progress saves", () => {
  expect(() => encodeN2SystemSave({
    format: "n2system-save-files",
    version: 1,
    scope,
    files: [
      {path: "0001/thum.npf", data: toBase64("NPSFthumb")},
      {path: "aux/config.txt", data: toBase64("volume=80\n")},
      {path: "common/val.npf", data: toBase64("NPSF\x01\x00\x00\x00global")},
      {path: "n2system-v1/common.json", data: toBase64(JSON.stringify({schema: 1, flags: {"#seen": 1}, read: {}}))},
      {path: "n2system-v1/slots/9999.json", data: toBase64(makeSlotJson(9999))},
    ],
  }, scope)).toThrow("N2SYSTEM_NO_SAVE");

  expect(() => encodeN2SystemSave({
    format: "n2system-save-files",
    version: 1,
    scope,
    files: [
      {path: "n2system-v1/slots/0000.json", data: toBase64(makeSlotJson(0))},
    ],
  }, scope)).toThrow("N2SYSTEM_NO_SAVE");

  expect(() => encodeN2SystemSave({
    format: "n2system-save-files",
    version: 1,
    scope,
    files: [
      {path: "n2system-v1/slots/0001.json", data: toBase64(makeSlotJson(2))},
    ],
  }, scope)).toThrow("N2SYSTEM_NO_SAVE");

  expect(() => encodeN2SystemSave({
    format: "n2system-save-files",
    version: 1,
    scope,
    files: [
      {path: "n2system-v1/slots/0001.json", data: toBase64('{"format":"not-a-slot","schema":1,"slot":1}')},
    ],
  }, scope)).toThrow("N2SYSTEM_NO_SAVE");
});

it("rejects wrong scope, uppercase paths, unsorted entries, and malformed payloads", () => {
  const validBytes = encodeN2SystemSave(sample(), scope);
  expect(() => decodeN2SystemSave(validBytes, "b".repeat(64))).toThrow("N2SYSTEM_CHECKPOINT_INVALID");
  expect(() => decodeN2SystemSave(new Uint8Array(), scope)).toThrow("N2SYSTEM_CHECKPOINT_INVALID");
  expect(() => decodeN2SystemSave(new TextEncoder().encode("not-json"), scope)).toThrow("N2SYSTEM_CHECKPOINT_INVALID");

  expect(() => encodeN2SystemSave({
    format: "n2system-save-files",
    version: 1,
    scope,
    files: [{path: "N2System-v1/slots/0001.json", data: toBase64(makeSlotJson(1))}],
  }, scope)).toThrow("N2SYSTEM_CHECKPOINT_INVALID");

  expect(() => encodeN2SystemSave({
    format: "n2system-save-files",
    version: 1,
    scope,
    files: [
      {path: "n2system-v1/slots/0001.json", data: toBase64(makeSlotJson(1))},
      {path: "n2system-v1/common.json", data: toBase64("{}")},
    ],
  }, scope)).toThrow("N2SYSTEM_CHECKPOINT_INVALID");
});
