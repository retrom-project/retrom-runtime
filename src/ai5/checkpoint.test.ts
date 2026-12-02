import {expect, it} from "vitest";
import {decodeAi5Save, encodeAi5Save, type Ai5Snapshot} from "./checkpoint.js";

const identity = "a".repeat(64);
const snapshot = (): Ai5Snapshot => ({
  format: "ai5-save-files",
  version: 1,
  scope: identity,
  files: [
    {path: "flag00", data: btoa("m".repeat(128))},
    {path: "flag01", data: btoa("p".repeat(128))},
  ],
});

it("round-trips bounded native save files without adapter compression", () => {
  const encoded = encodeAi5Save(snapshot(), identity);
  expect(encoded[0]).toBe(123);
  expect(decodeAi5Save(encoded, identity)).toEqual(snapshot());
});

it("accepts FLAG slots and standard save extensions while rejecting tiny or non-save files", () => {
  for (const name of ["flag00", "flag01", "flag8", "flag01.dat", "save01.sav", "slot1.flg"]) {
    const value = {...snapshot(), files: [{path: name, data: btoa("p".repeat(64))}]};
    expect(decodeAi5Save(encodeAi5Save(value, identity), identity)).toEqual(value);
  }
  for (const files of [
    [{path: "flag01", data: btoa("short")}],
    [{path: "config.ini", data: btoa("c".repeat(128))}],
    [{path: "readme.txt", data: btoa("r".repeat(128))}],
  ]) {
    expect(() => encodeAi5Save({...snapshot(), files}, identity)).toThrow("AI5_NO_SAVE");
  }
});

it("rejects foreign identities, uppercase paths, traversal, and duplicate paths", () => {
  const bytes = encodeAi5Save(snapshot(), identity);
  expect(() => decodeAi5Save(bytes, "other")).toThrow("AI5_CHECKPOINT_INVALID");
  expect(() => decodeAi5Save(new Uint8Array([0xff]), identity)).toThrow("AI5_CHECKPOINT_INVALID");
  for (const files of [
    [{path: "FLAG01", data: btoa("p".repeat(64))}],
    [{path: "../flag01", data: btoa("p".repeat(64))}],
    [{path: "flag01", data: btoa("p".repeat(64))}, {path: "flag01", data: btoa("q".repeat(64))}],
    [{path: "flag01", data: "a*=="}],
  ]) {
    expect(() => encodeAi5Save({...snapshot(), files}, identity)).toThrow("AI5_CHECKPOINT_INVALID");
  }
});
