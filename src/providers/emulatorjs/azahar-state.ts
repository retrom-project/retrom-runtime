type Manager = {
  Module?: {
    _retrom_state_load_begin?: () => void;
    _retrom_state_load_result?: () => number;
    _retrom_async_ops_pending?: () => number;
    retromWhenAsyncifyDone?: () => Promise<unknown>;
  };
  FS?: {writeFile(path: string, bytes: Uint8Array): void; unlink(path: string): void};
  functions?: {loadState(path: string, slot: number): unknown};
  getFrameNum?: () => number;
  toggleMainLoop?: (running: boolean) => void;
  loadExplicitStateAndWait?: (bytes: Uint8Array, timeoutMs?: number) => Promise<void>;
};
type Constructor = {prototype: Manager};
type Realm = Window & {EJS_GameManager?: Constructor};
type IdleWait = () => Promise<void> | undefined;

function createRealmWait(target: Window, signal: AbortSignal | undefined, timeoutCode: string) {
  return (ready: () => boolean, deadline: number) => new Promise<void>((resolve, reject) => {
    let timer: number | undefined;
    const finish = (error?: Error) => {
      if (timer !== undefined) {target.clearTimeout(timer);}
      signal?.removeEventListener("abort", abort);
      if (error) {reject(error);} else {resolve();}
    };
    const abort = () => finish(new Error("PLAYER_SESSION_ENDED"));
    const poll = () => {
      if (signal?.aborted) {abort(); return;}
      try {if (ready()) {finish(); return;}} catch (error) {finish(error as Error); return;}
      if (target.performance.now() >= deadline) {finish(new Error(timeoutCode)); return;}
      timer = target.setTimeout(poll, 16);
    };
    signal?.addEventListener("abort", abort, {once: true}); poll();
  });
}

/** Drain Azahar HLE RunAsync RomFS operations on the JS event loop before pausing.
 * Entering retro_serialize/retro_unserialize while async ops are pending deadlocks
 * citra_libretro's synchronous DrainAsyncOperations busy-loop against pthread Range reads. */
async function drainAzaharAsyncOps(
  manager: Manager,
  wait: (ready: () => boolean, deadline: number) => Promise<void>,
  deadline: number,
  idle?: IdleWait,
) {
  const module = manager.Module;
  const pending = () => Boolean(module?._retrom_async_ops_pending?.());
  for (;;) {
    manager.toggleMainLoop?.(false);
    await idle?.();
    await module?.retromWhenAsyncifyDone?.();
    if (!pending()) {return;}
    manager.toggleMainLoop?.(true);
    await wait(() => !pending(), deadline);
  }
}

export async function readAzaharCheckpoint<TManager extends Manager>(
  manager: TManager | undefined,
  realm: Window,
  paused: boolean,
  idle: IdleWait | undefined,
  signal: AbortSignal | undefined,
  readCheckpoint: (manager: TManager | undefined, paused: boolean) => Promise<Uint8Array | null>,
): Promise<Uint8Array | null> {
  if (!manager) {return null;}
  const wait = createRealmWait(realm, signal, "PLAYER_CHECKPOINT_TIMEOUT");
  const deadline = realm.performance.now() + 15_000;
  try {
    await drainAzaharAsyncOps(manager, wait, deadline, idle);
    return await readCheckpoint(manager, false);
  } finally {
    if (!paused) {manager.toggleMainLoop?.(true);}
  }
}

/** The owned core reports completion from retro_unserialize, including failures
 * after the frontend has emitted its asynchronous "Loading state" message. */
export function installAzaharStateRestore(realm: Window, idle?: IdleWait) {
  const target = realm as Realm, controller = new AbortController();
  const descriptor = Object.getOwnPropertyDescriptor(target, "EJS_GameManager");
  const patched = new Map<Manager, PropertyDescriptor | undefined>();
  const wait = createRealmWait(target, controller.signal, "PLAYER_SAVE_STATE_RESTORE_TIMEOUT");
  const patch = (constructor: Constructor | undefined) => {
    const prototype = constructor?.prototype;
    if (!prototype || patched.has(prototype)) {return;}
    patched.set(prototype, Object.getOwnPropertyDescriptor(prototype, "loadExplicitStateAndWait"));
    prototype.loadExplicitStateAndWait = async function (bytes, timeoutMs = 30_000) {
      const module = this.Module, fs = this.FS, load = this.functions?.loadState;
      if (!module?._retrom_state_load_begin || !module._retrom_state_load_result || !fs ||
        !load || !this.toggleMainLoop || !this.getFrameNum || !bytes.byteLength) {
        throw new Error("PLAYER_STATE_RESTORE_COMPATIBILITY_UNAVAILABLE");
      }
      const now = target.performance.now();
      const deadline = now + timeoutMs;
      const quietFallbackAt = now + Math.min(4_000, timeoutMs / 4);
      const hasAsyncProbe = typeof module._retrom_async_ops_pending === "function";
      let quiescentSince: number | null = null;
      try {
        this.toggleMainLoop(true);
        await wait(() => {
          if (this.getFrameNum!() <= 0) {quiescentSince = null; return false;}
          if (!hasAsyncProbe) {return true;}
          if (module._retrom_async_ops_pending!() !== 0) {quiescentSince = null; return false;}
          const current = target.performance.now();
          quiescentSince ??= current;
          return current >= quietFallbackAt || current - quiescentSince >= 100;
        }, deadline);
        await drainAzaharAsyncOps(this, wait, deadline, idle);
        fs.writeFile("/game.state", new Uint8Array(bytes));
        module._retrom_state_load_begin();
        load.call(this.functions, "game.state", 0);
        this.toggleMainLoop(true);
        await wait(() => {
          const result = module._retrom_state_load_result!();
          if (result === 1) {return true;}
          if (result !== 0) {throw new Error("PLAYER_SAVE_STATE_RESTORE_FAILED");}
          return false;
        }, deadline);
      } finally {
        this.toggleMainLoop(false);
        try {fs.unlink("/game.state");} catch { /* Native loading may already have removed it. */ }
      }
    };
  };
  let current = target.EJS_GameManager; patch(current);
  Object.defineProperty(target, "EJS_GameManager", {configurable: true, enumerable: true,
    get: () => current, set: (constructor: Constructor | undefined) => {
      descriptor?.set?.call(target, constructor);
      current = descriptor?.get ? descriptor.get.call(target) : constructor; patch(current);
    },
  });
  return () => {
    controller.abort();
    for (const [prototype, original] of patched) {
      if (original) {Object.defineProperty(prototype, "loadExplicitStateAndWait", original);}
      else {Reflect.deleteProperty(prototype, "loadExplicitStateAndWait");}
    }
    if (descriptor) {Object.defineProperty(target, "EJS_GameManager", descriptor);}
    else {Reflect.deleteProperty(target, "EJS_GameManager");}
  };
}
