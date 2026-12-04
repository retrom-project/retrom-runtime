import {afterEach, expect, it, vi} from "vitest";
import {mountLove} from "./adapter.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {loadCoreModule} from "../provider/core-module.js";
import {touchGamepadProfiles} from "../provider/touch-gamepad-layout.js";
import {decodeLoveSave, encodeLoveSave, loveSaveFormat, type LoveSaveFile} from "./checkpoint.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";

vi.mock("../provider/core-module.js", () => ({loadCoreModule: vi.fn()}));
vi.mock("../provider/indexed-project-content.js", () => ({IndexedProjectContent: vi.fn()}));
afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren();});

const parameters = {
  contentDigest: "a".repeat(64),
  projectIndexURL: "http://localhost/index.json",
  runtimeBaseURL: "http://localhost/assets/love/",
};

const sampleSave = (): LoveSaveFile[] => [
  ["love/MITDemo/profile.sav", Uint8Array.from(new TextEncoder().encode("level=3"))],
];

function fixture() {
  let revision = "1", acknowledged = "0", progress = true;
  const screenshotBlob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], {type: "image/png"});
  const game = {
    frames: vi.fn(() => 120),
    status: vi.fn(() => ({progress, revision, changed: revision !== acknowledged})),
    acknowledge: vi.fn((captured: string) => {if (revision === captured) {acknowledged = captured;}}),
    export: vi.fn(async () => ({files: sampleSave(), revision, screenshot: screenshotBlob as Blob | "UNCHANGED"})),
    pause: vi.fn(async () => {}),
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    volume: vi.fn(),
    screenshot: vi.fn(async () => screenshotBlob),
  };
  const create = vi.fn(async (_options: unknown) => game);
  const closeModule = vi.fn();
  const closeContent = vi.fn(async () => {});
  const read = vi.fn();
  vi.mocked(IndexedProjectContent).mockImplementation(function () {
    return {
      project: vi.fn(async () => [{path: "main.lua", sizeBytes: 128}]),
      read,
      close: closeContent,
    } as unknown as IndexedProjectContent;
  });
  vi.mocked(loadCoreModule).mockResolvedValue({
    module: {abi: "love-host-v1", create},
    assets: {
      "love-bridge.mjs": "blob:verified-bridge",
      "love.js": "blob:verified-js",
      "love.wasm": "blob:verified-wasm",
    },
    close: closeModule,
  });
  const controller = new AbortController();
  const content = {
    assetIndex: {},
    contentSession: {},
    onFailure: vi.fn(),
    signal: controller.signal,
  } as unknown as AdapterContentOptions;
  const reportExit = vi.fn();
  const mount = (restore: Uint8Array | null = null) =>
    mountLove(parameters, document.body, window, restore, content, reportExit);
  return {
    game, create, closeContent, closeModule, reportExit, mount, content, controller, read, screenshotBlob,
    setRevision: (value: string) => {revision = value;},
    setAcknowledged: (value: string) => {acknowledged = value;},
    noSave: () => {progress = false;},
  };
}

it("mounts love-host-v1 without gamepadCursor, wires action touchGamepad and STORAGE save semantics, and forwards controls", async () => {
  const f = fixture();
  const restoreBytes = encodeLoveSave(sampleSave(), parameters.contentDigest);
  const adapter = await f.mount(restoreBytes);
  try {
    expect(loadCoreModule).toHaveBeenCalledWith(expect.objectContaining({
      assetDirectory: "assets/love/",
      entry: "love-bridge.mjs",
      registration: "retromLove",
      files: ["love-bridge.mjs", "love.js", "love.wasm"],
    }));
    const createOpts = f.create.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(createOpts).toMatchObject({
      files: [{path: "main.lua", sizeBytes: 128}],
      readFile: f.read,
      identity: parameters.contentDigest,
      restore: sampleSave(),
      emscriptenJsURL: "blob:verified-js",
      wasmURL: "blob:verified-wasm",
    });
    // Strict 1-to-1 native gamepad only — never attach installGamepadCursor.
    expect(adapter.gamepadCursor).toBeUndefined();
    expect(document.querySelector("[data-gamepad-cursor]")).toBeNull();
    expect(adapter.touchGamepad).toEqual(touchGamepadProfiles.action);
    expect(adapter.getFrameCount()).toBe(120);
    expect(adapter.getCheckpointAvailability()).toEqual({
      available: true,
      blocker: null,
      revision: "1",
      save: {capture: "IN_GAME", restore: "IN_GAME", captureAvailable: false, dataKind: "STORAGE"},
    });

    await adapter.pause();
    await adapter.resume();
    await adapter.setVolume?.(0.5);
    expect(await adapter.screenshot()).toBe(f.screenshotBlob);
    expect(f.game.pause).toHaveBeenCalledOnce();
    expect(f.game.resume).toHaveBeenCalledOnce();
    expect(f.game.volume).toHaveBeenCalledWith(0.5);
    expect(f.game.screenshot).toHaveBeenCalledOnce();

    // onSize updates display aspect ratio and notifies frame surface without resizing WebGL buffer.
    const canvas = adapter.getCanvas()!;
    const initialWidth = canvas.width;
    const initialHeight = canvas.height;
    const resized = vi.fn();
    window.addEventListener("resize", resized);
    (createOpts.onSize as (w: number, h: number) => void)(1280, 720);
    window.removeEventListener("resize", resized);
    expect(adapter.getDisplayAspectRatio?.()).toBeCloseTo(1280 / 720);
    expect(resized).toHaveBeenCalledOnce();
    expect(canvas.width).toBe(initialWidth);
    expect(canvas.height).toBe(initialHeight);
  } finally {await adapter.exit();}
  expect(f.game.close).toHaveBeenCalledOnce();
  expect(f.closeModule).toHaveBeenCalledOnce();
  expect(f.closeContent).toHaveBeenCalledOnce();
  expect(document.querySelector("canvas")).toBeNull();
});

it("acknowledges persisted matching bytes and preserves subsequent dirty revisions", async () => {
  const f = fixture(), adapter = await f.mount();
  try {
    const checkpoint = await adapter.checkpoint();
    expect(checkpoint.format).toBe(loveSaveFormat);
    expect(checkpoint.screenshot).toBe(f.screenshotBlob);
    expect(decodeLoveSave(checkpoint.bytes, parameters.contentDigest)).toEqual(sampleSave());
    expect(f.game.acknowledge).not.toHaveBeenCalled();

    f.setRevision("2");
    await adapter.acknowledgeCheckpoint?.({...checkpoint, bytes: checkpoint.bytes.slice()});
    expect(f.game.acknowledge).toHaveBeenLastCalledWith("1");
    expect(adapter.getCheckpointAvailability()).toMatchObject({available: true, revision: "2"});

    const latest = await adapter.checkpoint();
    await adapter.acknowledgeCheckpoint?.({...latest, bytes: latest.bytes.slice()});
    expect(adapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "UNCHANGED"});
  } finally {await adapter.exit();}
});

it("flushes final save on dirty onExit once, skips unchanged onExit, and rejects ABI mismatch cleanly", async () => {
  const f = fixture(), adapter = await f.mount();
  const createOpts = f.create.mock.calls[0]?.[0] as {onExit: () => void};
  createOpts.onExit();
  createOpts.onExit();
  await vi.waitFor(() => expect(f.reportExit).toHaveBeenCalledOnce());
  expect(f.reportExit.mock.calls[0]?.[0]).toMatchObject({
    checkpoint: {format: loveSaveFormat},
    screenshot: f.screenshotBlob,
  });
  await adapter.exit();
  await adapter.exit();
  expect(f.closeContent).toHaveBeenCalledOnce();

  const unchanged = fixture();
  unchanged.setAcknowledged("1");
  const cleanAdapter = await unchanged.mount();
  (unchanged.create.mock.calls[0]?.[0] as {onExit: () => void}).onExit();
  await vi.waitFor(() => expect(unchanged.reportExit).toHaveBeenCalledOnce());
  expect(unchanged.reportExit).toHaveBeenCalledWith(undefined);
  await cleanAdapter.exit();

  const wrongAbi = fixture();
  vi.mocked(loadCoreModule).mockResolvedValueOnce({
    module: {abi: "wrong-abi-v0", create: wrongAbi.create},
    assets: {"love-bridge.mjs": "blob:1", "love.js": "blob:2", "love.wasm": "blob:3"},
    close: wrongAbi.closeModule,
  });
  await expect(wrongAbi.mount()).rejects.toThrow("LOVE_CORE_ABI_MISMATCH");
  expect(wrongAbi.closeModule).toHaveBeenCalledOnce();
  expect(wrongAbi.closeContent).toHaveBeenCalledOnce();
  expect(document.querySelector("canvas")).toBeNull();
});

it("cancels Content I/O before awaiting a suspended core close and handles host abort", async () => {
  const f = fixture(), adapter = await f.mount();
  let resume!: () => void;
  const reading = new Promise<void>(resolve => {resume = resolve;});
  f.game.close.mockImplementation(async () => {await reading;});
  f.closeContent.mockImplementation(async () => {resume();});
  f.controller.abort();
  await vi.waitFor(() => expect(f.closeContent).toHaveBeenCalledOnce());
  await adapter.exit();
  expect(f.game.close).toHaveBeenCalledOnce();
  expect(f.closeModule).toHaveBeenCalledOnce();
});
