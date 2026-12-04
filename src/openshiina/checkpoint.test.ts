import {expect, it} from "vitest";
import {decodeOpenShiinaSave, encodeOpenShiinaSave, type OpenShiinaSnapshot} from "./checkpoint.js";

const identity = "a".repeat(64);
const perSlotSnapshot = (): OpenShiinaSnapshot => ({
  format: "openshiina-save-files",
  version: 1,
  scope: identity,
  files: [
    {path: "global/sys.bin", data: btoa("g".repeat(128))},
    {path: "slots/slot000.bin", data: btoa("p".repeat(128))},
    {path: "slots/slot001.bin", data: btoa("q".repeat(128))},
  ],
});

const monolithicSnapshot = (): OpenShiinaSnapshot => ({
  format: "openshiina-save-files",
  version: 1,
  scope: identity,
  files: [
    {path: "slots/savedata/game_save.bin", data: btoa("m".repeat(256))},
  ],
});

it("round-trips both per-slot and monolithic save snapshots without adapter compression", () => {
  for (const value of [perSlotSnapshot(), monolithicSnapshot()]) {
    const encoded = encodeOpenShiinaSave(value, identity);
    expect(encoded[0]).toBe(123);
    expect(decodeOpenShiinaSave(encoded, identity)).toEqual(value);
  }
});

it("rejects global-only and zero-byte slot snapshots with OPENSHIINA_NO_SAVE", () => {
  for (const files of [
    [{path: "global/sys.bin", data: btoa("g".repeat(128))}],
    [{path: "global/savedata/game_save.bin", data: btoa("c".repeat(256))}],
    [{path: "slots/slot000.bin", data: ""}],
  ]) {
    expect(() => encodeOpenShiinaSave({...perSlotSnapshot(), files}, identity)).toThrow("OPENSHIINA_NO_SAVE");
  }
});

it("rejects duplicate logical paths across slots and global, unknown namespaces, foreign scope, and bad paths", () => {
  const bytes = encodeOpenShiinaSave(perSlotSnapshot(), identity);
  expect(() => decodeOpenShiinaSave(bytes, "b".repeat(64))).toThrow("OPENSHIINA_CHECKPOINT_INVALID");
  expect(() => decodeOpenShiinaSave(new Uint8Array([0xff]), identity)).toThrow("OPENSHIINA_CHECKPOINT_INVALID");

  // Duplicate monolithic path across global/ and slots/ must fail on both encode and decode.
  const duplicate: OpenShiinaSnapshot = {
    format: "openshiina-save-files",
    version: 1,
    scope: identity,
    files: [
      {path: "global/savedata/game_save.bin", data: btoa("a".repeat(64))},
      {path: "slots/savedata/game_save.bin", data: btoa("b".repeat(64))},
    ],
  };
  expect(() => encodeOpenShiinaSave(duplicate, identity)).toThrow("OPENSHIINA_CHECKPOINT_INVALID");
  const rawDuplicate = new TextEncoder().encode(JSON.stringify(duplicate));
  expect(() => decodeOpenShiinaSave(rawDuplicate, identity)).toThrow("OPENSHIINA_CHECKPOINT_INVALID");

  for (const files of [
    [{path: "save000.bin", data: btoa("p".repeat(64))}],
    [{path: "other/save000.bin", data: btoa("p".repeat(64))}],
    [{path: "slots/SAVE000.BIN", data: btoa("p".repeat(64))}],
    [{path: "slots/../save000.bin", data: btoa("p".repeat(64))}],
    [{path: "slots/s00.bin", data: btoa("p".repeat(64))}, {path: "slots/s00.bin", data: btoa("q".repeat(64))}],
    [{path: "slots/s00.bin", data: "a*=="}],
  ]) {
    expect(() => encodeOpenShiinaSave({...perSlotSnapshot(), files}, identity)).toThrow("OPENSHIINA_CHECKPOINT_INVALID");
  }
});
