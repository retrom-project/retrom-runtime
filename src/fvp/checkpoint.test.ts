import {expect, it} from "vitest";
import {decodeFvpSave, encodeFvpSave, type FvpSnapshot} from "./checkpoint.js";

const identity = "a".repeat(64);
const snapshot = (): FvpSnapshot => ({
  format: "rfvp-save-files",
  version: 1,
  scope: identity,
  files: [
    {path: "save/rfvp_global.bin", data: btoa("global-state")},
    {path: "save/rfvp_s000.bin", data: btoa("slot-payload")},
  ],
});

it("round-trips bounded native FVP save files without adapter compression", () => {
  const encoded = encodeFvpSave(snapshot(), identity);
  expect(encoded[0]).toBe(123);
  expect(decodeFvpSave(encoded, identity)).toEqual(snapshot());
});

it("accepts standard and quick save slots while rejecting global-only data", () => {
  for (const name of ["save/rfvp_s000.bin", "save/rfvp_s099.bin", "save/s001.bin"]) {
    const value = {...snapshot(), files: [{path: name, data: btoa("slot-data")}]};
    expect(decodeFvpSave(encodeFvpSave(value, identity), identity)).toEqual(value);
  }
  const globalOnly = {...snapshot(), files: [{path: "save/rfvp_global.bin", data: btoa("global")}]};
  expect(() => encodeFvpSave(globalOnly, identity)).toThrow("RFVP_NO_SAVE");
  const emptySlot = {...snapshot(), files: [{path: "save/rfvp_s000.bin", data: ""}]};
  expect(() => encodeFvpSave(emptySlot, identity)).toThrow("RFVP_NO_SAVE");
});

it("rejects foreign identities, malformed input and traversing or duplicate paths", () => {
  const bytes = encodeFvpSave(snapshot(), identity);
  expect(() => decodeFvpSave(bytes, "other")).toThrow("RFVP_CHECKPOINT_INVALID");
  expect(() => decodeFvpSave(new Uint8Array([0xff]), identity)).toThrow("RFVP_CHECKPOINT_INVALID");
  for (const files of [
    [{path: "../save/rfvp_s000.bin", data: "AA=="}],
    [{path: "save/rfvp_s000.bin", data: "AA=="}, {path: "save/rfvp_s000.bin", data: "AA=="}],
    [{path: "save/rfvp_s000.bin", data: "a*=="}],
  ]) {
    expect(() => encodeFvpSave({...snapshot(), files}, identity)).toThrow("RFVP_CHECKPOINT_INVALID");
  }
});
