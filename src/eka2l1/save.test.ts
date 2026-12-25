import {describe, expect, it} from "vitest";
import {decodeSave, encodeSave, isSavePath, maximumSaveBytes, saveFormat} from "./save.js";

const ID = "a".repeat(64);
const OTHER_ID = "b".repeat(64);

describe("eka2l1 save codec", () => {
  it("validates Symbian C:/E: relative save paths", () => {
    expect(saveFormat).toBe("eka2l1-game-save-v1");
    expect(isSavePath("c/private/20012345/save.dat")).toBe(true);
    expect(isSavePath("e/system/apps/supertux/slot1.stsg")).toBe(true);
    expect(isSavePath("z/system/file.dat")).toBe(false);
    expect(isSavePath("c")).toBe(false);
    expect(isSavePath("/c/save.dat")).toBe(false);
    expect(isSavePath("c/../e/save.dat")).toBe(false);
    expect(isSavePath("c/dir\\file.dat")).toBe(false);
    expect(isSavePath("c/bad\x01file")).toBe(false);
  });

  it("round-trips multiple save files and rejects mismatches or tampering", () => {
    const encoded = encodeSave(ID, [
      ["e/data/highscores.bin", Uint8Array.of(1, 2, 3, 4)],
      ["c/private/10001234/profile.sav", Uint8Array.of(9, 8, 7)],
    ]);
    const decoded = decodeSave(encoded, ID);
    expect(decoded).toEqual([
      ["c/private/10001234/profile.sav", Uint8Array.of(9, 8, 7)],
      ["e/data/highscores.bin", Uint8Array.of(1, 2, 3, 4)],
    ]);
    expect(() => decodeSave(encoded, OTHER_ID)).toThrow("EKA2L1_SAVE_INVALID");
    expect(() => encodeSave(ID, [])).toThrow("EKA2L1_SAVE_INVALID");
    expect(() => encodeSave(ID, [["c/a.sav", new Uint8Array(maximumSaveBytes + 1)]])).toThrow("EKA2L1_SAVE_INVALID");
    expect(() => decodeSave(Uint8Array.of(1, 2, 3), ID)).toThrow("EKA2L1_SAVE_INVALID");
  });
});
