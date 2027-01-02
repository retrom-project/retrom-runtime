// @vitest-environment node
import {expect, it} from "vitest";
import {decodeStoredCheckpoint, encodeStoredCheckpoint} from "../provider/checkpoint-storage.js";
import {
  decodeNexasSave,
  encodeNexasSave,
  nexasSaveFormat,
  nexasSaveMaximum,
  type NexasSaveSnapshot,
} from "./checkpoint.js";

const identity = "a".repeat(64);
const storageFormat = `${nexasSaveFormat}-storage-v1`;

const slotSnapshot = (): NexasSaveSnapshot => ({
  format: "nexas-save-files",
  version: 1,
  scope: identity,
  files: [
    {path: "global/global.json", data: btoa(JSON.stringify({readLines: [1, 2, 3]}))},
    {path: "global/save100.json", data: btoa(JSON.stringify({auto: true}))},
    {path: "global/settings.json", data: btoa(JSON.stringify({bgmVolume: 80}))},
    {path: "slots/quick.json", data: btoa(JSON.stringify({script: "001.bin", pc: 42}))},
    {path: "slots/save01.json", data: btoa(JSON.stringify({script: "002.bin", pc: 108}))},
    {path: "slots/save01.png", data: btoa("\x89PNG\r\n\x1a\n" + "t".repeat(120))},
  ],
});

const largeSnapshot = (): NexasSaveSnapshot => ({
  format: "nexas-save-files",
  version: 1,
  scope: identity,
  files: [
    {path: "global/global.json", data: btoa("g".repeat(16 * 1024))},
    {path: "slots/save01.json", data: btoa("s".repeat(64 * 1024))},
    {path: "slots/save01.png", data: btoa("p".repeat(128 * 1024))},
  ],
});

it("round-trips small and large NeXAS snapshots cleanly through one public Provider gzip layer", async () => {
  for (const snapshot of [slotSnapshot(), largeSnapshot()]) {
    const raw = encodeNexasSave(snapshot, identity);
    // Adapter output stays raw JSON without inner gzip compression.
    expect(raw[0]).toBe(123);
    expect(decodeNexasSave(raw, identity)).toEqual(snapshot);

    // Public Provider storage adds exactly one gzip member (0x1f, 0x8b).
    const stored = await encodeStoredCheckpoint(raw, storageFormat, nexasSaveMaximum);
    expect(stored[0]).toBe(0x1f);
    expect(stored[1]).toBe(0x8b);
    const restoredRaw = await decodeStoredCheckpoint(stored, storageFormat, nexasSaveMaximum);
    expect(new Uint8Array(restoredRaw)).toEqual(new Uint8Array(raw));
    expect(decodeNexasSave(restoredRaw, identity)).toEqual(snapshot);
  }
});

it("rejects global-only autosaves/settings and zero-byte slot snapshots with NEXAS_NO_SAVE", () => {
  for (const files of [
    [{path: "global/global.json", data: btoa("{}")}],
    [{path: "global/save100.json", data: btoa("{}")}, {path: "global/settings.json", data: btoa("{}")}],
    [{path: "slots/save01.json", data: ""}],
  ]) {
    expect(() => encodeNexasSave({...slotSnapshot(), files}, identity)).toThrow("NEXAS_NO_SAVE");
  }
});

it("rejects corrupt payloads, oversize payloads, cancelled storage transforms, foreign scope, and invalid paths", async () => {
  const bytes = encodeNexasSave(slotSnapshot(), identity);
  expect(() => decodeNexasSave(bytes, "b".repeat(64))).toThrow("NEXAS_CHECKPOINT_INVALID");
  expect(() => decodeNexasSave(new Uint8Array([0x1f, 0x8b, 0x08]), identity)).toThrow("NEXAS_CHECKPOINT_INVALID");
  expect(() => decodeNexasSave(new TextEncoder().encode("{\"format\":\"wrong\"}"), identity)).toThrow("NEXAS_CHECKPOINT_INVALID");

  // Oversize check on public storage boundary and cancellation via AbortSignal.
  await expect(encodeStoredCheckpoint(bytes, storageFormat, 16)).rejects.toThrow("PLAYER_RUNTIME_CONTRACT_INVALID");
  const aborted = new AbortController();
  aborted.abort();
  await expect(encodeStoredCheckpoint(bytes, storageFormat, nexasSaveMaximum, aborted.signal)).rejects.toThrow();

  // Duplicate relative path across global/ and slots/ fails on both encode and decode.
  const duplicate: NexasSaveSnapshot = {
    format: "nexas-save-files",
    version: 1,
    scope: identity,
    files: [
      {path: "global/save01.json", data: btoa("{\"a\":1}")},
      {path: "slots/save01.json", data: btoa("{\"b\":2}")},
    ],
  };
  expect(() => encodeNexasSave(duplicate, identity)).toThrow("NEXAS_CHECKPOINT_INVALID");
  expect(() => decodeNexasSave(new TextEncoder().encode(JSON.stringify(duplicate)), identity))
    .toThrow("NEXAS_CHECKPOINT_INVALID");

  for (const files of [
    [{path: "save01.json", data: btoa("{}")}],
    [{path: "misc/save01.json", data: btoa("{}")}],
    [{path: "slots/SAVE01.JSON", data: btoa("{}")}],
    [{path: "slots/../save01.json", data: btoa("{}")}],
    [{path: "slots/save01.json", data: btoa("{}")}, {path: "slots/save01.json", data: btoa("{}")}],
    [{path: "slots/save02.json", data: btoa("{}")}, {path: "slots/save01.json", data: btoa("{}")}],
    [{path: "slots/save01.json", data: "not*base64=="}],
  ]) {
    expect(() => encodeNexasSave({...slotSnapshot(), files}, identity)).toThrow("NEXAS_CHECKPOINT_INVALID");
  }
});
