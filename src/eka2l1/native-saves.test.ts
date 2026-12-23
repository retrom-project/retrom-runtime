import {describe, expect, it} from "vitest";
import {eka2l1NativeSaves, isIgnoredRuntimePath, resolveDrivesRoot, type Eka2l1FS} from "./native-saves.js";
import {encodeSave, saveFormat} from "./save.js";

const ID = "c".repeat(64);

function createMemFS(initial: Record<string, Uint8Array> = {}): Eka2l1FS {
  const dirs = new Set<string>(["/", "/data", "/data/drives", "/data/drives/c", "/data/drives/e"]);
  const files = new Map<string, Uint8Array>();
  const mkdirTree = (path: string) => {
    const parts = path.split("/").filter(Boolean);
    let cur = "";
    for (const p of parts) {
      cur += `/${p}`;
      dirs.add(cur);
    }
  };
  const writeFile = (path: string, bytes: Uint8Array) => {
    const slash = path.lastIndexOf("/");
    if (slash > 0) {mkdirTree(path.slice(0, slash));}
    files.set(path, Uint8Array.from(bytes));
  };
  for (const [k, v] of Object.entries(initial)) {writeFile(k, v);}
  return {
    mkdirTree,
    writeFile,
    readFile: path => {
      const f = files.get(path);
      if (!f) {throw new Error("ENOENT");}
      return f;
    },
    readdir: dir => {
      const prefix = dir === "/" ? "/" : `${dir}/`;
      const names = new Set<string>();
      for (const d of dirs) {
        if (d.startsWith(prefix)) {
          const rest = d.slice(prefix.length);
          if (rest && !rest.includes("/")) {names.add(rest);}
        }
      }
      for (const f of files.keys()) {
        if (f.startsWith(prefix)) {
          const rest = f.slice(prefix.length);
          if (rest && !rest.includes("/")) {names.add(rest);}
        }
      }
      return [".", "..", ...names];
    },
    stat: path => {
      if (files.has(path)) {return {size: files.get(path)!.byteLength, mode: 0o100644};}
      if (dirs.has(path)) {return {size: 0, mode: 0o040755};}
      throw new Error("ENOENT");
    },
    isDir: mode => (mode & 0o170000) === 0o040000,
    isFile: mode => (mode & 0o170000) === 0o100000,
  };
}

describe("eka2l1 native saves", () => {
  it("ignores OS temp/cache/log files and unchanged installed assets", () => {
    expect(isIgnoredRuntimePath("c/system/temp/a.dat")).toBe(true);
    expect(isIgnoredRuntimePath("e/cache/x.bin")).toBe(true);
    expect(isIgnoredRuntimePath("c/private/2001/save.tmp")).toBe(true);
    expect(isIgnoredRuntimePath("c/private/2001/save.sav")).toBe(false);

    let clock = 1000;
    const fs = createMemFS({
      "/data/drives/e/sys/bin/game.exe": Uint8Array.of(1, 2, 3),
      "/data/drives/c/private/20001234/config.dat": Uint8Array.of(10, 20),
    });
    const saves = eka2l1NativeSaves(fs, ID, null, {coalesceMs: 1500, now: () => clock});
    expect(saves.availability().available).toBe(false);
    expect(saves.availability().blocker).toBe("NO_SAVE");

    // Temp file does not trigger save availability.
    fs.writeFile("/data/drives/c/system/temp/scratch.bin", Uint8Array.of(99));
    expect(saves.availability().blocker).toBe("NO_SAVE");

    // Modified-in-place file + newly created save file trigger BUSY -> available.
    fs.writeFile("/data/drives/c/private/20001234/config.dat", Uint8Array.of(10, 21));
    fs.writeFile("/data/drives/e/data/slot1.sav", Uint8Array.of(5, 6, 7));
    expect(saves.availability().blocker).toBe("BUSY");
    clock += 1600;
    const avail = saves.availability();
    expect(avail.available).toBe(true);
    const cp = saves.capture();
    expect(cp.format).toBe(saveFormat);
    saves.acknowledge(cp);
    expect(saves.availability().blocker).toBe("UNCHANGED");

    // New session restores both files before launch.
    const fs2 = createMemFS({
      "/data/drives/e/sys/bin/game.exe": Uint8Array.of(1, 2, 3),
      "/data/drives/c/private/20001234/config.dat": Uint8Array.of(10, 20),
    });
    const restored = eka2l1NativeSaves(fs2, ID, cp.bytes, {coalesceMs: 0, now: () => clock});
    restored.importBeforeStart();
    expect(Array.from(fs2.readFile("/data/drives/c/private/20001234/config.dat"))).toEqual([10, 21]);
    expect(Array.from(fs2.readFile("/data/drives/e/data/slot1.sav"))).toEqual([5, 6, 7]);
    expect(restored.availability().blocker).toBe("UNCHANGED");
  });

  it("tracks isolated firmware drives and restores across firmware codes", () => {
    let clock = 5000;
    const fs = createMemFS({
      "/data/drives/rm-409/e/sys/bin/game.exe": Uint8Array.of(9, 8, 7),
      "/data/drives/rm-409/c/private/2001/profile.dat": Uint8Array.of(1),
    });
    expect(resolveDrivesRoot(fs, "RM-409")).toBe("/data/drives/rm-409");
    expect(resolveDrivesRoot(fs, "RM-999")).toBe("/data/drives");

    const saves = eka2l1NativeSaves(fs, ID, null, {coalesceMs: 1500, now: () => clock, firmwareCode: "RM-409"});
    expect(saves.availability().blocker).toBe("NO_SAVE");
    fs.writeFile("/data/drives/rm-409/c/private/2001/profile.dat", Uint8Array.of(1, 2, 3));
    expect(saves.captureIfChanged()?.format).toBe(saveFormat);
    expect(saves.availability().blocker).toBe("BUSY");
    clock += 1600;
    expect(saves.availability().available).toBe(true);
    const cp = saves.capture();

    // Restore onto a different S60v3 device firmware code (e.g. RM-159).
    const fs2 = createMemFS({
      "/data/drives/rm-159/e/sys/bin/game.exe": Uint8Array.of(9, 8, 7),
      "/data/drives/rm-159/c/private/2001/profile.dat": Uint8Array.of(1),
    });
    const restored = eka2l1NativeSaves(fs2, ID, cp.bytes, {coalesceMs: 0, now: () => clock, firmwareCode: "RM-159"});
    restored.importBeforeStart();
    expect(Array.from(fs2.readFile("/data/drives/rm-159/c/private/2001/profile.dat"))).toEqual([1, 2, 3]);
    expect(restored.availability().blocker).toBe("UNCHANGED");
  });

  it("rejects mismatched restore payload identity", () => {
    const fs = createMemFS();
    const bad = encodeSave("d".repeat(64), [["c/private/1/s.sav", Uint8Array.of(1)]]);
    expect(() => eka2l1NativeSaves(fs, ID, bad)).toThrow("EKA2L1_SAVE_INVALID");
  });
});
