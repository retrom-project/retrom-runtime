import {expect, it} from "vitest";
import {
  decodeQlieSave,
  encodeQlieSave,
  isQlieSlotPayload,
  isQlieSlotPayloadBase64,
  qlieSaveFormat,
  qlieSaveMaximum,
  type QlieSaveSnapshot,
} from "./checkpoint.js";

const scope = "a".repeat(64);

function makeEnvelope(signature: string, extraBytes = 32): Uint8Array {
  const bytes = new Uint8Array(12 + signature.length + extraBytes);
  bytes.set([0x4e, 0x4d, 0x32, 0xfd], 0);
  for (let i = 0; i < signature.length; i++) {bytes[12 + i] = signature.charCodeAt(i);}
  return bytes;
}

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

const sample = (): QlieSaveSnapshot => ({
  format: "qlie-save-files",
  version: 1,
  scope,
  files: [
    {path: "gamedata/system/config.txt", data: btoa("FullScreen=0\n")},
    {path: "registry.json", data: btoa('{"keys":{}}')},
    {path: "savedata/save001.dat", data: toBase64(makeEnvelope("IMOSAVE110"))},
    {path: "systemdata.dat", data: btoa("CrySirrorQLIEsd\0system-state")},
  ],
});

it("round-trips QLIE IMOSAVE110 slot and global save snapshots", () => {
  expect(qlieSaveFormat).toBe("qlie-save-files-v1");
  expect(qlieSaveMaximum).toBe(128 * 1024 * 1024);
  const imosave = makeEnvelope("IMOSAVE110");
  expect(isQlieSlotPayload(imosave)).toBe(true);
  expect(isQlieSlotPayloadBase64(toBase64(imosave))).toBe(true);
  expect(isQlieSlotPayload(makeEnvelope("IMOSYSDATA12"))).toBe(false);
  expect(isQlieSlotPayload(new Uint8Array(21))).toBe(false);
  expect(isQlieSlotPayloadBase64("not-valid-base64!!!")).toBe(false);

  const bytes = encodeQlieSave(sample(), scope);
  expect(decodeQlieSave(bytes, scope)).toEqual(sample());
});

it("rejects system/config-only saves without an IMOSAVE110 slot payload", () => {
  expect(() => encodeQlieSave({
    format: "qlie-save-files",
    version: 1,
    scope,
    files: [
      {path: "gamedata/system/config.txt", data: btoa("FullScreen=0\n")},
      {path: "registry.json", data: btoa("{}")},
      {path: "systemdata.dat", data: btoa("CrySirrorQLIEsd\0global-only")},
    ],
  }, scope)).toThrow("QLIE_NO_SAVE");

  expect(() => encodeQlieSave({
    format: "qlie-save-files",
    version: 1,
    scope,
    files: [
      {path: "systemdata.dat", data: toBase64(makeEnvelope("IMOSYSDATA12"))},
    ],
  }, scope)).toThrow("QLIE_NO_SAVE");
});

it("rejects wrong scope, uppercase paths, unsorted entries, and malformed payloads", () => {
  const validBytes = encodeQlieSave(sample(), scope);
  expect(() => decodeQlieSave(validBytes, "b".repeat(64))).toThrow("QLIE_CHECKPOINT_INVALID");
  expect(() => decodeQlieSave(new Uint8Array(), scope)).toThrow("QLIE_CHECKPOINT_INVALID");
  expect(() => decodeQlieSave(new TextEncoder().encode("not-json"), scope)).toThrow("QLIE_CHECKPOINT_INVALID");

  expect(() => encodeQlieSave({
    format: "qlie-save-files",
    version: 1,
    scope,
    files: [{path: "SaveData/save001.dat", data: toBase64(makeEnvelope("IMOSAVE110"))}],
  }, scope)).toThrow("QLIE_CHECKPOINT_INVALID");

  expect(() => encodeQlieSave({
    format: "qlie-save-files",
    version: 1,
    scope,
    files: [
      {path: "systemdata.dat", data: btoa("CrySirrorQLIEsd\0")},
      {path: "savedata/save001.dat", data: toBase64(makeEnvelope("IMOSAVE110"))},
    ],
  }, scope)).toThrow("QLIE_CHECKPOINT_INVALID");
});
