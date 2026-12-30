import {afterEach, expect, it, vi} from "vitest";
import {mountBgi} from "./adapter.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {loadCoreModule} from "../provider/core-module.js";
import {encodeBgiSave, bgiSaveFormat, type BgiSnapshot} from "./checkpoint.js";
import {sharedVnCjkFontAsset} from "../provider/lazy-core-asset.js";
import {panCjkFallbackFontAssetPath} from "../provider/translation-hook.js";
import {encodeRetromTextHookBinary} from "../translation/text-hook.js";
import {eagerPolicy} from "../provider/content-policies.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";

vi.mock("../provider/core-module.js", () => ({loadCoreModule: vi.fn()}));
vi.mock("../provider/indexed-project-content.js", () => ({IndexedProjectContent: vi.fn()}));
afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren();});
const parameters = {contentDigest: "a".repeat(64), projectIndexURL: "http://localhost/index.json",
  textEncoding: "cp932" as const, runtimeBaseURL: "http://localhost/core/"};
const snapshot = (): BgiSnapshot => ({format: "bgi-save-files", version: 1,
  scope: parameters.contentDigest, files: [{path: "userdata/bgi0000.cad", data: btoa("p".repeat(128))}]});
function fixture() {
  let revision = "1", acknowledged = "0", progress = true;
  const game = {frames: () => 42, status: () => ({progress, revision, changed: revision !== acknowledged}),
    acknowledge: vi.fn((captured: string) => {if (revision === captured) {acknowledged = captured;}}),
    export: vi.fn(async () => ({snapshot: snapshot(), revision})), pause: vi.fn(async () => {}),
    resume: vi.fn(async () => {}), close: vi.fn(async () => {}), volume: vi.fn()};
  const create = vi.fn(async (_options: unknown) => game), closeModule = vi.fn(), closeContent = vi.fn(async () => {});
  vi.mocked(IndexedProjectContent).mockImplementation(function () {return {project: vi.fn(async () => []), read: vi.fn(), close: closeContent} as unknown as IndexedProjectContent;});
  vi.mocked(loadCoreModule).mockResolvedValue({module: {abi: "ethornell-host-v1", create},
    assets: {"ethornell_bg.wasm": "blob:verified-wasm"}, close: closeModule});
  vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  const content = {assetIndex: {}, contentSession: {}, onFailure: vi.fn(), signal: new AbortController().signal} as unknown as AdapterContentOptions;
  const mount = (restore: Uint8Array | null = null) => mountBgi(parameters, document.body, window, restore, content, vi.fn());
  return {game, create, closeContent, closeModule, mount, setRevision: (value: string) => {revision = value;},
    noSave: () => {progress = false;}};
}
it("imports authorized native progress before initialization and exposes explicit in-game capture/load semantics", async () => {
  const f = fixture(), adapter = await f.mount(encodeBgiSave(snapshot(), snapshot().scope));
  try {
    expect(f.create.mock.calls[0]?.[0]).toMatchObject({restore: snapshot(), wasmURL: "blob:verified-wasm"});
    expect(adapter.getCheckpointAvailability()).toMatchObject({available: true, save: {capture: "IN_GAME", restore: "IN_GAME"}});
    await adapter.pause(); await adapter.resume();
    expect(f.game.pause).toHaveBeenCalledOnce(); expect(f.game.resume).toHaveBeenCalledOnce();
  } finally {await adapter.exit();}
  expect(f.game.close).toHaveBeenCalledOnce(); expect(f.closeModule).toHaveBeenCalledOnce(); expect(f.closeContent).toHaveBeenCalledOnce();
  expect(document.querySelector("[data-gamepad-cursor]")).toBeNull();
});
it("acknowledges only persisted matching bytes after public gzip makes a copy, preserving subsequent changes", async () => {
  const f = fixture(), adapter = await f.mount();
  try {
    const checkpoint = await adapter.checkpoint();
    expect(checkpoint.format).toBe(bgiSaveFormat);
    expect(f.game.acknowledge).not.toHaveBeenCalled();
    f.setRevision("2");
    await adapter.acknowledgeCheckpoint?.({...checkpoint, bytes: checkpoint.bytes.slice()});
    expect(f.game.acknowledge).toHaveBeenLastCalledWith("1");
    expect(adapter.getCheckpointAvailability()).toMatchObject({available: true, revision: "2"});
    const latest = await adapter.checkpoint(); await adapter.acknowledgeCheckpoint?.({...latest, bytes: latest.bytes.slice()});
    expect(adapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "UNCHANGED"});
  } finally {await adapter.exit();}
});
it("never offers settings-only data as progress and cleans verified assets after core initialization failure", async () => {
  const f = fixture(); f.noSave(); const adapter = await f.mount();
  expect(adapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "NO_SAVE"});
  await adapter.exit(); await adapter.exit(); expect(f.closeContent).toHaveBeenCalledOnce();
  f.create.mockRejectedValueOnce(new Error("initialization failed"));
  await expect(f.mount()).rejects.toThrow("initialization failed");
  expect(f.closeModule).toHaveBeenCalledTimes(2); expect(document.querySelector("canvas")).toBeNull();
});

it("cancels Content I/O before awaiting a core suspended inside a read", async () => {
  const f = fixture(), adapter = await f.mount();
  let resume!: () => void;
  const reading = new Promise<void>(resolve => {resume = resolve;});
  f.game.close.mockImplementation(async () => {await reading;});
  f.closeContent.mockImplementation(async () => {resume();});
  const exit = adapter.exit();
  try {expect(f.closeContent).toHaveBeenCalledOnce();}
  finally {resume(); await exit;}
  expect(f.game.close).toHaveBeenCalledOnce(); expect(f.closeModule).toHaveBeenCalledOnce();
});

it("synchronously clears acknowledged revision even when core acknowledge is async, without dropping subsequent revisions", async () => {
  const f = fixture();
  // Simulate async worker postMessage acknowledge where status().changed stays true until the worker replies.
  f.game.acknowledge.mockImplementation(() => {});
  const adapter = await f.mount();
  try {
    const first = await adapter.checkpoint();
    await adapter.acknowledgeCheckpoint?.({...first, bytes: first.bytes.slice()});
    expect(adapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "UNCHANGED"});
    f.setRevision("2");
    expect(adapter.getCheckpointAvailability()).toMatchObject({available: true, blocker: null, revision: "2"});
  } finally {await adapter.exit();}
});

it("tracks dynamic logical canvas dimensions for OffscreenCanvas aspect ratio and exposes openSyncGroup and syncClientURL", async () => {
  const f = fixture();
  const openSyncGroup = vi.fn();
  const syncClient = vi.fn(async () => "blob:sync-client");
  vi.mocked(IndexedProjectContent).mockImplementation(function () {
    return {project: vi.fn(async () => []), read: vi.fn(), openSyncGroup, syncClient, close: f.closeContent} as unknown as IndexedProjectContent;
  });
  const content = {assetIndex: {}, contentSession: {inputPolicy: () => ({bridge: "SYNC_WORKER"})},
    onFailure: vi.fn(), signal: new AbortController().signal} as unknown as AdapterContentOptions;
  const adapter = await mountBgi(parameters, document.body, window, null, content, vi.fn());
  try {
    const createOptions = f.create.mock.calls[0]?.[0] as {onSize?: (w: number, h: number) => void; openSyncGroup?: unknown; syncClientURL?: string};
    expect(typeof createOptions.onSize).toBe("function");
    expect(createOptions.openSyncGroup).toBe(openSyncGroup);
    expect(createOptions.syncClientURL).toBe("blob:sync-client");
    expect(syncClient).toHaveBeenCalledWith(parameters.runtimeBaseURL);
    createOptions.onSize?.(800, 600);
    const canvas = adapter.getCanvas()!;
    expect(canvas.dataset.logicalWidth).toBe("800");
    expect(canvas.dataset.logicalHeight).toBe("600");
    expect(canvas.dataset.retromDisplaySize).toBe("800x600");
    expect(adapter.getDisplayAspectRatio?.()).toBeCloseTo(4 / 3, 6);
    createOptions.onSize?.(1920, 1080);
    expect(adapter.getDisplayAspectRatio?.()).toBeCloseTo(16 / 9, 6);
    expect(canvas.dataset.retromDisplaySize).toBe("1920x1080");
  } finally {await adapter.exit();}
});

it("passes overlayRoots and overlayFontPath into core.create and isolates patched save scope from original", async () => {
  const f = fixture();
  const overlayRoot = ".retrom/patches/chs";
  const overlayFontPath = ".retrom/patches/chs/font.otf";
  const patchedScope = `${parameters.contentDigest}:${overlayRoot}`;
  const patchedSnapshot: BgiSnapshot = {format: "bgi-save-files", version: 1, scope: patchedScope,
    files: [{path: "userdata/bgi0000.cad", data: btoa("p".repeat(128))}]};
  f.game.export.mockResolvedValue({snapshot: patchedSnapshot, revision: "1"});
  const content = {assetIndex: {}, contentSession: {}, onFailure: vi.fn(), signal: new AbortController().signal} as unknown as AdapterContentOptions;

  // Original save cannot restore into patched launch (cross-variant scope rejected).
  await expect(mountBgi({...parameters, overlayRoot, overlayFontPath}, document.body, window,
    encodeBgiSave(snapshot(), parameters.contentDigest), content, vi.fn())).rejects.toThrow("BGI_CHECKPOINT_INVALID");

  // Patched save restores cleanly into patched launch and forwards overlay options to core.create.
  const adapter = await mountBgi({...parameters, overlayRoot, overlayFontPath}, document.body, window,
    encodeBgiSave(patchedSnapshot, patchedScope), content, vi.fn());
  try {
    expect(f.create.mock.calls.at(-1)?.[0]).toMatchObject({
      overlayRoots: [overlayRoot],
      overlayFontPath,
      identity: patchedScope,
    });
  } finally {await adapter.exit();}

  // Unpatched launch keeps overlayRoots: [], overlayFontPath: null, and legacy contentDigest identity.
  const origAdapter = await f.mount();
  try {
    expect(f.create.mock.calls.at(-1)?.[0]).toMatchObject({
      overlayRoots: [],
      overlayFontPath: null,
      identity: parameters.contentDigest,
    });
  } finally {await origAdapter.exit();}
});

it("selects panCjkFallbackFontAssetPath (assets/ethornell/font.ttf) only for extended CJK fontPriority translations", async () => {
  const runWithHook = async (hookJson: {fontPriority: boolean; extCjk: boolean; byText: Record<string, string>}) => {
    fixture();
    const hookBytes = encodeRetromTextHookBinary({version: 1, speakers: {}, byId: {}, ...hookJson});
    const open = vi.fn(async (source: {url: string}) => ({
      id: source.url,
      abi: "content-io-v1" as const,
      sizeBytes: hookBytes.byteLength,
      readInto: vi.fn(),
      tryReadInto: () => null,
      stream: async function* () {yield hookBytes;},
      close: vi.fn(async () => {}),
    }));
    const materialize = vi.fn(async (id: string) => ({
      kind: "BYTES" as const,
      bytes: hookBytes,
      receipt: {
        objectKey: id,
        storageGeneration: "g",
        sizeBytes: hookBytes.byteLength,
        localSha256: "e".repeat(64),
        assurance: "EXPECTED_SHA256" as const,
        pinnedEtag: null,
      },
    }));
    const content = {
      assetIndex: {[panCjkFallbackFontAssetPath]: {sha256: "f".repeat(64), sizeBytes: 16_000_000}},
      contentSession: {open, materialize, closeFile: vi.fn(), inputPolicy: () => eagerPolicy(64 * 1024 * 1024)},
      onFailure: vi.fn(),
      signal: new AbortController().signal,
    } as unknown as AdapterContentOptions;
    vi.mocked(loadCoreModule).mockClear();
    const adapter = await mountBgi(
      {...parameters, translation: {url: "http://localhost/tr.rthk", sha256: "e".repeat(64), sizeBytes: hookBytes.byteLength}},
      document.body, window, null, content, vi.fn(),
    );
    const call = vi.mocked(loadCoreModule).mock.calls.at(-1)?.[0];
    await adapter.exit();
    return call;
  };

  const bmpCall = await runWithHook({fontPriority: true, extCjk: false, byText: {"開始": "开始"}});
  expect(bmpCall?.sharedAssets).toEqual(sharedVnCjkFontAsset);

  const extWithoutPriorityCall = await runWithHook({fontPriority: false, extCjk: true, byText: {"開始": "开始𠮷"}});
  expect(extWithoutPriorityCall?.sharedAssets).toEqual(sharedVnCjkFontAsset);

  const extPriorityCall = await runWithHook({fontPriority: true, extCjk: true, byText: {"開始": "开始𠮷"}});
  expect(extPriorityCall?.sharedAssets).toBeUndefined();
});
