import {afterEach, expect, it, vi} from "vitest";
import {rangePolicy} from "../provider/content-policies.js";
import {decodeStoredCheckpoint, encodeStoredCheckpoint} from "../provider/checkpoint-storage.js";
import {contentHash} from "../runtime/identity.js";
import {catsystem2CheckpointFormat, mountCatSystem2} from "./adapter.js";
import type {CatSystem2Core} from "./core.js";

const raw = Uint8Array.of(40, 41, 42);
const index = {schemaVersion: 1, files: [{path: "game.exe", sizeBytes: 10, sha256: "a".repeat(64),
  mediaType: "application/octet-stream", url: "/fixture/game.exe"}]};
const contentDigest = contentHash(index.files.map(file => ({...file, name: file.path, logicalKey: file.path})), "TREE");
const storageNamespace = `33333333-3333-4333-8333-333333333333:PRODUCT:${contentDigest}`;
const state = {format: "catsystem2-web", sourceIdentity: contentDigest, world: {chapter: 2}};

function fixture(scopedCore = true, preloaded = false, signal?: AbortSignal) {
  const target = document.createElement("div");
  document.body.append(target);
  let next: FrameRequestCallback | null = null;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => {next = callback; return 1;});
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {next = null;});
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(index)));
  const input = {configuration: {keys: {enableJoypad: 1}}, gamepad: vi.fn(), releaseAll: vi.fn(),
    acceptsKeyboard: vi.fn(() => true), keyboard: vi.fn(), resetPhysicalDevices: vi.fn()};
  const engine = {inputBindings: input, initialize: vi.fn(async () => {}), dispose: vi.fn(async () => {}),
    render: vi.fn(async () => {}), step: vi.fn(async () => {}), snapshot: vi.fn(async () => state), cancelHostModal: vi.fn()};
  const decode = vi.fn(() => state), encode = vi.fn(async () => raw);
  const prepareBrowserModules = vi.fn(async (): Promise<{close(): void} | undefined> => undefined);
  const openGame = vi.fn(async () => {});
  const construct = vi.fn();
  const setup = {reportExit: vi.fn(), engine, decode, encode, prepareBrowserModules, openGame, construct, input, target,
    async tick(time: number) {const callback = next; next = null; callback?.(time); await new Promise(resolve => setTimeout(resolve, 0));},
    modules: {CatSystem2: class {
      constructor(options: {storageNamespace: string}) {
        construct(options);
        return {...engine, storageNamespace: scopedCore ? options.storageNamespace : undefined};
      }
    }, GameFiles: class {open = openGame;}, RangeFile: class {},
      encodeCheckpointGraph: encode, decodeCheckpointGraph: decode, prepareBrowserModules} as unknown as CatSystem2Core,
  };
  const audio = {state: "running", close: vi.fn(async () => {})};
  const session = {preloaded, inputPolicy: () => rangePolicy("ASYNC", 256), open: vi.fn(), materialize: vi.fn(), closeFile: vi.fn()};
  return {...setup, audio, session, mount: (restore: Uint8Array | null = null) => mountCatSystem2({
    indexURL: "/fixture/index", contentDigest, runtimeBaseURL: "/runtime/assets/catsystem2_web/", storageNamespace,
  }, target, window, restore, {assetIndex: {}, contentSession: session, signal}, setup.reportExit, {
    load: async () => setup.modules, audio: () => audio as unknown as AudioContext,
  })};
}

afterEach(() => {document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals();});

it("returns raw graph bytes to the Provider gzip boundary and restores them into a different instance", async () => {
  const first = fixture(), player = await first.mount();
  const captured = await player.checkpoint();
  expect(first.encode).toHaveBeenCalledWith(state, expect.any(Number));
  expect(captured).toEqual({format: catsystem2CheckpointFormat, bytes: raw});
  const format = `${captured.format}-storage-v1`;
  const stored = await encodeStoredCheckpoint(captured.bytes, format, 1024);
  expect(stored.subarray(0, 2)).toEqual(Uint8Array.of(0x1f, 0x8b));
  await player.exit();
  const second = fixture();
  const restored = await second.mount(await decodeStoredCheckpoint(stored, format, 1024));
  expect(second.decode).toHaveBeenCalledWith(raw, expect.any(Number));
  expect(second.engine.initialize).toHaveBeenCalledWith({checkpoint: state});
  await restored.exit();
});

it("rejects a wrong-world restore instead of starting a new game", async () => {
  const f = fixture();
  f.decode.mockReturnValue({...state, sourceIdentity: "b".repeat(64)});
  await expect(f.mount(raw)).rejects.toThrow("RUNTIME_CATSYSTEM2_CHECKPOINT_INVALID");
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

it("clears only restored physical key samples before delivering new gamepad input", async () => {
  const first = fixture();
  first.input.configuration.keys.enableJoypad = 0;
  const buttons = Array.from({length: 16}, (_, index) => ({pressed: index === 0 || index === 13}));
  vi.stubGlobal("navigator", {getGamepads: () => [{connected: true, mapping: "standard", axes: [0, 0], buttons}]});
  const player = await first.mount();
  await first.tick(16);
  const pressed = first.input.keyboard.mock.calls.map(([event]) => event.code);
  expect(pressed).toEqual(["RetromGamepad40", "RetromGamepad13"]);
  const captured = {...state, world: {chapter: 2, pressed}};
  first.engine.snapshot.mockResolvedValue(captured);
  await player.checkpoint();
  await player.exit();
  buttons[0].pressed = false; buttons[13].pressed = false;

  const next = fixture(), physical = new Set<string>();
  next.input.configuration.keys.enableJoypad = 0;
  next.decode.mockReturnValue(captured);
  next.engine.initialize.mockImplementation(async () => {for (const key of pressed) {physical.add(key);}});
  next.input.resetPhysicalDevices.mockImplementation(() => physical.clear());
  next.engine.render.mockImplementationOnce(async () => {expect(physical.size).toBe(0);});
  const restored = await next.mount(raw);
  expect(next.engine.initialize).toHaveBeenCalledWith({checkpoint: captured});
  expect(next.input.resetPhysicalDevices).toHaveBeenCalledOnce();
  expect(next.input.releaseAll).not.toHaveBeenCalled();
  await next.tick(16);
  expect(next.input.keyboard).not.toHaveBeenCalled();
  buttons[0].pressed = true;
  await next.tick(32);
  expect(next.input.keyboard).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({keyCode: 13}), true);
  await restored.exit();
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
  expect(player.getCheckpointAvailability()).toEqual({available: false, blocker: "NOT_READY"});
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
