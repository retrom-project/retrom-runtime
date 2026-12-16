import {afterEach, describe, expect, it, vi} from "vitest";
import {retireEmulatorDownloadCaches} from "./download-cache.js";
import {installDOSBoxPureStateCompatibility} from "./dosbox-state.js";
import {installExternalFileCompatibility} from "./external-files.js";
import {installEmulatorJsRetroArchConfig} from "./retroarch-config.js";
import {installEmulatorJsSaveIsolation} from "./save-isolation.js";

afterEach(() => {
  Reflect.deleteProperty(window, "EJS_GameManager");
  Reflect.deleteProperty(window, "EJS_STORAGE");
  Reflect.deleteProperty(window, "EJS_Runtime");
});

describe("EmulatorJS save isolation", () => {
  it("mounts ephemeral MEMFS on /data/saves instead of IDBFS, skips syncfs, allows clean unmount, and restores on cleanup", async () => {
    const MEMFS = {name: "MEMFS"};
    const IDBFS = {name: "IDBFS"};
    const mountpoints = new Set<string>();
    const dirs = new Set<string>(["/"]);
    const mount = vi.fn((type: unknown, _opts: Record<string, unknown>, path: string) => {
      expect(type).toBe(MEMFS);
      expect(dirs.has(path)).toBe(true);
      mountpoints.add(path);
    });
    const unmount = vi.fn((path: string) => {
      if (!mountpoints.has(path)) {throw new Error("EINVAL");}
      mountpoints.delete(path);
    });
    const syncfs = vi.fn();

    class Manager {
      FS = {filesystems: {MEMFS, IDBFS}, mount, unmount, syncfs};
      mkdir(path: string) {dirs.add(path);}
      mountFileSystems() {
        this.mkdir("/data");
        this.mkdir("/data/saves");
        this.FS.mount(this.FS.filesystems.IDBFS, {autoPersist: true}, "/data/saves");
        return new Promise<void>(resolve => {this.FS.syncfs(true, resolve);});
      }
    }
    const originalMount = Manager.prototype.mountFileSystems;
    const cleanup = installEmulatorJsSaveIsolation(window);
    Reflect.set(window, "EJS_GameManager", Manager);

    try {
      const manager = new Manager();
      await manager.mountFileSystems();
      expect(dirs.has("/data")).toBe(true);
      expect(dirs.has("/data/saves")).toBe(true);
      expect(mount).toHaveBeenCalledTimes(1);
      expect(mount).toHaveBeenCalledWith(MEMFS, {}, "/data/saves");
      expect(syncfs).not.toHaveBeenCalled();
      expect(() => manager.FS.unmount("/data/saves")).not.toThrow();
      expect(unmount).toHaveBeenCalledWith("/data/saves");
    } finally {
      cleanup();
    }

    expect(Manager.prototype.mountFileSystems).toBe(originalMount);
    expect(Reflect.has(window, "EJS_GameManager")).toBe(false);
  });

  it("fails closed when MEMFS is unavailable instead of falling back to IDBFS", async () => {
    const syncfs = vi.fn();
    class Manager {
      FS = {filesystems: {IDBFS: {}}, mount: vi.fn(), syncfs};
      mkdir = vi.fn();
      mountFileSystems() {return Promise.resolve();}
    }
    const cleanup = installEmulatorJsSaveIsolation(window);
    Reflect.set(window, "EJS_GameManager", Manager);
    try {
      await expect(new Manager().mountFileSystems()).rejects.toThrow("PLAYER_SAVE_ISOLATION_UNAVAILABLE");
      expect(syncfs).not.toHaveBeenCalled();
    } finally {
      cleanup();
    }
  });

  it("replaces window.EJS_STORAGE with an inert in-memory stub so EmulatorJS-states never opens IndexedDB", async () => {
    const openSpy = vi.fn();
    class UpstreamStorage {
      constructor(public dbName: string, public storeName: string) {}
      put() {openSpy(this.dbName); return Promise.resolve();}
      get() {openSpy(this.dbName); return Promise.resolve("stale");}
      remove() {openSpy(this.dbName); return Promise.resolve();}
      getSizes() {openSpy(this.dbName); return Promise.resolve({stale: 10});}
    }

    const cleanup = installEmulatorJsSaveIsolation(window);
    Reflect.set(window, "EJS_STORAGE", UpstreamStorage);
    try {
      const StorageCtor = Reflect.get(window, "EJS_STORAGE") as new (db: string, store: string) => {
        addFileToDB: (k: string, add: boolean) => Promise<void>;
        get: (k: string) => Promise<unknown>;
        put: (k: string, v: unknown) => Promise<void>;
        remove: (k: string) => Promise<void>;
        getSizes: () => Promise<Record<string, number>>;
      };
      expect(StorageCtor).not.toBe(UpstreamStorage);
      const states = new StorageCtor("EmulatorJS-states", "states");
      await states.put("game.state", new Uint8Array([1, 2, 3]));
      await states.addFileToDB("game.state", true);
      expect(await states.get("game.state")).toBeUndefined();
      await states.remove("game.state");
      expect(await states.getSizes()).toEqual({});
      expect(openSpy).not.toHaveBeenCalled();
    } finally {
      cleanup();
    }
    expect(Reflect.has(window, "EJS_STORAGE")).toBe(false);
  });

  it("composes cleanly across retroarch-config, dosbox-state, and external-files EJS_GameManager hooks", async () => {
    const MEMFS = {name: "MEMFS"};
    const mount = vi.fn();
    const syncfs = vi.fn();
    const write = vi.fn();
    const callMain = vi.fn();

    class Manager {
      Module = {callMain};
      FS = {filesystems: {MEMFS, IDBFS: {}}, mount, syncfs};
      mkdir = vi.fn();
      getRetroArchCfg() {return "video_vsync = true\n";}
      writeFile(path: string, data: unknown) {write(path, data);}
      async loadExternalFiles() {throw new Error("upstream loadExternalFiles");}
      mountFileSystems() {
        this.FS.mount(this.FS.filesystems.IDBFS, {autoPersist: true}, "/data/saves");
        return Promise.resolve();
      }
    }

    const cleanupConfig = installEmulatorJsRetroArchConfig(window, "dosbox_pure");
    const dosbox = installDOSBoxPureStateCompatibility(window);
    const cleanupExternal = installExternalFileCompatibility(window, async emit => {
      emit("/extra.bin", new Uint8Array([7]));
    });

    try {
      Reflect.set(window, "EJS_GameManager", Manager);
      const manager = new Manager();
      await manager.mountFileSystems();
      expect(mount).toHaveBeenCalledWith(MEMFS, {}, "/data/saves");
      expect(syncfs).not.toHaveBeenCalled();
      expect(manager.getRetroArchCfg()).toContain("log_verbosity = true");
      await manager.loadExternalFiles();
      expect(write).toHaveBeenCalledWith("/extra.bin", new Uint8Array([7]));
      expect(typeof Reflect.get(manager, "loadExplicitStateAndWait")).toBe("function");
    } finally {
      cleanupExternal();
      dosbox.cleanup();
      cleanupConfig();
    }
    expect(Reflect.has(window, "EJS_GameManager")).toBe(false);
  });

  it("never deletes pre-existing /data/saves or EmulatorJS-states IndexedDB databases during download cache retirement", async () => {
    const deleted: string[] = [];
    const factory = {
      databases: vi.fn(async () => [
        {name: "EmulatorJS-roms"},
        {name: "EmulatorJS-Cache"},
        {name: "/data/saves"},
        {name: "EmulatorJS-states"},
        {name: "retrom-content-io-v1"},
      ]),
      deleteDatabase: vi.fn((name: string) => {
        deleted.push(name);
        const listeners = new Map<string, Set<() => void>>();
        const req = {
          addEventListener(type: string, fn: () => void) {
            let set = listeners.get(type);
            if (!set) {set = new Set(); listeners.set(type, set);}
            set.add(fn);
          },
          removeEventListener(type: string, fn: () => void) {listeners.get(type)?.delete(fn);},
        };
        queueMicrotask(() => {for (const fn of listeners.get("success") ?? []) {fn();}});
        return req as unknown as IDBOpenDBRequest;
      }),
    } as unknown as IDBFactory;

    const report = vi.fn();
    await retireEmulatorDownloadCaches(factory, report);
    expect(deleted.sort()).toEqual(["EmulatorJS-Cache", "EmulatorJS-roms"]);
    expect(deleted).not.toContain("/data/saves");
    expect(deleted).not.toContain("EmulatorJS-states");
    expect(deleted).not.toContain("retrom-content-io-v1");
    expect(report).not.toHaveBeenCalled();
  });
});
