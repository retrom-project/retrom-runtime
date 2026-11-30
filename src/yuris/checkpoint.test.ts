import {expect, it} from "vitest";
import {decodeYurisSave, encodeYurisSave, type YurisSnapshot} from "./checkpoint.js";

const identity = "a".repeat(64);
const snapshot = (): YurisSnapshot => ({
  format: "yuris-save-files",
  version: 1,
  scope: identity,
  files: [
    {path: "save/config.sd", data: btoa("c".repeat(128))},
    {path: "save/save001.sd", data: btoa("p".repeat(128))},
  ],
});

it("round-trips bounded native save files without adapter compression", () => {
  const encoded = encodeYurisSave(snapshot(), identity);
  expect(encoded[0]).toBe(123);
  expect(decodeYurisSave(encoded, identity)).toEqual(snapshot());
});

it("accepts save, qsave, asave and schs slots while rejecting settings-only files", () => {
  for (const name of ["save/save001.sd", "save/qsave01.sd", "save/asave01.sd", "save/schs01.sd"]) {
    const value = {...snapshot(), files: [{path: name, data: btoa("p".repeat(128))}]};
    expect(decodeYurisSave(encodeYurisSave(value, identity), identity)).toEqual(value);
  }
  for (const name of ["save/config.sd", "save/global.sd", "save/kidoku.sd", "save/tojump.sd"]) {
    const value = {...snapshot(), files: [{path: name, data: btoa("p".repeat(128))}]};
    expect(() => encodeYurisSave(value, identity)).toThrow("YURIS_NO_SAVE");
  }
});

it.each([64, 65, 66, 67])("uses the decoded slot length at the native %i-byte boundary", size => {
  const value = {...snapshot(), files: [{path: "save/save001.sd", data: btoa("p".repeat(size))}]};
  if (size === 64) {expect(() => encodeYurisSave(value, identity)).toThrow("YURIS_NO_SAVE");}
  else {expect(decodeYurisSave(encodeYurisSave(value, identity), identity)).toEqual(value);}
});

it("rejects foreign identities, malformed input and duplicate or traversing paths", () => {
  const bytes = encodeYurisSave(snapshot(), identity);
  expect(() => decodeYurisSave(bytes, "other")).toThrow("YURIS_CHECKPOINT_INVALID");
  expect(() => decodeYurisSave(new Uint8Array([0xff]), identity)).toThrow("YURIS_CHECKPOINT_INVALID");
  for (const files of [
    [{path: "../save/save001.sd", data: "AA=="}],
    [{path: "save/save001.sd", data: "AA=="}, {path: "save/save001.sd", data: "AA=="}],
    [{path: "save/save001.sd", data: "a*=="}],
  ]) {
    expect(() => encodeYurisSave({...snapshot(), files}, identity)).toThrow("YURIS_CHECKPOINT_INVALID");
  }
});
