import {expect, it} from "vitest";
import {nativeVnCodecs} from "./checkpoint.js";

it.each(["softpal"] as const)("preserves native %s save files and rejects foreign or settings-only snapshots", core => {
  const scope = "a".repeat(64), codec = nativeVnCodecs[core];
  const path = "save001.dat";
  const snapshot = {format: core + "-save-files", version: 1 as const, scope,
    files: [{path, data: btoa("native progress".padEnd(1024, "\0"))}]};
  expect(codec.decode(codec.encode(snapshot, scope), scope)).toEqual(snapshot);
  expect(() => codec.decode(codec.encode(snapshot, scope), "b".repeat(64))).toThrow();
  expect(() => codec.encode({...snapshot, files: [{path: "settings.ini", data: btoa("options")}]}, scope)).toThrow(/NO_SAVE/u);
  expect(() => codec.encode({...snapshot, files: [{path: "../save.dat", data: snapshot.files[0].data}]}, scope)).toThrow(/CHECKPOINT_INVALID/u);
  expect(() => codec.decode(new TextEncoder().encode('{broken'), scope)).toThrow(/CHECKPOINT_INVALID/u);
});

it("round-trips multiple SoftPAL slots larger than 64 MiB within the serialized checkpoint budget", () => {
  const scope = "a".repeat(64), codec = nativeVnCodecs.softpal;
  const data = "QUJD".repeat(6 * 1024 * 1024);
  const snapshot = {format: "softpal-save-files", version: 1 as const, scope,
    files: ["save001.dat", "save002.dat", "save003.dat", "save999.dat"].map(path => ({path, data}))};
  const bytes = codec.encode(snapshot, scope);
  expect(bytes.byteLength).toBeLessThan(128 * 1024 * 1024);
  const restored = codec.decode(bytes, scope);
  expect(restored.files.map(file => file.path)).toEqual(snapshot.files.map(file => file.path));
  for (const file of restored.files) {expect(file.data).toBe(data);}
}, 20000);

it("keeps SoftPAL native bytes bounded by the 128 MiB serialized checkpoint budget", () => {
  const scope = "a".repeat(64);
  const snapshot = {format: "softpal-save-files", version: 1 as const, scope,
    files: [{path: "save001.dat", data: "QUJD".repeat(33 * 1024 * 1024)}]};
  expect(() => nativeVnCodecs.softpal.encode(snapshot, scope)).toThrow(/SOFTPAL_CHECKPOINT_INVALID/u);
}, 20000);

it.each(["softpal"] as const)("rejects %s progress from the original or another patch scope", core => {
  const codec = nativeVnCodecs[core], digest = "a".repeat(64), scope = digest + ":.retrom/patches/chs";
  const snapshot = {format: core + "-save-files", version: 1 as const, scope,
    files: [{path: "save001.dat", data: btoa("progress".padEnd(1024, "\0"))}]};
  const bytes = codec.encode(snapshot, scope);
  expect(codec.decode(bytes, scope)).toEqual(snapshot);
  expect(() => codec.decode(bytes, digest)).toThrow(core.toUpperCase() + "_CHECKPOINT_INVALID");
  expect(() => codec.decode(bytes, digest + ":.retrom/patches/other")).toThrow(core.toUpperCase() + "_CHECKPOINT_INVALID");
});
