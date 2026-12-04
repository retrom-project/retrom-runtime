const versionUrl = "https://cdn.emulatorjs.org/stable/data/version.json";
const statePath = "/game.state";

type FileSystem = {
  unlink: (path: string) => void;
  writeFile: (path: string, bytes: Uint8Array) => void;
};
type StateManager = {
  FS?: FileSystem;
  clearEJSResetTimer?: () => void;
  functions?: {loadState?: (path: string, slot: number) => unknown; saveStateInfo?: () => unknown};
  getFrameNum?: () => number;
  getState?: () => Uint8Array | Promise<Uint8Array>;
  loadExplicitStateAndWait?: (state: Uint8Array, timeoutMs?: number) => Promise<void>;
  toggleMainLoop?: (running: boolean) => void;
};
type ManagerConstructor = {prototype?: StateManager};
type RuntimeConfig = {
  print?: (...args: unknown[]) => void;
  postMainLoop?: (...args: unknown[]) => void;
  printErr?: (...args: unknown[]) => void;
  [name: string]: unknown;
};
type RuntimeFactory = ((config: RuntimeConfig) => unknown) & {retromStateRestoreHook?: boolean};
type RestoreWindow = Window & {EJS_GameManager?: ManagerConstructor; EJS_Runtime?: RuntimeFactory};
type PendingLoad = {
  finish: (error?: Error) => void;
  observed: boolean;
};
type PendingDelay = {reject: (error: Error) => void; timer: number};

async function waitForSerializable(
  manager: StateManager,
  deadline: number,
  target: RestoreWindow,
  isActive: () => boolean,
  delay: (milliseconds: number) => Promise<void>,
  requiresInitialFrame: boolean,
) {
  while (isActive()) {
    let serializable = false;
    try {
      // Migrated cores expose the snapshot callback instead of pointer metadata.
      // Probe the same serializer that will produce the checkpoint bytes.
      if (typeof manager.functions?.saveStateInfo === "function") {
        const [size, , succeeded] = String(manager.functions.saveStateInfo()).split("|");
        serializable = succeeded === "1" && Number.isSafeInteger(Number(size)) && Number(size) > 0;
      } else {
        const bytes = await manager.getState?.();
        serializable = ArrayBuffer.isView(bytes) && bytes.BYTES_PER_ELEMENT === 1 && bytes.byteLength > 0;
      }
    } catch { /* Some cores reject serialization until their GPU exists. */ }
    // MAME 2003 Plus can serialize at frame zero, but its native unserialize
    // explicitly rejects automatic loading until a CPU frame has completed.
    if (serializable && (!requiresInitialFrame || (manager.getFrameNum?.() ?? 0) > 0)) {return;}
    if (target.performance.now() >= deadline) {throw new Error("PLAYER_SAVE_STATE_RESTORE_TIMEOUT");}
    manager.toggleMainLoop?.(true);
    await delay(Math.min(50, Math.max(1, deadline - target.performance.now())));
  }
  throw new Error("PLAYER_SESSION_ENDED");
}

function createStateLoader(dependencies: {
  target: RestoreWindow;
  isActive: () => boolean;
  delay: (milliseconds: number) => Promise<void>;
  registerLoad: (milliseconds: number) => {cancel: () => void; promise: Promise<void>};
  requiresInitialFrame: boolean;
}) {
  return async function loadExplicitStateAndWait(
    this: StateManager,
    state: Uint8Array,
    timeoutMs = 15_000,
  ) {
    const fileSystem = this.FS;
    const loadState = this.functions?.loadState;
    if (!(state instanceof Uint8Array) || !state.byteLength || !fileSystem || !this.toggleMainLoop ||
      typeof loadState !== "function" ||
      (typeof this.functions?.saveStateInfo !== "function" && typeof this.getState !== "function")) {
      throw new Error("PLAYER_STATE_RESTORE_COMPATIBILITY_UNAVAILABLE");
    }
    const deadline = dependencies.target.performance.now() + timeoutMs;
    await waitForSerializable(this, deadline, dependencies.target, dependencies.isActive, dependencies.delay,
      dependencies.requiresInitialFrame);
    this.toggleMainLoop(false);
    const completion = dependencies.registerLoad(Math.max(1, deadline - dependencies.target.performance.now()));
    try {
      try {fileSystem.unlink(statePath);} catch { /* absent before the first load */ }
      fileSystem.writeFile(statePath, new Uint8Array(state));
      this.clearEJSResetTimer?.();
      loadState.call(this.functions, "game.state", 0);
      this.toggleMainLoop(true);
      await completion.promise;
    } finally {
      completion.cancel();
      this.toggleMainLoop(false);
      try {fileSystem.unlink(statePath);} catch { /* native code may already remove it */ }
    }
  };
}

export function installEmulatorJs423StateRestoreCompatibility(playerWindow: Window = window, requiresInitialFrame = false) {
  const target = playerWindow as RestoreWindow;
  const pendingLoads = new Set<PendingLoad>();
  const pendingDelays = new Set<PendingDelay>();
  const restorePrototypes: Array<() => void> = [];
  let active = true;

  const delay = (milliseconds: number) => new Promise<void>((resolve, reject) => {
    const pending: PendingDelay = {
      reject,
      timer: target.setTimeout(() => {pendingDelays.delete(pending); resolve();}, milliseconds),
    };
    pendingDelays.add(pending);
  });
  const registerLoad = (milliseconds: number) => {
    let pending!: PendingLoad;
    const promise = new Promise<void>((resolve, reject) => {
      const timer = target.setTimeout(() => pending.finish(
        new Error("PLAYER_SAVE_STATE_RESTORE_TIMEOUT")), milliseconds);
      pending = {
        observed: false,
        finish(error) {
          if (!pendingLoads.delete(pending)) {return;}
          target.clearTimeout(timer);
          if (error) {reject(error);} else {resolve();}
        },
      };
      pendingLoads.add(pending);
    });
    return {cancel: () => pending.finish(), promise};
  };
  const observeNativeLog = (args: unknown[]) => {
    const message = args.map(String).join(" ");
    if (!message.includes("[State]") || !message.includes("game.state")) {return;}
    for (const pending of pendingLoads) {
      if (/failed/iu.test(message)) {pending.finish(new Error("PLAYER_SAVE_STATE_RESTORE_FAILED"));}
      else if (/loading state/iu.test(message)) {pending.observed = true;}
    }
  };
  const patchManager = (constructor: ManagerConstructor | undefined) => {
    const prototype = constructor?.prototype;
    if (!prototype || prototype.loadExplicitStateAndWait) {
      throw new Error("PLAYER_STATE_RESTORE_COMPATIBILITY_UNAVAILABLE");
    }
    prototype.loadExplicitStateAndWait = createStateLoader({
      delay,
      isActive: () => active,
      registerLoad,
      requiresInitialFrame,
      target,
    });
    restorePrototypes.push(() => Reflect.deleteProperty(prototype, "loadExplicitStateAndWait"));
  };

  const managerDescriptor = Object.getOwnPropertyDescriptor(target, "EJS_GameManager");
  if (managerDescriptor && !managerDescriptor.configurable) {
    throw new Error("PLAYER_STATE_RESTORE_COMPATIBILITY_UNAVAILABLE");
  }
  let managerConstructor = target.EJS_GameManager;
  if (managerConstructor) {patchManager(managerConstructor);}
  Object.defineProperty(target, "EJS_GameManager", {
    configurable: true,
    enumerable: managerDescriptor?.enumerable ?? true,
    get: () => managerConstructor,
    set: (constructor: ManagerConstructor | undefined) => {
      managerDescriptor?.set?.call(target, constructor);
      patchManager(constructor);
      managerConstructor = constructor;
    },
  });

  const wrapRuntime = (factory: RuntimeFactory | undefined) => {
    if (typeof factory !== "function") {throw new Error("PLAYER_STATE_RESTORE_COMPATIBILITY_UNAVAILABLE");}
    if (factory.retromStateRestoreHook) {return factory;}
    const wrapped = function (this: unknown, config: RuntimeConfig) {
      return Reflect.apply(factory, this, [{
        ...config,
        print: (...args: unknown[]) => {observeNativeLog(args); config.print?.(...args);},
        printErr: (...args: unknown[]) => {observeNativeLog(args); config.printErr?.(...args);},
        postMainLoop: (...args: unknown[]) => {
          config?.postMainLoop?.(...args);
          // The native task reads large states over multiple loops. Its loading
          // message precedes unserialize; only finish after that callback returns,
          // allowing a subsequent native failure message to reject the restore.
          for (const pending of pendingLoads) {if (pending.observed) {pending.finish();}}
        },
      }]);
    } as RuntimeFactory;
    Object.defineProperty(wrapped, "retromStateRestoreHook", {value: true});
    return wrapped;
  };
  const runtimeDescriptor = Object.getOwnPropertyDescriptor(target, "EJS_Runtime");
  if (runtimeDescriptor && !runtimeDescriptor.configurable) {
    throw new Error("PLAYER_STATE_RESTORE_COMPATIBILITY_UNAVAILABLE");
  }
  let runtimeFactory = target.EJS_Runtime ? wrapRuntime(target.EJS_Runtime) : undefined;
  Object.defineProperty(target, "EJS_Runtime", {
    configurable: true,
    enumerable: runtimeDescriptor?.enumerable ?? true,
    get: () => runtimeFactory,
    set: (factory: RuntimeFactory | undefined) => {
      runtimeDescriptor?.set?.call(target, factory);
      runtimeFactory = wrapRuntime(runtimeDescriptor?.get ? runtimeDescriptor.get.call(target) : factory);
    },
  });

  const originalFetch = target.fetch.bind(target);
  target.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" || input instanceof URL ? String(input) : input.url;
    if (url === versionUrl) {
      return Promise.resolve(new Response(JSON.stringify({current_version: "4.2.3", version: "4.2.3"}), {
        headers: {"Content-Type": "application/json"}, status: 200,
      }));
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  return () => {
    if (!active) {return;}
    active = false;
    target.fetch = originalFetch;
    for (const restore of restorePrototypes.reverse()) {restore();}
    if (managerDescriptor) {Object.defineProperty(target, "EJS_GameManager", managerDescriptor);}
    else {Reflect.deleteProperty(target, "EJS_GameManager");}
    if (runtimeDescriptor) {Object.defineProperty(target, "EJS_Runtime", runtimeDescriptor);}
    else {Reflect.deleteProperty(target, "EJS_Runtime");}
    for (const pending of pendingDelays) {
      target.clearTimeout(pending.timer);
      pending.reject(new Error("PLAYER_SESSION_ENDED"));
    }
    pendingDelays.clear();
    for (const pending of pendingLoads) {pending.finish(new Error("PLAYER_SESSION_ENDED"));}
  };
}
