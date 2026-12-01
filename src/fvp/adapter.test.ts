import {afterEach, expect, it, vi} from "vitest";
import {mountFvp} from "./adapter.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {loadCoreModule} from "../provider/core-module.js";
import {encodeFvpSave, fvpSaveFormat, type FvpSnapshot} from "./checkpoint.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";

vi.mock("../provider/core-module.js", () => ({loadCoreModule: vi.fn()}));
vi.mock("../provider/indexed-project-content.js", () => ({IndexedProjectContent: vi.fn()}));
afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren();});

const parameters = {
  contentDigest: "a".repeat(64),
  projectIndexURL: "http://localhost/index.json",
  textEncoding: "auto" as const,
  runtimeBaseURL: "http://localhost/core/",
};

const snapshot = (): FvpSnapshot => ({
  format: "rfvp-save-files",
  version: 1,
  scope: parameters.contentDigest,
  files: [{path: "save/rfvp_s000.bin", data: btoa("fvp-slot-data".repeat(12))}],
});

function fixture() {
  let revision = "1", acknowledged = "0", progress = true;
  const game = {
    frames: () => 60,
    status: () => ({progress, revision, changed: revision !== acknowledged}),
    acknowledge: vi.fn((captured: string) => {if (revision === captured) {acknowledged = captured;}}),
    export: vi.fn(async () => ({snapshot: snapshot(), revision})),
    pause: vi.fn(async () => {}),
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    volume: vi.fn(),
  };
  const create = vi.fn(async (_options: unknown) => game);
  const closeModule = vi.fn();
  const closeContent = vi.fn(async () => {});
  vi.mocked(IndexedProjectContent).mockImplementation(function () {
    return {project: vi.fn(async () => []), read: vi.fn(), close: closeContent} as unknown as IndexedProjectContent;
  });
  vi.mocked(loadCoreModule).mockResolvedValue({
    module: {abi: "rfvp-host-v1", create},
    assets: {"rfvp_bg.wasm": "blob:verified-rfvp-wasm"},
    close: closeModule,
  });
  vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  const content = {
    assetIndex: {},
    contentSession: {},
    onFailure: vi.fn(),
    signal: new AbortController().signal,
  } as unknown as AdapterContentOptions;
  const mount = (restore: Uint8Array | null = null) =>
    mountFvp(parameters, document.body, window, restore, content, vi.fn());
  return {
    game, create, closeContent, closeModule, mount,
    setRevision: (value: string) => {revision = value;},
    noSave: () => {progress = false;},
  };
}

it("restores native FVP progress before boot and exposes GAME_SAVE lifecycle", async () => {
  const f = fixture(), adapter = await f.mount(encodeFvpSave(snapshot(), snapshot().scope));
  try {
    expect(f.create.mock.calls[0]?.[0]).toMatchObject({
      restore: snapshot(),
      wasmURL: "blob:verified-rfvp-wasm",
      textEncoding: "auto",
    });
    expect(adapter.getCheckpointAvailability()).toMatchObject({
      available: true,
      save: {capture: "IN_GAME", restore: "IN_GAME"},
    });
    await adapter.pause();
    await adapter.resume();
    expect(f.game.pause).toHaveBeenCalledOnce();
    expect(f.game.resume).toHaveBeenCalledOnce();
  } finally {await adapter.exit();}
  expect(f.game.close).toHaveBeenCalledOnce();
  expect(f.closeModule).toHaveBeenCalledOnce();
  expect(f.closeContent).toHaveBeenCalledOnce();
  expect(document.querySelector("[data-gamepad-cursor]")).toBeNull();
});

it("acknowledges only persisted matching revisions and preserves subsequent edits", async () => {
  const f = fixture(), adapter = await f.mount();
  try {
    const checkpoint = await adapter.checkpoint();
    expect(checkpoint.format).toBe(fvpSaveFormat);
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

it("reports NO_SAVE for global-only state and cleans up verified assets on init failure", async () => {
  const f = fixture();
  f.noSave();
  const adapter = await f.mount();
  expect(adapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "NO_SAVE"});
  await adapter.exit();
  await adapter.exit();
  expect(f.closeContent).toHaveBeenCalledOnce();
  f.create.mockRejectedValueOnce(new Error("rfvp init failed"));
  await expect(f.mount()).rejects.toThrow("rfvp init failed");
  expect(f.closeModule).toHaveBeenCalledTimes(2);
  expect(document.querySelector("canvas")).toBeNull();
});
