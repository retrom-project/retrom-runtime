import {afterEach, expect, it, vi} from "vitest";
import {rangePolicy} from "../provider/content-policies.js";
import {decodeStoredCheckpoint, encodeStoredCheckpoint} from "../provider/checkpoint-storage.js";
import {contentHash} from "../runtime/identity.js";
import {mountCatSystem2, type CatSystem2Parameters} from "./adapter.js";
import type {CatSystem2Core, CatSystem2Engine} from "./core.js";
import {catsystem2GameSaveFormat, decodeCatSystem2GameSave, encodeCatSystem2GameSave} from "./game-save.js";
import {catSystem2NativeSaves} from "./native-saves.js";

const index = {schemaVersion: 1, files: [{path: "game.exe", sizeBytes: 10, sha256: "a".repeat(64),
  mediaType: "application/octet-stream", url: "/fixture/game.exe"}]};
const contentDigest = contentHash(index.files.map(file => ({...file, name: file.path, logicalKey: file.path})), "TREE");
const storageNamespace = `33333333-3333-4333-8333-333333333333:PRODUCT:${contentDigest}`;
const slot = {path: "save5000.dat", bytes: Uint8Array.of(0x43, 0x53, 0x53, 0, 15), createdMs: 1, accessedMs: 2,
  modifiedMs: 3, attributes: 0x80};
const saveControls = {dataKind: "PROGRESS", capture: "IN_GAME", restore: "IN_GAME", captureAvailable: false};

function fixture(scopedCore = true, preloaded = false, signal?: AbortSignal, parameters: Partial<CatSystem2Parameters> = {}) {
  const target = document.createElement("div");
  document.body.append(target);
  let next: FrameRequestCallback | null = null;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => {next = callback; return 1;});
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {next = null;});
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(index)));
  const input = {configuration: {keys: {enableJoypad: 1}}, gamepad: vi.fn(), releaseAll: vi.fn(),
    acceptsKeyboard: vi.fn(() => true), keyboard: vi.fn()};
  const native = {progress: false, revision: "0", slotRevision: "0", busy: false};
  const seeded = {revision: null as string | null};
  const nativeFiles = [{...slot}];
  const engine = {inputBindings: input, initialize: vi.fn(async () => {}), dispose: vi.fn(async () => {}),
    render: vi.fn(async () => {}), step: vi.fn(async () => {}), cancelHostModal: vi.fn(), pointerButton: vi.fn(),
    beginFrameWait: vi.fn<() => object | null>(() => null), frameWaitTime: vi.fn(() => 321), suspendFramePacing: vi.fn(),
    gameSaveStatus: vi.fn(() => ({...native})),
    exportGameSave: vi.fn(async (_options?: {signal?: AbortSignal}) => native.progress ? {files: nativeFiles, revision: native.revision} : null)};
  const prepareBrowserModules = vi.fn(async (): Promise<{close(): void} | undefined> => undefined);
  const openGame = vi.fn(async () => {});
  const construct = vi.fn();
  const gameConstruct = vi.fn();
  const setup = {reportExit: vi.fn(), engine, native, seeded, nativeFiles, prepareBrowserModules, openGame, construct, gameConstruct, input, target,
    async tick(time: number) {const callback = next; next = null; callback?.(time); await new Promise(resolve => setTimeout(resolve, 0));},
    modules: {CatSystem2: class {
      constructor(options: {storageNamespace: string}) {
        construct(options);
        return {...engine, storageNamespace: scopedCore ? options.storageNamespace : undefined,
          get importedGameSaveRevision() {return seeded.revision;}};
      }
    }, GameFiles: class {open = openGame; constructor(...args: unknown[]) {gameConstruct(...args);}}, RangeFile: class {}, prepareBrowserModules} as unknown as CatSystem2Core,
  };
  const audio = {state: "running" as AudioContextState, suspend: vi.fn(async () => {audio.state = "suspended";}),
    resume: vi.fn(async () => {audio.state = "running";}), close: vi.fn(async () => {audio.state = "closed";})};
  const session = {preloaded, inputPolicy: () => rangePolicy("ASYNC", 256), open: vi.fn(), materialize: vi.fn(), closeFile: vi.fn()};
  return {...setup, audio, session, mount: (restore: Uint8Array | null = null) => mountCatSystem2({
    indexURL: "/fixture/index", indexDigest: contentDigest, contentDigest, runtimeBaseURL: "/runtime/assets/catsystem2_web/", storageNamespace, ...parameters,
  }, target, window, restore, {assetIndex: {}, contentSession: session, signal}, setup.reportExit, {
    load: async () => setup.modules, audio: () => audio as unknown as AudioContext,
  })};
}

afterEach(() => {document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals();});

it("passes selected overlay resources, engine and font to the core and scopes exported native saves", async () => {
  const overlayRoot = ".retrom/patches/chs", overlayFontPath = `${overlayRoot}/font.otf`;
  const textCodepagePath = `${overlayRoot}/metadata/text-codepage.bin`;
  const f = fixture(true, false, undefined, {overlayRoot, overlayFontPath, textCodepagePath, enginePath: "game.exe", textEncoding: "gbk"});
  const player = await f.mount();
  expect(f.gameConstruct.mock.lastCall?.[1]).toMatchObject({identity: contentDigest, overlayRoots: [overlayRoot],
    overlayFontPath, textCodepagePath, enginePath: "game.exe"});
  expect(f.construct.mock.lastCall?.[0]).toMatchObject({textEncoding: "gbk"});
  f.native.progress = true; f.native.revision = "saved";
  const checkpoint = await player.checkpoint!();
  expect(decodeCatSystem2GameSave(checkpoint.bytes, `${contentDigest}:${overlayRoot}`)).toEqual([slot]);
  expect(() => decodeCatSystem2GameSave(checkpoint.bytes, contentDigest)).toThrow("RUNTIME_CATSYSTEM2_SAVE_INVALID");
  await player.exit();
});

it("transports actual wait leases on count0 callbacks and suspends only after inflight presentation", async () => {
  const f = fixture();
  let sequence = 0;
  f.engine.beginFrameWait.mockImplementation(() => Object.freeze({sequence: ++sequence}));
  const player = await f.mount();
  expect(f.construct.mock.lastCall?.[0]).toMatchObject({frameSource: {now: expect.any(Function)}});
  expect(f.engine.beginFrameWait).toHaveBeenCalledOnce();
  const first = f.engine.beginFrameWait.mock.results[0]?.value;
  await f.tick(16);
  expect(f.engine.step).toHaveBeenLastCalledWith(1, first, 321);
  const second = f.engine.beginFrameWait.mock.results[1]?.value;
  await f.tick(17);
  expect(f.engine.step).toHaveBeenLastCalledWith(0, second, 321);
  expect(f.engine.frameWaitTime).toHaveBeenNthCalledWith(1, first);
  expect(f.engine.frameWaitTime).toHaveBeenNthCalledWith(2, second);
  expect(f.engine.render).toHaveBeenCalledTimes(3);
  let finish: () => void = () => {};
  f.engine.render.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
  await f.tick(34);
  const paused = player.pause?.();
  expect(f.engine.suspendFramePacing).not.toHaveBeenCalled();
  finish(); await paused;
  expect(f.engine.suspendFramePacing).toHaveBeenCalledOnce();
  const before = f.engine.beginFrameWait.mock.calls.length;
  await player.resume?.();
  expect(f.engine.beginFrameWait).toHaveBeenCalledTimes(before + 1);
  await player.exit();
});

it("exports original save files through one Provider gzip and installs them before the next game's first frame", async () => {
  const first = fixture(), player = await first.mount();
  expect(player.getCheckpointAvailability()).toEqual({available: false, blocker: "NO_SAVE", save: saveControls});
  await expect(player.checkpoint()).rejects.toThrow("RUNTIME_CATSYSTEM2_SAVE_UNAVAILABLE");
  Object.assign(first.native, {progress: true, revision: "1"});
  expect(player.getCheckpointAvailability()).toEqual({available: true, blocker: null, revision: "1", save: saveControls});
  await expect(player.checkpoint({intent: "CAPTURE"})).rejects.toThrow("RUNTIME_CATSYSTEM2_SAVE_UNAVAILABLE");
  const captured = await player.checkpoint({intent: "EXPORT"});
  expect(captured.format).toBe(catsystem2GameSaveFormat);
  expect(decodeCatSystem2GameSave(captured.bytes, contentDigest)).toEqual([slot]);
  const format = `${captured.format}-storage-v1`;
  const stored = await encodeStoredCheckpoint(captured.bytes, format, 1024);
  expect(stored.subarray(0, 2)).toEqual(Uint8Array.of(0x1f, 0x8b));
  await player.exit();
  const second = fixture();
  second.engine.initialize.mockImplementationOnce(async () => {
    Object.assign(second.native, {progress: true, revision: "restored"});
    second.seeded.revision = "restored";
  });
  second.engine.render.mockImplementationOnce(async () => {
    expect(second.engine.initialize).toHaveBeenCalledOnce();
  });
  const restored = await second.mount(await decodeStoredCheckpoint(stored, format, 1024));
  expect(second.engine.initialize).toHaveBeenCalledWith({gameSave: [slot], signal: expect.any(AbortSignal)});
  expect(restored.getCheckpointAvailability()).toEqual({available: false, blocker: "UNCHANGED", save: saveControls});
  await restored.exit();
});

it("rejects a mismatched payload before starting a native world", async () => {
  const f = fixture();
  await expect(f.mount(encodeCatSystem2GameSave("b".repeat(64), [slot]))).rejects.toThrow("RUNTIME_CATSYSTEM2_SAVE_INVALID");
  expect(f.engine.initialize).not.toHaveBeenCalled();
});

it("does not initialize a core that would open unscoped browser storage", async () => {
  const f = fixture(false);
  await expect(f.mount()).rejects.toThrow("RUNTIME_CATSYSTEM2_ABI_MISMATCH");
  expect(f.engine.initialize).not.toHaveBeenCalled();
});

it("prepares the browser dependency instances before starting a preloaded game", async () => {
  const cold = fixture();
  await (await cold.mount()).exit();
  expect(cold.prepareBrowserModules).not.toHaveBeenCalled();
  expect(cold.construct.mock.lastCall?.[0]).not.toHaveProperty("prepareSceneWorkers");
  const preloaded = fixture(true, true);
  const sceneWorkers = {close: vi.fn()};
  preloaded.prepareBrowserModules.mockResolvedValueOnce(sceneWorkers);
  preloaded.engine.initialize.mockImplementation(async () => {
    expect(preloaded.prepareBrowserModules).toHaveBeenCalledOnce();
  });
  await (await preloaded.mount()).exit();
  expect(preloaded.prepareBrowserModules).toHaveBeenCalledExactlyOnceWith({signal: undefined, prepareSceneWorkers: true});
  expect(preloaded.construct.mock.lastCall?.[0]).toMatchObject({prepareSceneWorkers: false, sceneWorkers});
  expect(sceneWorkers.close).not.toHaveBeenCalled();
});

it("closes prepared workers when game opening fails before engine ownership", async () => {
  const f = fixture(true, true), sceneWorkers = {close: vi.fn()};
  f.prepareBrowserModules.mockResolvedValueOnce(sceneWorkers);
  f.openGame.mockRejectedValueOnce(new Error("game could not open"));
  await expect(f.mount()).rejects.toThrow("game could not open");
  expect(f.construct).not.toHaveBeenCalled();
  expect(sceneWorkers.close).toHaveBeenCalledOnce();
});

it("closes any prepared workers delivered after startup was cancelled", async () => {
  const controller = new AbortController(), sceneWorkers = {close: vi.fn()};
  const f = fixture(true, true, controller.signal);
  let resolve: (value: typeof sceneWorkers) => void = () => {};
  f.prepareBrowserModules.mockImplementationOnce(() => new Promise(settle => {resolve = settle;}));
  const mounting = expect(f.mount()).rejects.toThrow("CONTENT_IO_ABORTED");
  await vi.waitFor(() => expect(f.prepareBrowserModules).toHaveBeenCalledOnce());
  controller.abort();
  await mounting;
  resolve(sceneWorkers);
  await vi.waitFor(() => expect(sceneWorkers.close).toHaveBeenCalledOnce());
  expect(f.construct).not.toHaveBeenCalled();
});

it("restores only files and uses fresh physical devices in the next native game", async () => {
  const first = fixture();
  first.input.configuration.keys.enableJoypad = 0;
  const buttons = Array.from({length: 16}, (_, index) => ({pressed: index === 0 || index === 13}));
  vi.stubGlobal("navigator", {getGamepads: () => [{connected: true, mapping: "standard", axes: [0, 0], buttons}]});
  const player = await first.mount();
  await first.tick(16);
  const pressed = first.input.keyboard.mock.calls.map(([event]) => event.code);
  expect(pressed).toEqual(["RetromGamepad40", "RetromGamepad13"]);
  Object.assign(first.native, {progress: true, revision: "1"});
  const captured = await player.checkpoint();
  await player.exit();
  buttons[0].pressed = false; buttons[13].pressed = false;

  const next = fixture();
  next.input.configuration.keys.enableJoypad = 0;
  next.seeded.revision = "0";
  const restored = await next.mount(captured.bytes);
  expect(next.engine.initialize).toHaveBeenCalledWith({gameSave: [slot], signal: expect.any(AbortSignal)});
  expect(next.input.releaseAll).not.toHaveBeenCalled();
  await next.tick(16);
  expect(next.input.keyboard).not.toHaveBeenCalled();
  buttons[0].pressed = true;
  await next.tick(32);
  expect(next.input.keyboard).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({keyCode: 13}), true);
  await restored.exit();
});

it("only acknowledges the exact exported revision after host durability and retains newer writes", async () => {
  const f = fixture(), player = await f.mount();
  Object.assign(f.native, {progress: true, revision: "first"});
  const first = await player.checkpoint();
  expect(player.getCheckpointAvailability()).toMatchObject({available: true, revision: "first"});
  Object.assign(f.native, {revision: "second"});
  f.nativeFiles[0] = {...slot, bytes: Uint8Array.of(0x43, 0x53, 0x53, 0, 18)};
  const second = await player.checkpoint();
  await player.acknowledgeCheckpoint?.(first);
  expect(player.getCheckpointAvailability()).toMatchObject({available: true, revision: "second"});
  await player.acknowledgeCheckpoint?.(second);
  await player.acknowledgeCheckpoint?.(first);
  expect(player.getCheckpointAvailability()).toMatchObject({available: false, blocker: "UNCHANGED"});
  await player.exit();
});

it("keeps progress written by the original startup after the selected save was seeded", async () => {
  const f = fixture();
  f.engine.initialize.mockImplementationOnce(async () => {
    Object.assign(f.native, {progress: true, revision: "first-boot-write"});
    f.seeded.revision = "selected-save-seed";
  });
  const player = await f.mount(encodeCatSystem2GameSave(contentDigest, [slot]));
  expect(player.getCheckpointAvailability()).toMatchObject({available: true, revision: "first-boot-write"});
  const exported = await player.checkpoint({intent: "EXPORT"});
  await player.acknowledgeCheckpoint?.(exported);
  expect(player.getCheckpointAvailability()).toMatchObject({available: false, blocker: "UNCHANGED"});
  await player.exit();
});

it("reports BUSY throughout the core's save operation before revealing committed progress", async () => {
  const f = fixture(), player = await f.mount();
  f.native.busy = true;
  expect(player.getCheckpointAvailability()).toEqual({available: false, blocker: "BUSY", save: saveControls});
  await expect(player.checkpoint()).rejects.toThrow("RUNTIME_CATSYSTEM2_SAVE_UNAVAILABLE");
  expect(f.engine.exportGameSave).not.toHaveBeenCalled();
  Object.assign(f.native, {busy: false, progress: true, revision: "committed"});
  expect(player.getCheckpointAvailability()).toEqual({available: true, blocker: null, revision: "committed", save: saveControls});
  await player.exit();
});

it("cancels an export and awaits its release before disposing the engine", async () => {
  const f = fixture(), player = await f.mount();
  Object.assign(f.native, {progress: true, revision: "1"});
  let released = false;
  f.engine.exportGameSave.mockImplementationOnce(options => new Promise((_, reject) => {
    const signal = options!.signal!;
    signal.addEventListener("abort", () => {released = true; reject(signal.reason);}, {once: true});
  }));
  f.engine.dispose.mockImplementationOnce(async () => {expect(released).toBe(true);});
  const capture = expect(player.checkpoint()).rejects.toThrow();
  await vi.waitFor(() => expect(f.engine.exportGameSave).toHaveBeenCalledOnce());
  await Promise.all([player.exit(), player.exit(), capture]);
  expect(f.engine.dispose).toHaveBeenCalledOnce();
});

it("reports a native ending once with the latest committed and unsynchronized slot files", async () => {
  const f = fixture(), player = await f.mount();
  Object.assign(f.native, {progress: true, revision: "latest"});
  const onClosed = f.construct.mock.lastCall?.[0].onClosed;
  onClosed(); onClosed();
  await vi.waitFor(() => expect(f.reportExit).toHaveBeenCalledOnce());
  const saved = f.reportExit.mock.lastCall?.[0];
  expect(saved.screenshot).toBeNull();
  expect(decodeCatSystem2GameSave(saved.checkpoint.bytes, contentDigest)).toEqual([slot]);
  await player.exit();
});

it("finishes a native ending without creating a save when no native progress exists", async () => {
  const f = fixture(), player = await f.mount();
  f.construct.mock.lastCall?.[0].onClosed();
  await vi.waitFor(() => expect(f.reportExit).toHaveBeenCalledOnce());
  expect(f.engine.exportGameSave).not.toHaveBeenCalled();
  expect(f.reportExit).toHaveBeenCalledWith();
  await player.exit();
});

it("cancels an in-flight native dialog and waits for its frame before disposing once", async () => {
  const f = fixture();
  let finishFrame: (() => void) | undefined;
  let settled = false;
  f.engine.step.mockImplementationOnce(async () => {
    await new Promise<void>(resolve => {finishFrame = resolve;});
    settled = true;
  });
  f.engine.cancelHostModal.mockImplementationOnce(() => finishFrame?.());
  f.engine.dispose.mockImplementationOnce(async () => {expect(settled).toBe(true);});
  const player = await f.mount();
  await f.tick(16);
  expect(f.engine.step).toHaveBeenCalledOnce();
  const closing = player.exit(), duplicate = player.exit();
  await Promise.resolve();
  expect(f.engine.cancelHostModal).toHaveBeenCalledOnce();
  await Promise.all([closing, duplicate]);
  expect(f.engine.dispose).toHaveBeenCalledOnce();
});

it("delivers D-pad and confirm to distinct native inputs and releases the device on exit", async () => {
  const f = fixture();
  const buttons = Array.from({length: 16}, (_, index) => ({pressed: index === 0 || index === 13}));
  vi.stubGlobal("navigator", {getGamepads: () => [{connected: true, mapping: "standard", axes: [0, 0], buttons}]});
  const player = await f.mount();
  await f.tick(16);
  const pads = f.input.gamepad.mock.lastCall?.[0];
  expect(pads).toEqual([{connected: true, axes: [0, 1], buttons: expect.any(Array)}]);
  expect(pads[0].buttons[0].pressed).toBe(true);
  expect(pads[0].buttons[13].pressed).toBe(false);
  await Promise.all([player.exit(), player.exit()]);
  expect(f.input.releaseAll).toHaveBeenCalledOnce();
  expect(f.engine.dispose).toHaveBeenCalledOnce();
  expect(f.target.querySelector("canvas")).toBeNull();
  expect(player.getCheckpointAvailability()).toEqual({available: false, blocker: "NOT_READY", save: saveControls});
});

it("uses only the game's keyboard input for a pad with native joypad preference disabled", async () => {
  const f = fixture();
  f.input.configuration.keys.enableJoypad = 0;
  const buttons = Array.from({length: 16}, (_, index) => ({pressed: index === 0 || index === 13}));
  vi.stubGlobal("navigator", {getGamepads: () => [{connected: true, mapping: "standard", axes: [0, 0], buttons}]});
  const player = await f.mount();
  await f.tick(16);
  expect(f.input.gamepad).not.toHaveBeenCalled();
  expect(f.input.keyboard.mock.calls.map(([event, pressed]) => [event.keyCode, pressed])).toEqual([[40, true], [13, true]]);
  window.document.dispatchEvent(new KeyboardEvent("keydown", {code: "Enter"}));
  const physical = f.input.keyboard.mock.lastCall?.[0];
  buttons[13].pressed = false; buttons[0].pressed = false;
  await f.tick(32);
  const released = f.input.keyboard.mock.lastCall?.[0];
  expect(physical.code).toBe("Enter");
  expect(released.code).not.toBe(physical.code);
  expect(released.keyCode).toBe(13);
  await player.exit();
});

it("marks savegen-only exports screenshot UNCHANGED while capturing screenshots for new or updated player slots", async () => {
  const f = fixture(), player = await f.mount();
  const indexFile = {path: "savegen.dat", bytes: Uint8Array.of(0x43, 0x53, 0x53, 0, 1), createdMs: 1, accessedMs: 2, modifiedMs: 3, attributes: 0x80};
  f.nativeFiles.splice(0, f.nativeFiles.length, {...slot}, {...indexFile});
  Object.assign(f.native, {progress: true, revision: "slot-1"});
  const first = await player.checkpoint({intent: "EXPORT"});
  expect(first.screenshot).toBeUndefined();
  await player.acknowledgeCheckpoint?.(first);

  f.nativeFiles.splice(0, f.nativeFiles.length, {...slot}, {...indexFile, bytes: Uint8Array.of(0x43, 0x53, 0x53, 0, 2)});
  Object.assign(f.native, {revision: "index-only"});
  const indexOnly = await player.checkpoint({intent: "EXPORT"});
  expect(indexOnly.screenshot).toBe("UNCHANGED");
  await player.acknowledgeCheckpoint?.(indexOnly);

  f.nativeFiles.splice(0, f.nativeFiles.length, {...slot, bytes: Uint8Array.of(0x43, 0x53, 0x53, 0, 99)}, {...indexFile, bytes: Uint8Array.of(0x43, 0x53, 0x53, 0, 3)});
  Object.assign(f.native, {revision: "slot-2"});
  const updatedSlot = await player.checkpoint({intent: "EXPORT"});
  expect(updatedSlot.screenshot).toBeUndefined();
  await player.exit();

  const restored = fixture();
  restored.engine.initialize.mockImplementationOnce(async () => {
    Object.assign(restored.native, {progress: true, revision: "boot-index-write"});
    restored.seeded.revision = "restored-seed";
    restored.nativeFiles.splice(0, restored.nativeFiles.length, {...slot}, {...indexFile, bytes: Uint8Array.of(0x43, 0x53, 0x53, 0, 9)});
  });
  const resumed = await restored.mount(encodeCatSystem2GameSave(contentDigest, [slot, indexFile]));
  const bootExport = await resumed.checkpoint({intent: "EXPORT"});
  expect(bootExport.screenshot).toBe("UNCHANGED");
  await resumed.exit();
});

it("does not intercept F12 browser DevTools key so boss-key minimize cannot freeze games", async () => {
  const f = fixture(), player = await f.mount();
  const down = new KeyboardEvent("keydown", {code: "F12", key: "F12", keyCode: 123, cancelable: true});
  const up = new KeyboardEvent("keyup", {code: "F12", key: "F12", keyCode: 123, cancelable: true});
  window.document.dispatchEvent(down);
  window.document.dispatchEvent(up);
  expect(down.defaultPrevented).toBe(false);
  expect(up.defaultPrevented).toBe(false);
  expect(f.input.keyboard).not.toHaveBeenCalled();
  await player.exit();
});

it("exits cleanly mid-frame with an unsettled pacing dispatch without calling suspendFramePacing", async () => {
  const f = fixture();
  let pendingDispatch = false;
  let releaseStep: (() => void) | undefined;
  f.engine.beginFrameWait.mockImplementation(() => Object.freeze({}));
  f.engine.step.mockImplementationOnce(async () => {
    pendingDispatch = true;
    await new Promise<void>(resolve => {releaseStep = resolve;});
  });
  f.engine.render.mockImplementation(async () => {pendingDispatch = false;});
  f.engine.suspendFramePacing.mockImplementation(() => {
    if (pendingDispatch) {throw new Error("Native pacing suspension requires a settled dispatch");}
  });
  const player = await f.mount();
  await f.tick(16);
  expect(pendingDispatch).toBe(true);
  const exiting = player.exit();
  releaseStep?.();
  await expect(exiting).resolves.toBeUndefined();
  expect(f.engine.suspendFramePacing).not.toHaveBeenCalled();
  expect(f.engine.dispose).toHaveBeenCalledOnce();
});

it("keeps mounted content readable during engine.dispose() teardown before closing project readers", async () => {
  const f = fixture();
  let mountedFile: {read(offset: number, count: number): Promise<Uint8Array>} | undefined;
  let closed = false;
  f.session.open.mockResolvedValue({id: "r1", size: 10, read: vi.fn(async () => new Uint8Array(10)), close: vi.fn(async () => {closed = true;})});
  const OrigRangeFile = f.modules.RangeFile;
  f.modules.RangeFile = class extends (OrigRangeFile as new (...args: unknown[]) => object) {
    constructor(size: number, read: (offset: number, count: number) => Promise<Uint8Array>) {
      super(size, read);
      mountedFile = {read};
    }
  } as unknown as CatSystem2Core["RangeFile"];
  f.engine.dispose.mockImplementationOnce(async () => {
    expect(closed).toBe(false);
    const bytes = await mountedFile!.read(0, 0);
    expect(bytes.byteLength).toBe(0);
  });
  const player = await f.mount();
  await expect(player.exit()).resolves.toBeUndefined();
  expect(f.engine.dispose).toHaveBeenCalledOnce();
  await expect(mountedFile!.read(0, 0)).rejects.toThrow("CONTENT_IO_ABORTED");
});

it("does not call suspendFramePacing when exit interrupts an in-flight pause or screenshot", async () => {
  const f = fixture();
  let pendingDispatch = false;
  let releaseStep: (() => void) | undefined;
  f.engine.beginFrameWait.mockImplementation(() => Object.freeze({}));
  f.engine.step.mockImplementationOnce(async () => {
    pendingDispatch = true;
    await new Promise<void>(resolve => {releaseStep = resolve;});
  });
  f.engine.render.mockImplementation(async () => {pendingDispatch = false;});
  f.engine.suspendFramePacing.mockImplementation(() => {
    if (pendingDispatch) {throw new Error("Native pacing suspension requires a settled dispatch");}
  });
  const player = await f.mount();
  await f.tick(16);
  const pausing = player.pause?.();
  const exiting = player.exit();
  releaseStep?.();
  await Promise.all([pausing, exiting]);
  expect(f.engine.suspendFramePacing).not.toHaveBeenCalled();
  expect(f.engine.dispose).toHaveBeenCalledOnce();
});

it("keeps the frame loop paused after taking a screenshot while paused", async () => {
  const f = fixture();
  f.engine.beginFrameWait.mockImplementation(() => Object.freeze({}));
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback => callback(new Blob([Uint8Array.of(1)], {type: "image/png"})));
  const player = await f.mount();
  await player.pause?.();
  const waitsAfterPause = f.engine.beginFrameWait.mock.calls.length;
  await expect(player.screenshot()).resolves.toBeInstanceOf(Blob);
  expect(f.engine.beginFrameWait).toHaveBeenCalledTimes(waitsAfterPause);
  await player.exit();
});

it("does not export stale local IndexedDB saves or savegen-only boot writes on a fresh launch until a player slot changes", async () => {
  const f = fixture();
  const indexFile = {path: "savegen.dat", bytes: Uint8Array.of(0x43, 0x53, 0x53, 0, 1), createdMs: 1, accessedMs: 2, modifiedMs: 3, attributes: 0x80};
  // Simulate pre-existing IndexedDB slots loaded by NativeGameSaveProgress.fromLocal() on restore === null.
  f.engine.initialize.mockImplementationOnce(async () => {
    Object.assign(f.native, {progress: true, revision: "0", slotRevision: "0"});
    f.nativeFiles.splice(0, f.nativeFiles.length, {...slot}, {...indexFile});
  });
  const player = await f.mount(null);
  expect(f.construct.mock.lastCall?.[0]).toMatchObject({reclaimStorage: expect.any(Function)});

  // At boot (black screen): pre-existing local state must NOT create a new Retrom save.
  expect(player.getCheckpointAvailability()).toEqual({available: false, blocker: "UNCHANGED", save: saveControls});
  await expect(player.checkpoint({intent: "EXPORT"})).rejects.toThrow("RUNTIME_CATSYSTEM2_SAVE_UNAVAILABLE");

  // Boot/transition savegen.dat writes before any slot save in this session must STILL stay UNCHANGED.
  f.nativeFiles.splice(0, f.nativeFiles.length, {...slot}, {...indexFile, bytes: Uint8Array.of(0x43, 0x53, 0x53, 0, 2)});
  Object.assign(f.native, {revision: "1", slotRevision: "0"});
  expect(player.getCheckpointAvailability()).toEqual({available: false, blocker: "UNCHANGED", save: saveControls});

  // Once the player writes a slot in this session, export becomes available and captures a fresh screenshot.
  f.nativeFiles.splice(0, f.nativeFiles.length, {...slot, bytes: Uint8Array.of(0x43, 0x53, 0x53, 0, 42)}, {...indexFile, bytes: Uint8Array.of(0x43, 0x53, 0x53, 0, 2)});
  Object.assign(f.native, {revision: "2", slotRevision: "1"});
  expect(player.getCheckpointAvailability()).toEqual({available: true, blocker: null, revision: "2", save: saveControls});
  const first = await player.checkpoint({intent: "EXPORT"});
  expect(first.screenshot).toBeUndefined();
  await player.acknowledgeCheckpoint?.(first);

  // Subsequent savegen.dat-only writes DO sync to the session save while preserving its screenshot.
  f.nativeFiles.splice(0, f.nativeFiles.length, {...slot, bytes: Uint8Array.of(0x43, 0x53, 0x53, 0, 42)}, {...indexFile, bytes: Uint8Array.of(0x43, 0x53, 0x53, 0, 3)});
  Object.assign(f.native, {revision: "3", slotRevision: "1"});
  expect(player.getCheckpointAvailability()).toEqual({available: true, blocker: null, revision: "3", save: saveControls});
  const indexAfterSave = await player.checkpoint({intent: "EXPORT"});
  expect(indexAfterSave.screenshot).toBe("UNCHANGED");
  await player.exit();
});

it("preserves non-black save screenshots across black fade-out auto/suspend saves and heals blank first captures", async () => {
  const controller = new AbortController();
  let blank = true;
  const indexFile = {path: "savegen.dat", bytes: Uint8Array.of(0x43, 0x53, 0x53, 0, 1), createdMs: 1, accessedMs: 2, modifiedMs: 3, attributes: 0x80};
  const state = {progress: false, revision: "0", slotRevision: "0"};
  const files = [{...slot}, {...indexFile}];
  const engine = {
    importedGameSaveRevision: null,
    gameSaveStatus: () => ({...state}),
    exportGameSave: async () => state.progress ? {files: files.map(f => ({...f})), revision: state.revision} : null,
  } as unknown as CatSystem2Engine;
  const saves = catSystem2NativeSaves(contentDigest, null, controller.signal, {isBlankFrame: () => blank});
  saves.restored(engine);

  // First auto-save fires on a black transition frame.
  Object.assign(state, {progress: true, revision: "1", slotRevision: "1"});
  const firstBlank = await saves.export(engine);
  expect(firstBlank.screenshot).toBeUndefined();
  saves.acknowledge(firstBlank);

  // Once gameplay is visible (non-blank), even a savegen.dat update heals the blank first screenshot.
  blank = false;
  files[1] = {...indexFile, bytes: Uint8Array.of(0x43, 0x53, 0x53, 0, 2)};
  Object.assign(state, {revision: "2", slotRevision: "1"});
  const healed = await saves.export(engine);
  expect(healed.screenshot).toBeUndefined();
  saves.acknowledge(healed);

  // Later fade-to-black suspend/auto-save slot write must NOT overwrite the real screenshot with black.
  blank = true;
  files[0] = {...slot, bytes: Uint8Array.of(0x43, 0x53, 0x53, 0, 77)};
  Object.assign(state, {revision: "3", slotRevision: "2"});
  const fadeOutSave = await saves.export(engine);
  expect(fadeOutSave.screenshot).toBe("UNCHANGED");
  saves.acknowledge(fadeOutSave);

  // A subsequent manual save on a visible screen updates the screenshot normally.
  blank = false;
  files[0] = {...slot, bytes: Uint8Array.of(0x43, 0x53, 0x53, 0, 88)};
  Object.assign(state, {revision: "4", slotRevision: "3"});
  const visibleSave = await saves.export(engine);
  expect(visibleSave.screenshot).toBeUndefined();
});

function stubFrameCaptureCanvas(initialLuma: number) {
  const state = {luma: initialLuma, nowMs: 1000, getImageDataCalls: 0, lastVisibleSize: null as [number, number] | null, playerCanvas: null as HTMLCanvasElement | null};
  const drawnSnapshots = new WeakMap<HTMLCanvasElement, number>();
  vi.spyOn(window.performance, "now").mockImplementation(() => state.nowMs);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, kind: string) {
    if (kind !== "2d") {return null;}
    return {
      clearRect: vi.fn(),
      drawImage: vi.fn((source: HTMLCanvasElement) => {
        drawnSnapshots.set(this, source === state.playerCanvas ? state.luma : (drawnSnapshots.get(source) ?? 0));
        if (this !== state.playerCanvas && this.width > 16) {state.lastVisibleSize = [this.width, this.height];}
      }),
      getImageData: vi.fn(() => {
        state.getImageDataCalls++;
        const v = drawnSnapshots.get(this) ?? 0;
        const data = new Uint8ClampedArray(16 * 9 * 4);
        for (let i = 0; i < data.length; i += 4) {data[i] = v; data[i + 1] = v; data[i + 2] = v; data[i + 3] = 255;}
        return {data} as ImageData;
      }),
    } as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, callback: BlobCallback) {
    const tag = this === state.playerCanvas ? state.luma : (drawnSnapshots.get(this) ?? 0);
    callback(new Blob([Uint8Array.of(137, 80, 78, 71, tag)], {type: "image/png"}));
  });
  return state;
}

it("attaches an atomic non-blank PNG screenshot on checkpoint and falls back to the last visible frame on black fade-out saves and exit", async () => {
  const f = fixture();
  const cap = stubFrameCaptureCanvas(200);
  f.engine.render.mockImplementation(async () => {
    if (cap.playerCanvas && cap.playerCanvas.width === 0) {cap.playerCanvas.width = 1280; cap.playerCanvas.height = 720;}
  });
  const player = await f.mount(null);
  cap.playerCanvas = player.getCanvas();
  expect(cap.playerCanvas).not.toBeNull();
  cap.playerCanvas!.width = 1280; cap.playerCanvas!.height = 720;

  // Render a bright gameplay frame (luma 180) so lastVisibleCanvas records it.
  cap.luma = 180; cap.nowMs = 2000;
  await f.tick(16);

  // Fade through near-black (peak 12) to pitch-black (peak 0): near-black must NOT overwrite the bright cached frame.
  cap.luma = 12; cap.nowMs = 2500;
  await f.tick(32);
  cap.luma = 0; cap.nowMs = 3000;
  await f.tick(48);

  // First auto-save fires on a pitch-black frame -> must attach the cached bright frame (tag 180), NOT black!
  Object.assign(f.native, {progress: true, revision: "1", slotRevision: "1"});
  const firstOnBlack = await player.checkpoint({intent: "EXPORT"});
  expect(firstOnBlack.screenshot).toBeInstanceOf(Blob);
  expect(new Uint8Array(await (firstOnBlack.screenshot as Blob).arrayBuffer())[4]).toBe(180);
  await player.acknowledgeCheckpoint?.(firstOnBlack);

  // Manual save on a live visible frame (tag 210) -> attaches live canvas atomically even if canvas turns black later.
  cap.luma = 210;
  f.nativeFiles.splice(0, f.nativeFiles.length, {...slot, bytes: Uint8Array.of(0x43, 0x53, 0x53, 0, 21)});
  Object.assign(f.native, {revision: "2", slotRevision: "2"});
  const manual = await player.checkpoint({intent: "EXPORT"});
  cap.luma = 0;
  expect(manual.screenshot).toBeInstanceOf(Blob);
  expect(new Uint8Array(await (manual.screenshot as Blob).arrayBuffer())[4]).toBe(210);
  await player.acknowledgeCheckpoint?.(manual);

  // Later fade-out save with valid existing thumbnail keeps UNCHANGED.
  f.nativeFiles.splice(0, f.nativeFiles.length, {...slot, bytes: Uint8Array.of(0x43, 0x53, 0x53, 0, 22)});
  Object.assign(f.native, {revision: "3", slotRevision: "3"});
  const fadeOut = await player.checkpoint({intent: "EXPORT"});
  expect(fadeOut.screenshot).toBe("UNCHANGED");
  await player.exit();

  // Separate fresh launch where the ONLY save happens during in-game EXIT on a black fade-out frame:
  // reportExit must forward the cached non-blank frame as finalSnapshot.screenshot.
  const f2 = fixture();
  cap.luma = 165; cap.nowMs = 5000;
  const player2 = await f2.mount(null);
  cap.playerCanvas = player2.getCanvas();
  cap.playerCanvas!.width = 1280; cap.playerCanvas!.height = 720;
  cap.nowMs = 5500;
  await f2.tick(16);
  cap.luma = 0;
  Object.assign(f2.native, {progress: true, revision: "exit-1", slotRevision: "1"});
  f2.construct.mock.lastCall?.[0].onClosed();
  await vi.waitFor(() => expect(f2.reportExit).toHaveBeenCalledOnce());
  const finalSnap = f2.reportExit.mock.lastCall?.[0];
  expect(finalSnap.screenshot).toBeInstanceOf(Blob);
  expect(new Uint8Array(await (finalSnap.screenshot as Blob).arrayBuffer())[4]).toBe(165);
  await player2.exit();
});

it("throttles steady-state visible-frame readbacks to 4s and bounds fallback canvas width to 640px", async () => {
  const f = fixture();
  const cap = stubFrameCaptureCanvas(200);
  const player = await f.mount(null);
  cap.playerCanvas = player.getCanvas();
  cap.playerCanvas!.width = 1920; cap.playerCanvas!.height = 1080;
  cap.getImageDataCalls = 0;

  // First bright frame captured at 400ms+ cadence, scaled to 640x360.
  cap.nowMs = 1500;
  await f.tick(16);
  expect(cap.getImageDataCalls).toBe(1);
  expect(cap.lastVisibleSize).toEqual([640, 360]);

  // Subsequent frames within 4000ms must NOT trigger GPU readbacks.
  for (const t of [2000, 3000, 4500, 5400]) {cap.nowMs = t; await f.tick(16);}
  expect(cap.getImageDataCalls).toBe(1);

  // Once 4000ms elapses, refresh runs once.
  cap.nowMs = 5600;
  await f.tick(16);
  expect(cap.getImageDataCalls).toBe(2);
  await player.exit();
});
