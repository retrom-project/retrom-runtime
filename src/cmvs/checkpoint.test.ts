import {expect, it} from "vitest";
import {cmvsSaveFormat, decodeCmvsSave, encodeCmvsSave, type CmvsSnapshot} from "./checkpoint.js";

const identity = "a".repeat(64);
const bytesWithHeader = (header: string, total = 128) => {
  const bytes = new Uint8Array(total);
  for (let i = 0; i < header.length; i++) {bytes[i] = header.charCodeAt(i);}
  return btoa(String.fromCharCode(...bytes));
};

const snapshot = (): CmvsSnapshot => ({
  format: "cmvs-save-files",
  version: 1,
  scope: identity,
  files: [
    {path: "cmvs.cfg", data: btoa("cfg".repeat(32))},
    {path: "save000.dat", data: bytesWithHeader("CSV2")},
    {path: "system.dat", data: bytesWithHeader("CSS1")},
  ],
});

it("round-trips bounded native save files without adapter compression", () => {
  const encoded = encodeCmvsSave(snapshot(), identity);
  expect(cmvsSaveFormat).toBe("cmvs-save-files-v1");
  expect(encoded[0]).toBe(123);
  expect(decodeCmvsSave(encoded, identity)).toEqual(snapshot());
});

it("accepts CMVS CSV2-CSV9 slots (including quick saves) and CVNS CSP1-CSP9 slots while rejecting system-only files", () => {
  for (const file of [
    {path: "save000.dat", data: bytesWithHeader("CSV2")},
    {path: "save001.dat", data: bytesWithHeader("CSV9")},
    {path: "save900.dat", data: bytesWithHeader("CSV2")},
    {path: "save001.dat", data: bytesWithHeader("CSP1")},
    {path: "save099.dat", data: bytesWithHeader("CSP9")},
  ]) {
    const value = {...snapshot(), files: [file]};
    expect(decodeCmvsSave(encodeCmvsSave(value, identity), identity)).toEqual(value);
  }
  for (const file of [
    {path: "system.dat", data: bytesWithHeader("CSS1")},
    {path: "cmvs.cfg", data: btoa("c".repeat(128))},
    {path: "cvns.cfg", data: btoa("c".repeat(128))},
    // CVNS stores system state in save000.dat with CSS0 header; must not count as gameplay progress.
    {path: "save000.dat", data: bytesWithHeader("CSS0")},
  ]) {
    const value = {...snapshot(), files: [file]};
    expect(() => encodeCmvsSave(value, identity)).toThrow("CMVS_NO_SAVE");
  }
});

it.each([63, 64, 65])("uses the decoded slot length at the native %i-byte boundary", size => {
  const value = {...snapshot(), files: [{path: "save000.dat", data: bytesWithHeader("CSV2", size)}]};
  if (size < 64) {expect(() => encodeCmvsSave(value, identity)).toThrow("CMVS_NO_SAVE");}
  else {expect(decodeCmvsSave(encodeCmvsSave(value, identity), identity)).toEqual(value);}
});

it("rejects foreign identities, malformed input and duplicate or traversing paths", () => {
  const bytes = encodeCmvsSave(snapshot(), identity);
  expect(() => decodeCmvsSave(bytes, "other")).toThrow("CMVS_CHECKPOINT_INVALID");
  expect(() => decodeCmvsSave(new Uint8Array([0xff]), identity)).toThrow("CMVS_CHECKPOINT_INVALID");
  for (const files of [
    [{path: "../save000.dat", data: bytesWithHeader("CSV2")}],
    [{path: "save000.dat", data: bytesWithHeader("CSV2")}, {path: "save000.dat", data: bytesWithHeader("CSV2")}],
    [{path: "save000.dat", data: "a*=="}],
  ]) {
    expect(() => encodeCmvsSave({...snapshot(), files}, identity)).toThrow("CMVS_CHECKPOINT_INVALID");
  }
});
