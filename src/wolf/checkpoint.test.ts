import {expect, it} from "vitest";
import {gunzipSync} from "fflate";
import {decodeStoredCheckpoint, encodeStoredCheckpoint} from "../provider/checkpoint-storage.js";
import {
  decodeWolfSave,
  encodeWolfSave,
  isWolfProgressPath,
  wolfSaveFormat,
  type WolfSnapshot,
} from "./checkpoint.js";

const identity = "a".repeat(64);
const storageFormat = `${wolfSaveFormat}-storage-v1`;

const progressSnapshot = (): WolfSnapshot => ({
  format: "wolf-save-files",
  version: 1,
  scope: identity,
  files: [
    {path: "save/commondata.sav", data: btoa("settings-v1")},
    {path: "save/savedata01.sav", data: btoa("WLFWEB01-slot1-payload")},
    {path: "save/savedata02.sav", data: btoa("WLFWEB01-slot2-payload")},
  ],
});

const smallSnapshot = (): WolfSnapshot => ({
  format: "wolf-save-files",
  version: 1,
  scope: identity,
  files: [{path: "save/savedata01.sav", data: btoa("x")}],
});

it("round-trips numbered, slot-0, custom .sav, localized dirs, WLFWEB01 system snapshots, and .dat saves without adapter gzip", () => {
  const wolfSystemBlob = btoa(`WLFWEB01${"s".repeat(64)}`);
  const variants: WolfSnapshot[] = [
    smallSnapshot(),
    progressSnapshot(),
    {format: "wolf-save-files", version: 1, scope: identity, files: [{path: "save/savedata", data: btoa("slot0")}]},
    {format: "wolf-save-files", version: 1, scope: identity, files: [{path: "save/savedata00.sav", data: btoa("slot00")}]},
    {format: "wolf-save-files", version: 1, scope: identity, files: [{path: "save/savedata98.sav", data: btoa("slot98")}]},
    {
      format: "wolf-save-files",
      version: 1,
      scope: identity,
      files: [
        {path: "save/opption.sav", data: btoa("misspelled-options")},
        {path: "save/quicksave.sav", data: btoa("quick-progress")},
        {path: "save/savedata99.sav", data: btoa("global-slot99")},
      ],
    },
    {format: "wolf-save-files", version: 1, scope: identity, files: [{path: "save/custom_slot.sav", data: btoa("custom")}]},
    {format: "wolf-save-files", version: 1, scope: identity, files: [{path: "save/slot01.save", data: btoa("dot-save")}]},
    {format: "wolf-save-files", version: 1, scope: identity, files: [{path: "save_cn/savedata01.sav", data: btoa("cn-slot")}]},
    {format: "wolf-save-files", version: 1, scope: identity, files: [{path: "save/system.sav", data: wolfSystemBlob}]},
    {format: "wolf-save-files", version: 1, scope: identity, files: [{path: "save/systemdata.sav", data: wolfSystemBlob}]},
    {format: "wolf-save-files", version: 1, scope: identity, files: [{path: "save/commondata.sav", data: wolfSystemBlob}]},
    {format: "wolf-save-files", version: 1, scope: identity, files: [{path: "save/save01.dat", data: btoa("dat-slot")}]},
    {format: "wolf-save-files", version: 1, scope: identity, files: [{path: "save/qsave0.dat", data: btoa("qsave")}]},
    {format: "wolf-save-files", version: 1, scope: identity, files: [{path: "save/quick1.dat", data: btoa("quick")}]},
    {format: "wolf-save-files", version: 1, scope: identity, files: [{path: "save/auto0.dat", data: btoa("auto")}]},
  ];
  for (const value of variants) {
    const encoded = encodeWolfSave(value, identity);
    expect(encoded[0]).toBe(123);
    expect(decodeWolfSave(encoded, identity)).toEqual(value);
  }
});

it("applies exactly one public gzip layer at the storage boundary and enforces corruption, bounds, and abort", async () => {
  for (const snapshot of [smallSnapshot(), progressSnapshot()]) {
    const raw = encodeWolfSave(snapshot, identity);
    const stored = await encodeStoredCheckpoint(raw, storageFormat, 1024 * 1024);
    expect(stored[0]).toBe(0x1f);
    expect(stored[1]).toBe(0x8b);
    const unpacked = gunzipSync(stored);
    expect(unpacked[0]).toBe(123);
    expect(Array.from(unpacked)).toEqual(Array.from(raw));

    const decoded = await decodeStoredCheckpoint(stored, storageFormat, 1024 * 1024);
    expect(decodeWolfSave(decoded, identity)).toEqual(snapshot);
  }

  // Corrupt or truncated gzip fails closed.
  const raw = encodeWolfSave(progressSnapshot(), identity);
  const stored = await encodeStoredCheckpoint(raw, storageFormat, 1024 * 1024);
  await expect(decodeStoredCheckpoint(stored.subarray(0, stored.length - 4), storageFormat, 1024 * 1024))
    .rejects.toThrow();
  await expect(decodeStoredCheckpoint(new Uint8Array([0x1f, 0x8b, 0x08, 0xff]), storageFormat, 1024 * 1024))
    .rejects.toThrow();
  await expect(decodeStoredCheckpoint(raw, storageFormat, 1024 * 1024)).rejects.toThrow();

  // Streaming size cap rejects expanded payloads exceeding maxBytes.
  await expect(decodeStoredCheckpoint(stored, storageFormat, raw.byteLength - 1))
    .rejects.toThrow();

  // Aborted signals fail cleanly without returning partial output.
  const controller = new AbortController();
  controller.abort();
  await expect(encodeStoredCheckpoint(raw, storageFormat, 1024 * 1024, controller.signal))
    .rejects.toMatchObject({name: "AbortError"});
  await expect(decodeStoredCheckpoint(stored, storageFormat, 1024 * 1024, controller.signal))
    .rejects.toMatchObject({name: "AbortError"});
});

it("rejects settings-only and zero-byte snapshots with WOLF_NO_SAVE", () => {
  for (const path of [
    "save/commondata.sav",
    "save/game.ini",
    "save/config.ini",
    "save/config.dat",
    "save/config.sav",
    "save/system.dat",
    "save/system.sav",
    "save/systemdata.sav",
    "save/sys.dat",
    "save/sys.sav",
    "save/settings.dat",
    "save/settings.sav",
    "save/options.dat",
    "save/options.sav",
    "save/option.dat",
    "save/option.sav",
    "save/optiondata.sav",
    "save/opption.sav",
    "save/opption.dat",
    "save/option.save",
    "save/ver.save",
    "save/savedata99.sav",
    "save/global.sav",
    "save/readme.txt",
    "save/save.dat",
  ]) {
    expect(isWolfProgressPath(path, 16), path).toBe(false);
    expect(() => encodeWolfSave({...progressSnapshot(), files: [{path, data: btoa("cfg")}]}, identity))
      .toThrow("WOLF_NO_SAVE");
  }
  expect(() => encodeWolfSave({...progressSnapshot(), files: [{path: "save/savedata01.sav", data: ""}]}, identity))
    .toThrow("WOLF_NO_SAVE");
  // Non-WLFWEB01 or undersized system snapshots and settings/global .sav with WLFWEB01 magic stay rejected.
  expect(() => encodeWolfSave({...progressSnapshot(), files: [{path: "save/system.sav", data: btoa("WLFWEB01short")}]}, identity))
    .toThrow("WOLF_NO_SAVE");
  expect(() => encodeWolfSave({...progressSnapshot(), files: [{path: "save/system.sav", data: btoa("NOTWOLF1" + "x".repeat(64))}]}, identity))
    .toThrow("WOLF_NO_SAVE");
  expect(() => encodeWolfSave({...progressSnapshot(), files: [{path: "save/config.sav", data: btoa("WLFWEB01" + "x".repeat(64))}]}, identity))
    .toThrow("WOLF_NO_SAVE");
  expect(() => encodeWolfSave({...progressSnapshot(), files: [{path: "save/opption.sav", data: btoa("WLFWEB01" + "x".repeat(64))}]}, identity))
    .toThrow("WOLF_NO_SAVE");
  expect(() => encodeWolfSave({...progressSnapshot(), files: [{path: "save/savedata99.sav", data: btoa("WLFWEB01" + "x".repeat(64))}]}, identity))
    .toThrow("WOLF_NO_SAVE");
});

it("rejects protected BasicData/.project paths, foreign scope, bad base64 padding, and corrupt payloads", () => {
  const bytes = encodeWolfSave(progressSnapshot(), identity);
  expect(() => decodeWolfSave(bytes, "b".repeat(64))).toThrow("WOLF_CHECKPOINT_INVALID");
  expect(() => decodeWolfSave(new Uint8Array(), identity)).toThrow("WOLF_CHECKPOINT_INVALID");
  expect(() => decodeWolfSave(new Uint8Array([0xff, 0xfe]), identity)).toThrow("WOLF_CHECKPOINT_INVALID");

  for (const files of [
    [{path: "basicdata/game.dat", data: btoa("data")}],
    [{path: "basicdata/.dat", data: btoa("data")}],
    [{path: "data/basicdata/.dat", data: btoa("data")}],
    [{path: "data/basicdata/sysdatabase.dat", data: btoa("data")}],
    [{path: ".project", data: btoa("data")}],
    [{path: "save/.project", data: btoa("data")}],
    [{path: "save/database.project", data: btoa("data")}],
    [{path: "save/SaveData01.sav", data: btoa("data")}],
    [{path: "save/../savedata01.sav", data: btoa("data")}],
    [{path: "save/savedata01.sav", data: null}],
    [{path: "save/savedata01.sav", data: "AB=="}],
    [{path: "save/savedata01.sav", data: "AAB="}],
    [{path: "save/savedata01.sav", data: "a*=="}],
    [
      {path: "save/savedata02.sav", data: btoa("two")},
      {path: "save/savedata01.sav", data: btoa("one")},
    ],
  ]) {
    expect(() => encodeWolfSave({...progressSnapshot(), files}, identity)).toThrow("WOLF_CHECKPOINT_INVALID");
    const raw = new TextEncoder().encode(JSON.stringify({...progressSnapshot(), files}));
    expect(() => decodeWolfSave(raw, identity)).toThrow("WOLF_CHECKPOINT_INVALID");
  }
});
