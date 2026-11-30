import {expect, it} from "vitest";
import {decodeArtemisSave, encodeArtemisSave, type ArtemisSnapshot} from "./checkpoint.js";

const identity = "a".repeat(64);
const snapshot = (): ArtemisSnapshot => ({
  format: "artemis-save-files",
  version: 1,
  scope: identity,
  files: [
    {path: "aread.dat", data: btoa("r".repeat(16))},
    {path: "save001.dat", data: btoa("p".repeat(128))},
    {path: "save001.png", data: "UE5H"},
    {path: "saveg.dat", data: btoa("g".repeat(16))},
    {path: "system.dat", data: btoa("s".repeat(16))},
  ],
});

it("round-trips native Artemis saves and thumbnails without double compression", () => {
  const encoded = encodeArtemisSave(snapshot(), identity);
  expect(encoded[0]).toBe(123);
  expect(decodeArtemisSave(encoded, identity)).toEqual(snapshot());
});

it("rejects global/system/thumbnail-only files without slot progress", () => {
  const onlyGlobal: ArtemisSnapshot = {
    ...snapshot(),
    files: [
      {path: "aread.dat", data: btoa("r".repeat(16))},
      {path: "save001.png", data: "UE5H"},
      {path: "saveg.dat", data: btoa("g".repeat(16))},
      {path: "system.dat", data: btoa("s".repeat(16))},
    ],
  };
  expect(() => encodeArtemisSave(onlyGlobal, identity)).toThrow("ARTEMIS_NO_SAVE");
});

it("rejects foreign identities, malformed input, and traversing or duplicate paths", () => {
  const bytes = encodeArtemisSave(snapshot(), identity);
  expect(() => decodeArtemisSave(bytes, "other")).toThrow("ARTEMIS_CHECKPOINT_INVALID");
  expect(() => decodeArtemisSave(new Uint8Array([0xff]), identity)).toThrow("ARTEMIS_CHECKPOINT_INVALID");
  for (const files of [
    [{path: "../save001.dat", data: "AA=="}],
    [{path: "save001.dat", data: "AA=="}, {path: "save001.dat", data: "AA=="}],
    [{path: "save001.dat", data: "a*=="}],
  ]) {
    expect(() => encodeArtemisSave({...snapshot(), files}, identity)).toThrow("ARTEMIS_CHECKPOINT_INVALID");
  }
});
