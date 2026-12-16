import {afterEach, expect, it, vi} from "vitest";
import {installAzaharStateRestore, readAzaharCheckpoint} from "./azahar-state.js";
afterEach(() => {vi.useRealTimers(); Reflect.deleteProperty(window, "EJS_GameManager");});

it.each([1, -1])("waits for actual native restore receipt %s instead of startup or loading logs", async (outcome) => {
  vi.useFakeTimers(); let receipt = 0, frame = 0;
  const cleanup = installAzaharStateRestore(window), writes: number[] = [];
  const unlink = vi.fn();
  class Manager {
    Module = {_retrom_state_load_begin: () => {receipt = 0;}, _retrom_state_load_result: () => receipt};
    FS = {writeFile: () => {writes.push(frame);}, unlink};
    functions = {loadState: () => {window.setTimeout(() => {receipt = outcome;}, 100);}};
    getFrameNum() {return frame;}
    toggleMainLoop(running: boolean) {if (running && !frame) {window.setTimeout(() => {frame = 1;}, 10);}}
  }
  Reflect.set(window, "EJS_GameManager", Manager);
  const manager = new Manager() as Manager & {loadExplicitStateAndWait: (bytes: Uint8Array) => Promise<void>};
  const pending = manager.loadExplicitStateAndWait(Uint8Array.of(1)); let done = false;
  void pending.then(() => {done = true;}, () => {done = true;});
  const result = outcome === 1 ? expect(pending).resolves.toBeUndefined()
    : expect(pending).rejects.toThrow("PLAYER_SAVE_STATE_RESTORE_FAILED");
  await vi.advanceTimersByTimeAsync(60); expect(done).toBe(false); expect(writes).toEqual([1]);
  await vi.runAllTimersAsync(); await result; expect(unlink).toHaveBeenCalledWith("/game.state");
  cleanup(); expect(vi.getTimerCount()).toBe(0);
});
it("cancels a pending native restore and restores the manager prototype", async () => {
  vi.useFakeTimers(); const cleanup = installAzaharStateRestore(window);
  class Manager {
    Module = {_retrom_state_load_begin: vi.fn(), _retrom_state_load_result: () => 0};
    FS = {writeFile: vi.fn(), unlink: vi.fn()}; functions = {loadState: vi.fn()};
    getFrameNum() {return 1;} toggleMainLoop = vi.fn();
  }
  Reflect.set(window, "EJS_GameManager", Manager);
  const manager = new Manager() as Manager & {loadExplicitStateAndWait: (bytes: Uint8Array) => Promise<void>};
  const pending = expect(manager.loadExplicitStateAndWait(Uint8Array.of(1))).rejects.toThrow("PLAYER_SESSION_ENDED");
  await vi.advanceTimersByTimeAsync(20); cleanup(); await pending;
  expect(manager.toggleMainLoop).toHaveBeenLastCalledWith(false);
  expect(Reflect.has(Manager.prototype, "loadExplicitStateAndWait")).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it("drains pending Azahar async ops before restore and checkpoint capture without deadlocking", async () => {
  vi.useFakeTimers();
  let pendingOps = 1, receipt = 0, running = false;
  const events: string[] = [];
  const idle = vi.fn(async () => {events.push("idle");});
  const asyncifyDone = vi.fn(async () => {events.push("asyncify");});
  const cleanup = installAzaharStateRestore(window, idle);
  class Manager {
    Module = {
      _retrom_state_load_begin: () => {receipt = 0; events.push("begin");},
      _retrom_state_load_result: () => receipt,
      _retrom_async_ops_pending: () => pendingOps,
      retromWhenAsyncifyDone: asyncifyDone,
    };
    FS = {writeFile: () => {events.push(`write:${pendingOps}`);}, unlink: vi.fn()};
    functions = {loadState: () => {events.push("load"); window.setTimeout(() => {receipt = 1;}, 20);}};
    getFrameNum() {return 1;}
    toggleMainLoop(value: boolean) {
      running = value;
      if (value && pendingOps) {window.setTimeout(() => {pendingOps = 0;}, 30);}
    }
  }
  Reflect.set(window, "EJS_GameManager", Manager);
  const manager = new Manager() as Manager & {loadExplicitStateAndWait: (bytes: Uint8Array) => Promise<void>};
  const restoring = manager.loadExplicitStateAndWait(Uint8Array.of(9));
  await vi.advanceTimersByTimeAsync(20);
  expect(events).toEqual([]); // still waiting for pendingOps -> 0
  await vi.advanceTimersByTimeAsync(400);
  await restoring;
  expect(events).toEqual(["idle", "asyncify", "write:0", "begin", "load"]);

  // Checkpoint capture while running with pending async op pumps main loop until quiescent, pauses, reads, and resumes
  pendingOps = 1;
  running = true;
  const capture = readAzaharCheckpoint(manager, window, false, idle, undefined, async (_mgr, paused) => {
    expect(paused).toBe(false);
    expect(running).toBe(false);
    expect(pendingOps).toBe(0);
    return Uint8Array.of(7, 8);
  });
  await vi.advanceTimersByTimeAsync(200);
  expect(Array.from((await capture)!)).toEqual([7, 8]);
  expect(running).toBe(true);
  cleanup();
});
