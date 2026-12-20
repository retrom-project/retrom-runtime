import {expect, it} from "vitest";
import {decodeLivenyanSave, encodeLivenyanSave, livenyanSaveFormat, type LivenyanSnapshot} from "./checkpoint.js";

const scope = "a".repeat(64);
const sample = (): LivenyanSnapshot => ({
  format: "livenyan-save-files",
  version: 1,
  scope,
  files: [
    {path: "global/status.bin", data: btoa("status-flags")},
    {path: "slots/save.dat", data: btoa("vf-save-slot-payload")},
  ],
});

it("round-trips LiveMaker gameplay and global save snapshots with strict namespace checks", () => {
  expect(livenyanSaveFormat).toBe("livenyan-save-files-v1");
  const bytes = encodeLivenyanSave(sample(), scope);
  expect(decodeLivenyanSave(bytes, scope)).toEqual(sample());
});

it("rejects global-only saves, wrong scope, unknown namespaces, and duplicate relative paths", () => {
  expect(() => encodeLivenyanSave({
    format: "livenyan-save-files",
    version: 1,
    scope,
    files: [{path: "global/status.bin", data: btoa("only-global")}],
  }, scope)).toThrow("LIVENYAN_NO_SAVE");

  const validBytes = encodeLivenyanSave(sample(), scope);
  expect(() => decodeLivenyanSave(validBytes, "b".repeat(64))).toThrow("LIVENYAN_CHECKPOINT_INVALID");

  expect(() => encodeLivenyanSave({
    format: "livenyan-save-files",
    version: 1,
    scope,
    files: [{path: "other/save.dat", data: btoa("bad-namespace")}],
  }, scope)).toThrow("LIVENYAN_CHECKPOINT_INVALID");

  expect(() => encodeLivenyanSave({
    format: "livenyan-save-files",
    version: 1,
    scope,
    files: [
      {path: "global/save.dat", data: btoa("g")},
      {path: "slots/save.dat", data: btoa("s")},
    ],
  }, scope)).toThrow("LIVENYAN_CHECKPOINT_INVALID");
});
