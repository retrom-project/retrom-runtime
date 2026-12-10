import {expect, it} from "vitest";
import {decodeCatSystem2GameSave, encodeCatSystem2GameSave, type CatSystem2SaveFile} from "./game-save.js";

const identity = "a".repeat(64);
const slot: CatSystem2SaveFile = {path: "save/user/save5000.dat", bytes: Uint8Array.of(0x43, 0x53, 0x53, 0, 8),
  createdMs: 1472000000000, accessedMs: 1499999999000, modifiedMs: 1499980500000, attributes: 0x21};
const global = {...slot, path: "save/user/savegen.dat", bytes: Uint8Array.of(1, 2, 3)};

it("round-trips original slot and companion bytes and Windows-visible file metadata", () => {
  const files = [slot, global, {...global, path: "setup.xml", bytes: Uint8Array.from(new TextEncoder().encode("preferences"))}];
  const raw = encodeCatSystem2GameSave(identity, files);
  expect(decodeCatSystem2GameSave(raw, identity)).toEqual(files);
  expect(encodeCatSystem2GameSave(identity, [...files].reverse())).toEqual(raw);
  expect(() => decodeCatSystem2GameSave(raw, "b".repeat(64))).toThrow("RUNTIME_CATSYSTEM2_SAVE_INVALID");
  expect(() => decodeCatSystem2GameSave(raw.subarray(0, raw.length - 1), identity)).toThrow("RUNTIME_CATSYSTEM2_SAVE_INVALID");
});

it("isolates native saves by the selected overlay without changing original identities", () => {
  const patched = `${identity}:.retrom/patches/chs`;
  const bytes = encodeCatSystem2GameSave(patched, [slot]);
  expect(decodeCatSystem2GameSave(bytes, patched)).toEqual([slot]);
  expect(() => decodeCatSystem2GameSave(bytes, identity)).toThrow("RUNTIME_CATSYSTEM2_SAVE_INVALID");
  expect(() => decodeCatSystem2GameSave(bytes, `${identity}:.retrom/patches/cht`)).toThrow("RUNTIME_CATSYSTEM2_SAVE_INVALID");
  for (const invalid of [`${identity}:../chs`, `${identity}:.retrom/patches/chs/../cht`, `${identity}:`, `${identity}:locale`]) {
    expect(() => encodeCatSystem2GameSave(invalid, [slot])).toThrow("RUNTIME_CATSYSTEM2_SAVE_INVALID");
  }
});

it.each([
  [global],
  [slot, slot],
  [{...global, path: "setup.xml"}],
  [slot, {...global, path: "save/user/setup.xml"}],
  [slot, {...global, path: "other.xml"}],
  [slot, {...global, path: "../save0001.dat"}],
  [{...slot, bytes: new Uint8Array()}],
  [{...slot, modifiedMs: Number.MAX_SAFE_INTEGER + 1}],
])("rejects progress-free, ambiguous or invalid portable files", (...files) => {
  expect(() => encodeCatSystem2GameSave(identity, files)).toThrow("RUNTIME_CATSYSTEM2_SAVE_INVALID");
});
