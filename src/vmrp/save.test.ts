import {describe, expect, it} from "vitest";
import {decodeSave, encodeSave, isSavePath, saveFormat} from "./save.js";
import {vmrpNativeSaves, vmrpSaveSnapshotTracker, type VmrpFS} from "./native-saves.js";

const identity = "a".repeat(64);

function memoryFs(): VmrpFS {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>(["/mythroad", "/mythroad/system"]);
  return {
    mkdirTree(path: string) {
      let cur = "";
      for (const seg of path.split("/").filter(Boolean)) {cur += `/${seg}`; dirs.add(cur);}
    },
    writeFile(path: string, bytes: Uint8Array) {
      const slash = path.lastIndexOf("/");
      if (slash > 0) {this.mkdirTree(path.slice(0, slash));}
      files.set(path, Uint8Array.from(bytes));
    },
    readFile(path: string) {
      const data = files.get(path);
      if (!data) {throw new Error("ENOENT");}
      return data;
    },
    readdir(dir: string) {
      const prefix = dir.endsWith("/") ? dir : `${dir}/`;
      const names = new Set<string>([".", ".."]);
      for (const p of [...dirs, ...files.keys()]) {
        if (!p.startsWith(prefix)) {continue;}
        const rest = p.slice(prefix.length);
        if (!rest) {continue;}
        names.add(rest.split("/")[0]);
      }
      return [...names];
    },
    stat(path: string) {
      if (dirs.has(path)) {return {size: 0, mode: 0o040755};}
      const data = files.get(path);
      if (!data) {throw new Error("ENOENT");}
      return {size: data.byteLength, mode: 0o100644};
    },
    isDir: (mode: number) => (mode & 0o170000) === 0o040000,
    isFile: (mode: number) => (mode & 0o170000) === 0o100000,
  };
}

describe("vmrp save codec & native saves", () => {
  it("validates safe relative paths and round-trips multi-file saves", () => {
    expect(isSavePath("gshzz/fszombie.dat")).toBe(true);
    expect(isSavePath("../escape.dat")).toBe(false);
    expect(isSavePath("/abs.dat")).toBe(false);
    expect(isSavePath("a//b.dat")).toBe(false);

    const encoded = encodeSave(identity, [["sub/save.dat", Uint8Array.of(1, 2, 3, 4)]]);
    const decoded = decodeSave(encoded, identity);
    expect(decoded).toEqual([["sub/save.dat", Uint8Array.of(1, 2, 3, 4)]]);
    expect(() => decodeSave(encoded, "b".repeat(64))).toThrow("VMRP_SAVE_INVALID");
    expect(() => decodeSave(encoded.slice(0, -1), identity)).toThrow("VMRP_SAVE_INVALID");
    expect(() => encodeSave(identity, [])).toThrow("VMRP_SAVE_INVALID");
  });

  it("ignores Mythroad system/plugin/vld runtime artifacts and debounces burst writes before reporting available", () => {
    const fs = memoryFs();
    const base = new Set(["system/gb12.uc2", "system/gb16.uc2", "plugins/netpay.mrp", "game.mrp"]);
    fs.writeFile("/mythroad/system/gb16.uc2", Uint8Array.of(9));
    fs.writeFile("/mythroad/game.mrp", Uint8Array.of(8));
    let clock = 1000;
    const saves = vmrpNativeSaves(fs, identity, base, null, {coalesceMs: 1500, now: () => clock});

    // System font index, plugin swap dump, downloader dir, and time marker must never create a save.
    fs.writeFile("/mythroad/system/gb12_uc2.adl", Uint8Array.of(1, 0, 0, 0, 2, 3, 4, 5));
    fs.writeFile("/mythroad/system/ntp/pyone.sys", Uint8Array.of(1, 2));
    fs.writeFile("/mythroad/plugins/dump0", Uint8Array.of(3, 4));
    fs.writeFile("/mythroad/vld/cache.bin", Uint8Array.of(5, 6));
    fs.writeFile("/mythroad/time.py.sys", Uint8Array.of(7, 8));
    expect(saves.availability()).toMatchObject({available: false, blocker: "NO_SAVE"});
    expect(() => saves.capture()).toThrow("VMRP_SAVE_UNAVAILABLE");

    // Writing a real game save file first enters BUSY during coalesce window, then becomes available once settled.
    fs.writeFile("/mythroad/gshzz/fszombie.dat", Uint8Array.of(42, 43));
    expect(saves.availability()).toMatchObject({available: false, blocker: "BUSY"});
    clock += 1500;
    const avail = saves.availability();
    expect(avail.available).toBe(true);
    const cp = saves.capture();
    expect(cp.format).toBe(saveFormat);
    expect(decodeSave(cp.bytes, identity)).toEqual([["gshzz/fszombie.dat", Uint8Array.of(42, 43)]]);
    saves.acknowledge(cp);
    expect(saves.availability()).toMatchObject({available: false, blocker: "UNCHANGED"});

    const fs2 = memoryFs();
    const saves2 = vmrpNativeSaves(fs2, identity, base, cp.bytes, {coalesceMs: 0});
    saves2.importBeforeStart();
    expect(fs2.readFile("/mythroad/gshzz/fszombie.dat")).toEqual(Uint8Array.of(42, 43));
    expect(saves2.availability()).toMatchObject({available: false, blocker: "UNCHANGED"});

    let clock2 = 1000;
    const tracker = vmrpSaveSnapshotTracker(identity, null, {coalesceMs: 1500, now: () => clock2});
    tracker.update([["system/gb12_uc2.adl", Uint8Array.of(1)]]);
    expect(tracker.availability()).toMatchObject({available: false, blocker: "NO_SAVE"});
    tracker.update([["ghdls/save.dat", Uint8Array.of(9, 8)]]);
    expect(tracker.availability()).toMatchObject({available: false, blocker: "BUSY"});
    clock2 += 1500;
    expect(tracker.availability().available).toBe(true);
    const cp2 = tracker.capture();
    tracker.acknowledge(cp2);
    expect(tracker.availability()).toMatchObject({available: false, blocker: "UNCHANGED"});
  });
});
