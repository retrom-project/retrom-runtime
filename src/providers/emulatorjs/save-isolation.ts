type SaveFileSystem = {
  filesystems?: {MEMFS?: unknown};
  mount?: (type: unknown, opts: Record<string, unknown>, mountpoint: string) => unknown;
};

type SaveManagerPrototype = {
  FS?: SaveFileSystem;
  mkdir?: (path: string) => void;
  mountFileSystems?: () => Promise<void>;
};

type SaveManagerConstructor = {prototype?: SaveManagerPrototype};
type StorageConstructor = new (dbName?: string, storeName?: string) => unknown;
type IsolationWindow = Window & {
  EJS_GameManager?: SaveManagerConstructor;
  EJS_STORAGE?: StorageConstructor;
};

class EphemeralEmulatorStorage {
  addFileToDB() {return Promise.resolve();}
  get() {return Promise.resolve(undefined);}
  put() {return Promise.resolve();}
  remove() {return Promise.resolve();}
  getSizes() {return Promise.resolve({});}
}

/**
 * Keep EmulatorJS /data/saves strictly ephemeral in MEMFS and prevent upstream
 * EmulatorJS-states IndexedDB writes. Mounting MEMFS preserves a real Emscripten
 * mountpoint so GameManager's exit handler can cleanly unmount /data/saves.
 */
export function installEmulatorJsSaveIsolation(playerWindow: Window) {
  const target = playerWindow as IsolationWindow;
  const managerDescriptor = Object.getOwnPropertyDescriptor(target, "EJS_GameManager");
  const storageDescriptor = Object.getOwnPropertyDescriptor(target, "EJS_STORAGE");
  if ((managerDescriptor && !managerDescriptor.configurable) ||
    (storageDescriptor && !storageDescriptor.configurable)) {
    throw new Error("PLAYER_SAVE_ISOLATION_UNAVAILABLE");
  }
  const patchedManagers = new Map<SaveManagerPrototype, PropertyDescriptor | undefined>();
  const patchManager = (constructor: SaveManagerConstructor | undefined) => {
    const prototype = constructor?.prototype;
    if (!prototype || patchedManagers.has(prototype)) {return;}
    patchedManagers.set(prototype, Object.getOwnPropertyDescriptor(prototype, "mountFileSystems"));
    prototype.mountFileSystems = function () {
      const memfs = this.FS?.filesystems?.MEMFS;
      if (!this.FS || typeof this.FS.mount !== "function" || !memfs || typeof this.mkdir !== "function") {
        return Promise.reject(new Error("PLAYER_SAVE_ISOLATION_UNAVAILABLE"));
      }
      this.mkdir("/data");
      this.mkdir("/data/saves");
      this.FS.mount(memfs, {}, "/data/saves");
      return Promise.resolve();
    };
  };

  let currentManager = target.EJS_GameManager;
  if (currentManager) {patchManager(currentManager);}
  Object.defineProperty(target, "EJS_GameManager", {
    configurable: true,
    enumerable: managerDescriptor?.enumerable ?? true,
    get: () => currentManager,
    set: (value: SaveManagerConstructor | undefined) => {
      managerDescriptor?.set?.call(target, value);
      currentManager = managerDescriptor?.get ? managerDescriptor.get.call(target) : value;
      patchManager(currentManager);
    },
  });

  let currentStorage: StorageConstructor | undefined = target.EJS_STORAGE ? EphemeralEmulatorStorage : undefined;
  Object.defineProperty(target, "EJS_STORAGE", {
    configurable: true,
    enumerable: storageDescriptor?.enumerable ?? true,
    get: () => currentStorage,
    set: (value: StorageConstructor | undefined) => {
      const next = typeof value === "function" ? EphemeralEmulatorStorage : value;
      storageDescriptor?.set?.call(target, next);
      currentStorage = next;
    },
  });

  return () => {
    for (const [prototype, original] of patchedManagers) {
      if (original) {Object.defineProperty(prototype, "mountFileSystems", original);}
      else {Reflect.deleteProperty(prototype, "mountFileSystems");}
    }
    if (managerDescriptor) {Object.defineProperty(target, "EJS_GameManager", managerDescriptor);}
    else {Reflect.deleteProperty(target, "EJS_GameManager");}
    if (storageDescriptor) {Object.defineProperty(target, "EJS_STORAGE", storageDescriptor);}
    else {Reflect.deleteProperty(target, "EJS_STORAGE");}
  };
}
