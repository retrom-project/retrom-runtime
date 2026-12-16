import {runInNewContext} from "node:vm";
import {afterEach, expect, it, vi} from "vitest";
import {mountOpenBOR} from "../src/openbor/adapter.js";
import {encodeSave} from "../src/openbor/save.js";
const mocks = vi.hoisted(() => ({factory: vi.fn(), openPakRange: vi.fn(), dispose: vi.fn()}));
vi.mock("../src/openbor/module.js", () => ({loadModule: async () => mocks.factory}));
vi.mock("../src/openbor/fetch.js", () => ({openPakRange: mocks.openPakRange, pakRangeBlockBytes: 256 * 1024}));
vi.mock("../src/openbor/input.js", () => ({installInput: () => ({dispose: mocks.dispose, pause: vi.fn(), resume: vi.fn()})}));
afterEach(() => {vi.clearAllMocks(); document.body.replaceChildren();});
it("mounts PAK via Asyncify Range virtual FS, restores saves into the core realm, and disposes cleanly", async () => {
  const foreign = runInNewContext("({Uint8Array, ArrayBuffer})") as typeof globalThis;
  const realm = Object.create(window) as Window;
  Object.defineProperty(realm, "Uint8Array", {value: foreign.Uint8Array});
  const target = document.createElement("div"); document.body.append(target);
  const writes = new Map<string, Uint8Array>();
  const nodes = new Map<string, {usedBytes: number; stream_ops: Record<string, unknown>}>();
  const fs = {
    mkdirTree: vi.fn(),
    writeFile: (path: string, data: Uint8Array) => {
      if (!(data.buffer instanceof foreign.ArrayBuffer)) {throw new Error("Unsupported data type");}
      writes.set(path, data);
      nodes.set(path, {usedBytes: data.byteLength, stream_ops: {}});
    },
    lookupPath: (path: string) => ({node: nodes.get(path)!}),
    readdir: (path: string) => [...writes.keys()].filter(name => name.startsWith(path + "/")).map(name => name.slice(path.length + 1)),
    readFile: (path: string) => writes.get(path)!,
    stat: (path: string) => ({size: writes.get(path)!.length, mode: 1}),
    isFile: (mode: number) => mode === 1,
  };
  let onExit = (_code: number) => undefined, stopRequested = false;
  let resolveAsyncifyDone!: () => void;
  const asyncifyDonePromise = new Promise<void>(resolve => {resolveAsyncifyDone = resolve;});
  const asyncify = {state: 0, State: {Normal: 0, Unwinding: 1, Rewinding: 2}, handleSleep: vi.fn()};
  const heap = new Uint8Array(64);
  const core = {
    FS: fs, HEAPU8: heap, retromAbi: "openbor-host-v1", retromFrames: 2, retromKeys: [],
    retromStopped: false, retromStop: () => {stopRequested = true; resolveAsyncifyDone();},
    retromDispose: vi.fn().mockResolvedValue(undefined),
    retromSetPaused: vi.fn().mockResolvedValue(undefined),
    retromContentIOAsyncify: () => asyncify,
    retromWhenAsyncifyDone: vi.fn(() => asyncifyDonePromise),
    callMain: vi.fn(() => {
      expect([...writes.keys()]).toEqual(["/Paks/game.pak", "/Saves/game.sav"]);
      expect(writes.get("/Paks/game.pak")!.byteLength).toBe(0);
      expect(nodes.get("/Paks/game.pak")!.usedBytes).toBe(1024);
    }),
  };
  const pakDispose = vi.fn().mockResolvedValue(undefined);
  const pakIdle = vi.fn().mockResolvedValue(undefined);
  const pakRange = {
    sizeBytes: 1024, canSuspend: true,
    read: vi.fn((pos: number, len: number) => new Uint8Array(len).fill(pos & 0xff)),
    begin: vi.fn(), end: vi.fn(), fail: vi.fn(), idle: pakIdle, dispose: pakDispose,
  };
  mocks.factory.mockImplementation(async (options) => {onExit = options.onExit; return core;});
  mocks.openPakRange.mockResolvedValue(pakRange);
  const identity = "a".repeat(64);
  const runtime = await mountOpenBOR({pak: {url: "/game.pak", sizeBytes: 1024, sha256: identity}, runtimeBaseUrl: "/assets/"},
    target, realm, encodeSave(identity, [["game.sav", Uint8Array.of(4, 5)]]), vi.fn(), vi.fn());
  expect(core.callMain).toHaveBeenCalledWith(["/Paks/game.pak"]);
  expect(Array.from(writes.get("/Saves/game.sav")!)).toEqual([4, 5]);
  // Exercise virtual stream_ops.read on /Paks/game.pak
  const readFn = nodes.get("/Paks/game.pak")!.stream_ops.read as (s: unknown, b: Uint8Array, o: number, l: number, p: number) => number;
  expect(readFn({}, heap, 4, 8, 12)).toBe(8);
  expect(Array.from(heap.subarray(4, 12))).toEqual(Array(8).fill(12));
  // Pause must not deadlock on Asyncify.whenDone() while the main loop is still yielding frames
  await runtime.pause();
  expect(pakIdle).toHaveBeenCalled();
  expect(core.retromWhenAsyncifyDone).not.toHaveBeenCalled();
  expect(runtime.getCheckpointAvailability()).toMatchObject({available: false, blocker: "UNCHANGED"});
  fs.writeFile("/Saves/game.sav", new foreign.Uint8Array([6, 7]));
  expect(runtime.getCheckpointAvailability()).toMatchObject({available: true, save: {dataKind: "PROGRESS"}});
  const checkpoint = await runtime.checkpoint();
  await runtime.acknowledgeCheckpoint?.(checkpoint);
  expect(runtime.getCheckpointAvailability()).toMatchObject({available: false, blocker: "UNCHANGED"});
  const exiting = runtime.exit();
  expect(runtime.exit()).toBe(exiting); expect(stopRequested).toBe(true);
  expect(core.retromDispose).not.toHaveBeenCalled();
  onExit(0);
  const expectedExit = Object.assign(new Event("unhandledrejection", {cancelable: true}), {
    reason: {name: "ExitStatus", status: 0, message: "Program terminated with exit(0)"},
  });
  realm.dispatchEvent(expectedExit);
  expect(expectedExit.defaultPrevented).toBe(true);
  const unexpectedExit = Object.assign(new Event("unhandledrejection", {cancelable: true}), {
    reason: {name: "ExitStatus", status: 1},
  });
  realm.dispatchEvent(unexpectedExit);
  expect(unexpectedExit.defaultPrevented).toBe(false);
  await exiting;
  expect(core.retromWhenAsyncifyDone).toHaveBeenCalledOnce();
  expect(runtime.getCheckpointAvailability()).toMatchObject({available: false, blocker: "NOT_READY"});
  expect(mocks.dispose).toHaveBeenCalledOnce();
  expect(core.retromDispose).toHaveBeenCalledOnce();
  expect(pakDispose).toHaveBeenCalledOnce();
  expect(target.children).toHaveLength(0);
  const lateEvent = Object.assign(new Event("unhandledrejection", {cancelable: true}), {reason: expectedExit.reason});
  realm.dispatchEvent(lateEvent);
  expect(lateEvent.defaultPrevented).toBe(false);
});

it("disposes opened PAK range reader when aborted immediately after openPakRange", async () => {
  const target = document.createElement("div"); document.body.append(target);
  const pakDispose = vi.fn().mockResolvedValue(undefined);
  const controller = new AbortController();
  mocks.openPakRange.mockImplementation(async () => {
    controller.abort();
    return {
      sizeBytes: 1024, canSuspend: true,
      read: vi.fn(), begin: vi.fn(), end: vi.fn(), fail: vi.fn(),
      idle: vi.fn().mockResolvedValue(undefined), dispose: pakDispose,
    };
  });
  await expect(mountOpenBOR(
    {pak: {url: "/game.pak", sizeBytes: 1024, sha256: "a".repeat(64)}, runtimeBaseUrl: "/assets/"},
    target, window, null, vi.fn(), vi.fn(), controller.signal,
  )).rejects.toThrow();
  expect(pakDispose).toHaveBeenCalledOnce();
});
