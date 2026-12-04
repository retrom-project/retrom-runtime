import {expect, it} from "vitest";
import {
  decodeLoveSave,
  encodeLoveSave,
  isLoveSavePath,
  loveSaveFormat,
  loveSaveMaxFiles,
  loveSaveMaximum,
  loveSaveRawMaximum,
  type LoveSaveFile,
} from "./checkpoint.js";
import {decodeStoredCheckpoint, encodeStoredCheckpoint} from "../provider/checkpoint-storage.js";

const identity = "a".repeat(64);
const utf8 = (text: string) => Uint8Array.from(new TextEncoder().encode(text));

it("round-trips case-preserved UTF-8 multi-file saves deterministically with single-layer Provider gzip", async () => {
  const binary = Uint8Array.from({length: 256}, (_, index) => index);
  const first: LoveSaveFile[] = [
    ["love/Example Game/Settings/Profile 1.sav", binary],
    ["love/CardGame/1/meta.jkr", new TextEncoder().encode("return {unlocked=true}")],
    ["love/示例游戏/slot 1.dat", new Uint8Array([0xde, 0xad, 0xbe, 0xef])],
    ["love/CardGame/1/.marker", new Uint8Array()],
  ];
  const reversed = [...first].reverse();

  const encoded = encodeLoveSave(first, identity);
  const encodedReversed = encodeLoveSave(reversed, identity);
  expect(encoded).toEqual(encodedReversed);
  // Inner native payload MUST remain uncompressed; Provider storage boundary owns the single gzip layer.
  expect(encoded[0] === 0x1f && encoded[1] === 0x8b).toBe(false);

  const decoded = decodeLoveSave(encoded, identity);
  expect(decoded).toEqual([
    ["love/CardGame/1/.marker", new Uint8Array()],
    ["love/CardGame/1/meta.jkr", utf8("return {unlocked=true}")],
    ["love/Example Game/Settings/Profile 1.sav", binary],
    ["love/示例游戏/slot 1.dat", new Uint8Array([0xde, 0xad, 0xbe, 0xef])],
  ]);

  const storedFormat = `${loveSaveFormat}-storage-v1`;
  const stored = await encodeStoredCheckpoint(encoded, storedFormat, loveSaveMaximum);
  expect(stored[0]).toBe(0x1f);
  expect(stored[1]).toBe(0x8b);
  const unpacked = await decodeStoredCheckpoint(stored, storedFormat, loveSaveMaximum);
  expect(Uint8Array.from(unpacked)).toEqual(Uint8Array.from(encoded));
  expect(decodeLoveSave(unpacked, identity)).toEqual(decoded);
});

it("rejects empty or zero-byte-only saves", () => {
  expect(() => encodeLoveSave([], identity)).toThrow("LOVE_NO_SAVE");
  expect(() => encodeLoveSave([["love/demo/empty.dat", new Uint8Array()]], identity)).toThrow("LOVE_NO_SAVE");
  const zeroOnly = new TextEncoder().encode(JSON.stringify({version: 1, identity, files: [["love/demo/empty.dat", ""]]}));
  expect(() => decodeLoveSave(zeroOnly, identity)).toThrow("LOVE_CHECKPOINT_INVALID");
});

it("validates safe case-preserved relative save paths and rejects traversal or control characters", () => {
  for (const valid of [
    "love/CardGame/1/profile.jkr",
    "love/Action Game/SaveData/Slot_01.bin",
    "love/Demo/日本語.sav",
    "a",
  ]) {
    expect(isLoveSavePath(valid), valid).toBe(true);
  }
  for (const unsafe of [
    "",
    "/love/save.dat",
    "love/save.dat/",
    "love//save.dat",
    "love/./save.dat",
    "../escape.dat",
    "love/../escape.dat",
    "love\\save.dat",
    "C:/save.dat",
    "love/a:b.dat",
    "love/bad\x00.dat",
    "love/bad\n.dat",
    "love/bad\x7f.dat",
    "a".repeat(4097),
  ]) {
    expect(isLoveSavePath(unsafe), unsafe).toBe(false);
    expect(() => encodeLoveSave([[unsafe, new Uint8Array([1])]], identity)).toThrow("LOVE_CHECKPOINT_INVALID");
  }
});

it("rejects corrupt, truncated, mismatched-identity, duplicate, and oversized payloads", () => {
  const valid = encodeLoveSave([["love/demo/save.dat", new Uint8Array([1, 2, 3])]], identity);
  expect(() => decodeLoveSave(new Uint8Array(), identity)).toThrow("LOVE_CHECKPOINT_INVALID");
  expect(() => decodeLoveSave(valid.subarray(0, valid.length - 5), identity)).toThrow("LOVE_CHECKPOINT_INVALID");
  expect(() => decodeLoveSave(new Uint8Array([0xff, 0xfe, 0xfd]), identity)).toThrow("LOVE_CHECKPOINT_INVALID");
  expect(() => decodeLoveSave(valid, "b".repeat(64))).toThrow("LOVE_CHECKPOINT_INVALID");
  expect(() => decodeLoveSave(valid, "not-a-digest")).toThrow("LOVE_CHECKPOINT_INVALID");
  expect(() => encodeLoveSave([["love/demo/save.dat", new Uint8Array([1])]], "not-a-digest"))
    .toThrow("LOVE_CHECKPOINT_INVALID");
  expect(() => encodeLoveSave([
    ["love/demo/save.dat", new Uint8Array([1])],
    ["love/demo/save.dat", new Uint8Array([2])],
  ], identity)).toThrow("LOVE_CHECKPOINT_INVALID");

  const tooManyFiles: LoveSaveFile[] = Array.from(
    {length: loveSaveMaxFiles + 1},
    (_, index) => [`love/demo/f${index}.dat`, new Uint8Array([1])],
  );
  expect(() => encodeLoveSave(tooManyFiles, identity)).toThrow("LOVE_CHECKPOINT_INVALID");

  expect(() => encodeLoveSave([
    ["love/demo/big.bin", new Uint8Array(loveSaveRawMaximum + 1)],
  ], identity)).toThrow("LOVE_CHECKPOINT_INVALID");

  const oversizedEncoded = new Uint8Array(loveSaveMaximum + 1);
  expect(() => decodeLoveSave(oversizedEncoded, identity)).toThrow("LOVE_CHECKPOINT_INVALID");

  const wrongVersion = new TextEncoder().encode(JSON.stringify({version: 2, identity, files: [["love/demo/a", "AQ=="]]}));
  expect(() => decodeLoveSave(wrongVersion, identity)).toThrow("LOVE_CHECKPOINT_INVALID");
  const badBase64 = new TextEncoder().encode(JSON.stringify({version: 1, identity, files: [["love/demo/a", "!!!"]]}));
  expect(() => decodeLoveSave(badBase64, identity)).toThrow("LOVE_CHECKPOINT_INVALID");
  const extraField = new TextEncoder().encode(JSON.stringify({version: 1, identity, files: [["love/demo/a", "AQ=="]], extra: true}));
  expect(() => decodeLoveSave(extraField, identity)).toThrow("LOVE_CHECKPOINT_INVALID");
});
