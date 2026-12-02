import {expect, it} from "vitest";
import {decodeSystemNnnSave, encodeSystemNnnSave, type SystemNnnSnapshot} from "./checkpoint.js";

const identity = "a".repeat(64);
const snapshot = (): SystemNnnSnapshot => ({
  format: "systemnnn-save-files",
  version: 1,
  scope: identity,
  files: [
    {path: "data001.sav", data: btoa("p".repeat(128))},
    {path: "progress.json", data: btoa("{\"read\":[]}")},
  ],
});

it("round-trips bounded native save files without adapter compression", () => {
  const encoded = encodeSystemNnnSave(snapshot(), identity);
  expect(encoded[0]).toBe(123);
  expect(decodeSystemNnnSave(encoded, identity)).toEqual(snapshot());
});

it("accepts data, tdata and quick save slots while rejecting settings/progress-only files", () => {
  for (const name of ["data001.sav", "tdata001.sav", "quick.sav"]) {
    const value = {...snapshot(), files: [{path: name, data: btoa("p".repeat(128))}]};
    expect(decodeSystemNnnSave(encodeSystemNnnSave(value, identity), identity)).toEqual(value);
  }
  for (const name of ["progress.json", "settings.json", "sysfile.sav"]) {
    const value = {...snapshot(), files: [{path: name, data: btoa("p".repeat(128))}]};
    expect(() => encodeSystemNnnSave(value, identity)).toThrow("SYSTEMNNN_NO_SAVE");
  }
});

it.each([32, 33, 34, 35])("uses the decoded slot length at the native %i-byte boundary", size => {
  const value = {...snapshot(), files: [{path: "data001.sav", data: btoa("p".repeat(size))}]};
  if (size === 32) {expect(() => encodeSystemNnnSave(value, identity)).toThrow("SYSTEMNNN_NO_SAVE");}
  else {expect(decodeSystemNnnSave(encodeSystemNnnSave(value, identity), identity)).toEqual(value);}
});

it("rejects foreign identities, malformed input and duplicate or traversing paths", () => {
  const bytes = encodeSystemNnnSave(snapshot(), identity);
  expect(() => decodeSystemNnnSave(bytes, "other")).toThrow("SYSTEMNNN_CHECKPOINT_INVALID");
  expect(() => decodeSystemNnnSave(new Uint8Array([0xff]), identity)).toThrow("SYSTEMNNN_CHECKPOINT_INVALID");
  for (const files of [
    [{path: "../data001.sav", data: "AA=="}],
    [{path: "data001.sav", data: "AA=="}, {path: "data001.sav", data: "AA=="}],
    [{path: "data001.sav", data: "a*=="}],
  ]) {
    expect(() => encodeSystemNnnSave({...snapshot(), files}, identity)).toThrow("SYSTEMNNN_CHECKPOINT_INVALID");
  }
});
