import {expect, it} from "vitest";
import {decodeXsystem4Save, encodeXsystem4Save, type Xsystem4Snapshot} from "./checkpoint.js";

const identity = "a".repeat(64);
const snapshot = (): Xsystem4Snapshot => ({
  format: "xsystem4-save-files",
  version: 1,
  scope: identity,
  files: [
    {path: "msgskip.asd", data: btoa("m".repeat(128))},
    {path: "save001.rsm", data: btoa("p".repeat(128))},
  ],
});

it("round-trips bounded native save files without adapter compression", () => {
  const encoded = encodeXsystem4Save(snapshot(), identity);
  expect(encoded[0]).toBe(123);
  expect(decodeXsystem4Save(encoded, identity)).toEqual(snapshot());
});

it("accepts standard and quick save slots while rejecting system-only files", () => {
  for (const name of ["save001.rsm", "qsave.asd", "savedata/save01.asd", "戦国ランス_001.asd"]) {
    const value = {...snapshot(), files: [{path: name, data: btoa("p".repeat(64))}]};
    expect(decodeXsystem4Save(encodeXsystem4Save(value, identity), identity)).toEqual(value);
  }
  for (const name of ["msgskip.asd", "msgskipflag.sav", "key0104.dat", "戦国ランス_sys.asd", "system.asd", "config.dat"]) {
    const value = {...snapshot(), files: [{path: name, data: btoa("p".repeat(128))}]};
    expect(() => encodeXsystem4Save(value, identity)).toThrow("XSYSTEM4_NO_SAVE");
  }
});

it("rejects foreign identities, uppercase paths, traversal, and duplicate paths", () => {
  const bytes = encodeXsystem4Save(snapshot(), identity);
  expect(() => decodeXsystem4Save(bytes, "other")).toThrow("XSYSTEM4_CHECKPOINT_INVALID");
  expect(() => decodeXsystem4Save(new Uint8Array([0xff]), identity)).toThrow("XSYSTEM4_CHECKPOINT_INVALID");
  for (const files of [
    [{path: "Save001.rsm", data: "AA=="}],
    [{path: "../save001.rsm", data: "AA=="}],
    [{path: "save001.rsm", data: "AA=="}, {path: "save001.rsm", data: "AA=="}],
    [{path: "save001.rsm", data: "a*=="}],
  ]) {
    expect(() => encodeXsystem4Save({...snapshot(), files}, identity)).toThrow("XSYSTEM4_CHECKPOINT_INVALID");
  }
});
