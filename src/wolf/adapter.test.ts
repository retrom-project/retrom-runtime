import {afterEach, expect, it, vi} from "vitest";
import {mountWolf, wolfBrowserAssets, wolfStartupAssets} from "./adapter.js";
import {loadCoreAsset} from "../provider/core-assets.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {loadCoreModule} from "../provider/core-module.js";
import {touchGamepadProfiles} from "../provider/touch-gamepad-layout.js";
import {eagerPolicy} from "../provider/content-policies.js";
import {encodeRetromTextHookBinary} from "../translation/text-hook.js";
import {encodeWolfSave, wolfSaveFormat, type WolfSnapshot} from "./checkpoint.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";

vi.mock("../provider/core-assets.js", () => ({loadCoreAsset: vi.fn()}));
vi.mock("../provider/core-module.js", () => ({loadCoreModule: vi.fn()}));
vi.mock("../provider/indexed-project-content.js", () => ({IndexedProjectContent: vi.fn()}));
afterEach(() => {vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren();});

const parameters = {
  contentDigest: "a".repeat(64),
  projectIndexURL: "http://localhost/index.json",
  textEncoding: "auto" as const,
  runtimeBaseURL: "http://localhost/core/",
};

const snapshot = (): WolfSnapshot => ({
  format: "wolf-save-files",
  version: 1,
  scope: parameters.contentDigest,
  files: [
    {path: "save/commondata.sav", data: btoa("cfg".repeat(16))},
    {path: "save/savedata01.sav", data: btoa("slot".repeat(32))},
  ],
});

const png = () => new Blob([Uint8Array.of(137, 80, 78, 71)], {type: "image/png"});

function fixture(exportExtra?: {screenshot?: Blob | "UNCHANGED"; screenshotUnchanged?: boolean}) {
  let revision = "1", acknowledged = "0", progress = true;
  const reportExit = vi.fn();
  const game = {
    frames: () => 60,
    size: () => ({width: 800, height: 600}),
    status: () => ({progress, revision, changed: revision !== acknowledged}),
    acknowledge: vi.fn((captured: string) => {if (revision === captured) {acknowledged = captured;}}),
    export: vi.fn(async () => ({snapshot: snapshot(), revision, ...exportExtra})),
    screenshot: vi.fn(async () => png()),
    pause: vi.fn(async () => {}),
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    volume: vi.fn(),
  };
  let triggerExit: (() => void) | undefined;
  const create = vi.fn(async (options: Record<string, unknown>) => {
    triggerExit = options.onExit as (() => void) | undefined;
    return game;
  });
  const closeModule = vi.fn();
  const closeContent = vi.fn(async () => {});
  vi.mocked(IndexedProjectContent).mockImplementation(function () {
    return {project: vi.fn(async () => []), read: vi.fn(), close: closeContent} as unknown as IndexedProjectContent;
  });
  vi.mocked(loadCoreModule).mockResolvedValue({
    module: {abi: "wolf-host-v1", create},
    assets: {
      "wolf_bg.wasm": "blob:verified-wolf-wasm",
      "wolf-worker.mjs": "blob:verified-wolf-worker",
      "audio-worklet.mjs": "blob:verified-wolf-audio",
    },
    close: closeModule,
  });
  const content = {
    assetIndex: {},
    contentSession: {},
    onFailure: vi.fn(),
    signal: new AbortController().signal,
  } as unknown as AdapterContentOptions;
  const mount = (restore: Uint8Array | null = null) =>
    mountWolf(parameters, document.body, window, restore, content, reportExit);
  return {
    game, create, closeContent, closeModule, mount, reportExit, content,
    triggerExit: () => triggerExit?.(),
    setRevision: (value: string) => {revision = value;},
    setAcknowledged: (value: string) => {acknowledged = value;},
    noSave: () => {progress = false;},
  };
}

it("restores native WOLF saves before boot, uses native gamepad without pointer dual-mapping, and cleans up on exit", async () => {
  const f = fixture(), adapter = await f.mount(encodeWolfSave(snapshot(), snapshot().scope));
  try {
    expect(wolfBrowserAssets).toContain("font.ttf");
    expect(wolfStartupAssets).not.toContain("font.ttf");
    expect(wolfBrowserAssets).toContain("soundfont.sf2");
    expect(wolfStartupAssets).not.toContain("soundfont.sf2");
    expect(wolfBrowserAssets).toContain("wolf-ogv.wasm");
    expect(wolfStartupAssets).not.toContain("wolf-ogv.wasm");
    expect(vi.mocked(loadCoreModule).mock.calls[0]?.[0].files).toEqual([...wolfStartupAssets]);
    expect(loadCoreAsset).not.toHaveBeenCalled();
    expect(f.create.mock.calls[0]?.[0]).toMatchObject({
      restore: snapshot(),
      wasmURL: "blob:verified-wolf-wasm",
      workerURL: "blob:verified-wolf-worker",
      audioWorkletURL: "blob:verified-wolf-audio",
      textEncoding: "auto",
      executionMode: "compat",
      renderer: "auto",
      virtualKeys: false,
      overlayRoots: [],
      overlayFontPath: null,
    });
    expect(f.create.mock.calls[0]?.[0].fontURL).toBeUndefined();
    expect(typeof f.create.mock.calls[0]?.[0].loadFont).toBe("function");
    expect(typeof f.create.mock.calls[0]?.[0].loadSoundfont).toBe("function");
    expect(typeof f.create.mock.calls[0]?.[0].loadOgvDecoder).toBe("function");
    // Native Gamepad API is polled directly by wolf.mjs: adapter must NOT install gamepadCursor (no dual-mapping).
    expect(adapter.gamepadCursor).toBeUndefined();
    expect(document.querySelector("[data-gamepad-cursor]")).toBeNull();
    expect(adapter.touchGamepad).toEqual(touchGamepadProfiles.action);

    expect(adapter.getCheckpointAvailability()).toMatchObject({
      available: true,
      save: {capture: "IN_GAME", restore: "IN_GAME", dataKind: "PROGRESS"},
    });
    expect(adapter.getFrameCount()).toBe(60);
    expect(adapter.getDisplayAspectRatio?.()).toBeCloseTo(800 / 600);
    adapter.setVolume?.(0.4);
    expect(f.game.volume).toHaveBeenCalledWith(0.4);
    await adapter.pause();
    await adapter.resume();
    expect(f.game.pause).toHaveBeenCalledOnce();
    expect(f.game.resume).toHaveBeenCalledOnce();
  } finally {await adapter.exit();}
  expect(f.game.close).toHaveBeenCalledOnce();
  expect(f.closeModule).toHaveBeenCalledOnce();
  expect(f.closeContent).toHaveBeenCalledOnce();
  expect(document.querySelector("canvas")).toBeNull();
});

it("acknowledges only persisted matching revisions and propagates screenshotUnchanged", async () => {
  const f = fixture({screenshotUnchanged: true}), adapter = await f.mount();
  try {
    const checkpoint = await adapter.checkpoint();
    expect(checkpoint.format).toBe(wolfSaveFormat);
    expect(checkpoint.screenshot).toBe("UNCHANGED");
    expect(f.game.acknowledge).not.toHaveBeenCalled();

    // Newer write before acking revision 1 keeps checkpoint available for revision 2.
    f.setRevision("2");
    await adapter.acknowledgeCheckpoint?.({...checkpoint, bytes: checkpoint.bytes.slice()});
    expect(f.game.acknowledge).toHaveBeenLastCalledWith("1");
    expect(adapter.getCheckpointAvailability()).toMatchObject({available: true, revision: "2"});

    const latest = await adapter.checkpoint();
    await adapter.acknowledgeCheckpoint?.({...latest, bytes: latest.bytes.slice()});
    expect(adapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "UNCHANGED"});
  } finally {await adapter.exit();}
});

it("reports NO_SAVE for settings-only state and cleans up verified assets on init or ABI mismatch", async () => {
  const f = fixture();
  f.noSave();
  const adapter = await f.mount();
  expect(adapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "NO_SAVE"});
  await adapter.exit();
  await adapter.exit();
  expect(f.closeContent).toHaveBeenCalledOnce();

  f.create.mockRejectedValueOnce(new Error("WOLF_BOOT_FAILED"));
  await expect(f.mount()).rejects.toThrow("WOLF_BOOT_FAILED");
  expect(f.closeModule).toHaveBeenCalledTimes(2);
  expect(document.querySelector("canvas")).toBeNull();

  vi.mocked(loadCoreModule).mockResolvedValueOnce({
    module: {abi: "wrong-abi", create: f.create},
    assets: {},
    close: f.closeModule,
  });
  await expect(f.mount()).rejects.toThrow("WOLF_CORE_ABI_MISMATCH");
});

it("reports EXIT_REQUESTED at most once, closes checkpoint availability, and preserves existing screenshots", async () => {
  const fresh = fixture();
  fresh.noSave();
  fresh.setAcknowledged("1");
  const freshAdapter = await fresh.mount();
  try {
    fresh.triggerExit();
    fresh.triggerExit();
    await vi.waitFor(() => expect(fresh.reportExit).toHaveBeenCalledOnce());
    expect(fresh.reportExit).toHaveBeenCalledWith(undefined);
    expect(freshAdapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "NOT_READY"});
    expect(fresh.game.export).not.toHaveBeenCalled();
  } finally {await freshAdapter.exit();}

  const trailingSettingsOnly = fixture({screenshotUnchanged: true});
  const trailingAdapter = await trailingSettingsOnly.mount();
  try {
    trailingSettingsOnly.triggerExit();
    await vi.waitFor(() => expect(trailingSettingsOnly.reportExit).toHaveBeenCalledOnce());
    expect(trailingSettingsOnly.reportExit.mock.calls[0]?.[0]).toMatchObject({
      checkpoint: {format: wolfSaveFormat, screenshot: "UNCHANGED"},
      screenshot: null,
    });
    expect(trailingSettingsOnly.game.screenshot).not.toHaveBeenCalled();
  } finally {await trailingAdapter.exit();}

  const savedShot = png();
  const unsynced = fixture({screenshot: savedShot});
  const unsyncedAdapter = await unsynced.mount();
  try {
    unsynced.triggerExit();
    await vi.waitFor(() => expect(unsynced.reportExit).toHaveBeenCalledOnce());
    expect(unsynced.reportExit.mock.calls[0]?.[0]).toMatchObject({
      checkpoint: {format: wolfSaveFormat, screenshot: savedShot},
      screenshot: savedShot,
    });
  } finally {await unsyncedAdapter.exit();}
});

it("forwards overlayRoots and overlayFontPath, filters IndexedProjectContent, and isolates patched save scope", async () => {
  const overlayRoot = ".retrom/patches/chs";
  const overlayFontPath = ".retrom/patches/chs/font.ttf";
  const patchedScope = `${parameters.contentDigest}:${overlayRoot}`;
  const otherScope = `${parameters.contentDigest}:.retrom/patches/cht`;
  const patchedSnapshot: WolfSnapshot = {...snapshot(), scope: patchedScope};
  const f = fixture();
  f.game.export.mockResolvedValue({snapshot: patchedSnapshot, revision: "1"});

  // Cross-variant restores fail closed in all directions.
  await expect(mountWolf(
    {...parameters, textEncoding: "gbk", overlayRoot, overlayFontPath},
    document.body, window, encodeWolfSave(snapshot(), parameters.contentDigest), f.content, vi.fn(),
  )).rejects.toThrow("WOLF_CHECKPOINT_INVALID");

  await expect(mountWolf(
    parameters, document.body, window, encodeWolfSave(patchedSnapshot, patchedScope), f.content, vi.fn(),
  )).rejects.toThrow("WOLF_CHECKPOINT_INVALID");

  await expect(mountWolf(
    {...parameters, textEncoding: "gbk", overlayRoot, overlayFontPath},
    document.body, window, encodeWolfSave({...snapshot(), scope: otherScope}, otherScope), f.content, vi.fn(),
  )).rejects.toThrow("WOLF_CHECKPOINT_INVALID");

  // Patched launch passes active overlayRoots and overlayFontPath and isolates save scope.
  const patchedAdapter = await mountWolf(
    {...parameters, textEncoding: "gbk", overlayRoot, overlayFontPath},
    document.body, window, encodeWolfSave(patchedSnapshot, patchedScope), f.content, vi.fn(),
  );
  try {
    expect(vi.mocked(IndexedProjectContent).mock.calls.at(-1)).toEqual([
      f.content,
      "WOLF_PROJECT_INDEX_INVALID",
      {overlayRoots: [overlayRoot]},
    ]);
    expect(f.create.mock.calls.at(-1)?.[0]).toMatchObject({
      textEncoding: "gbk",
      overlayRoots: [overlayRoot],
      overlayFontPath,
      identity: patchedScope,
      restore: patchedSnapshot,
    });
  } finally {await patchedAdapter.exit();}

  // Original launch keeps empty overlayRoots, null overlayFontPath, and bare contentDigest identity.
  const originalAdapter = await mountWolf(parameters, document.body, window, null, f.content, vi.fn());
  try {
    expect(vi.mocked(IndexedProjectContent).mock.calls.at(-1)).toEqual([
      f.content,
      "WOLF_PROJECT_INDEX_INVALID",
      {overlayRoots: []},
    ]);
    expect(f.create.mock.calls.at(-1)?.[0]).toMatchObject({
      textEncoding: "auto",
      overlayRoots: [],
      overlayFontPath: null,
      identity: parameters.contentDigest,
    });
  } finally {await originalAdapter.exit();}
});

it("lazy-loads soundfont.sf2 via verified Content I/O only on demand, retries on error, and aborts on exit", async () => {
  const f = fixture();
  const adapter = await f.mount();
  const loadSoundfont = f.create.mock.calls[0]?.[0].loadSoundfont as () => Promise<Uint8Array>;
  expect(loadCoreAsset).not.toHaveBeenCalled();

  vi.mocked(loadCoreAsset).mockRejectedValueOnce(new Error("CONTENT_IO_NETWORK_FAILED"));
  await expect(loadSoundfont()).rejects.toThrow("CONTENT_IO_NETWORK_FAILED");
  expect(loadCoreAsset).toHaveBeenCalledTimes(1);
  expect(vi.mocked(loadCoreAsset).mock.calls[0]?.slice(0, 4)).toEqual([
    f.content,
    "http://localhost/core/soundfont.sf2",
    "assets/wolf_web/soundfont.sf2",
    32 * 1024 * 1024,
  ]);

  const sf2 = Uint8Array.of(0x52, 0x49, 0x46, 0x46, 0x73, 0x66, 0x62, 0x6b);
  vi.mocked(loadCoreAsset).mockResolvedValueOnce(sf2);
  const first = await loadSoundfont();
  const second = await loadSoundfont();
  expect(loadCoreAsset).toHaveBeenCalledTimes(2);
  expect(Array.from(first)).toEqual(Array.from(sf2));
  expect(Array.from(second)).toEqual(Array.from(sf2));
  first[0] = 0;
  expect(second[0]).toBe(0x52);

  const signalPassed = vi.mocked(loadCoreAsset).mock.calls[1]?.[4];
  expect(signalPassed?.aborted).toBe(false);
  await adapter.exit();
  expect(signalPassed?.aborted).toBe(true);
  await expect(loadSoundfont()).rejects.toThrow("CONTENT_IO_ABORTED");
});

it("lazy-loads font.ttf via verified Content I/O only on demand, retries on error, and aborts on exit", async () => {
  const f = fixture();
  const adapter = await f.mount();
  const loadFont = f.create.mock.calls[0]?.[0].loadFont as () => Promise<Uint8Array>;
  expect(loadCoreAsset).not.toHaveBeenCalled();

  vi.mocked(loadCoreAsset).mockRejectedValueOnce(new Error("CONTENT_IO_NETWORK_FAILED"));
  await expect(loadFont()).rejects.toThrow("CONTENT_IO_NETWORK_FAILED");
  expect(loadCoreAsset).toHaveBeenCalledTimes(1);
  expect(vi.mocked(loadCoreAsset).mock.calls[0]?.slice(0, 4)).toEqual([
    f.content,
    "http://localhost/ons/cjk-font.otf",
    "assets/ons/cjk-font.otf",
    32 * 1024 * 1024,
  ]);

  const ttf = Uint8Array.of(0x00, 0x01, 0x00, 0x00, 0x00, 0x0c, 0x00, 0x80);
  vi.mocked(loadCoreAsset).mockResolvedValueOnce(ttf);
  const first = await loadFont();
  const second = await loadFont();
  expect(loadCoreAsset).toHaveBeenCalledTimes(2);
  expect(Array.from(first)).toEqual(Array.from(ttf));
  expect(Array.from(second)).toEqual(Array.from(ttf));
  first[0] = 0xff;
  expect(second[0]).toBe(0x00);

  const signalPassed = vi.mocked(loadCoreAsset).mock.calls[1]?.[4];
  expect(signalPassed?.aborted).toBe(false);
  await adapter.exit();
  expect(signalPassed?.aborted).toBe(true);
  await expect(loadFont()).rejects.toThrow("CONTENT_IO_ABORTED");
});

it("lazy-loads wolf-ogv.wasm via verified Content I/O only on demand, retries on error, and aborts on exit", async () => {
  const f = fixture();
  const adapter = await f.mount();
  const loadOgvDecoder = f.create.mock.calls[0]?.[0].loadOgvDecoder as () => Promise<Uint8Array>;
  expect(loadCoreAsset).not.toHaveBeenCalled();

  vi.mocked(loadCoreAsset).mockRejectedValueOnce(new Error("CONTENT_IO_NETWORK_FAILED"));
  await expect(loadOgvDecoder()).rejects.toThrow("CONTENT_IO_NETWORK_FAILED");
  expect(loadCoreAsset).toHaveBeenCalledTimes(1);
  expect(vi.mocked(loadCoreAsset).mock.calls[0]?.slice(0, 4)).toEqual([
    f.content,
    "http://localhost/core/wolf-ogv.wasm",
    "assets/wolf_web/wolf-ogv.wasm",
    4 * 1024 * 1024,
  ]);

  const wasm = Uint8Array.of(0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00);
  vi.mocked(loadCoreAsset).mockResolvedValueOnce(wasm);
  const first = await loadOgvDecoder();
  const second = await loadOgvDecoder();
  expect(loadCoreAsset).toHaveBeenCalledTimes(2);
  expect(Array.from(first)).toEqual(Array.from(wasm));
  expect(Array.from(second)).toEqual(Array.from(wasm));
  first[0] = 0xff;
  expect(second[0]).toBe(0x00);

  const signalPassed = vi.mocked(loadCoreAsset).mock.calls[1]?.[4];
  expect(signalPassed?.aborted).toBe(false);
  await adapter.exit();
  expect(signalPassed?.aborted).toBe(true);
  await expect(loadOgvDecoder()).rejects.toThrow("CONTENT_IO_ABORTED");
});

it("loads optional RTXTTHK1 translation binary into coreOptions.textHook and skips it when overlayRoot is active", async () => {
  const f = fixture();
  const binary = encodeRetromTextHookBinary({
    version: 1,
    fontPriority: true,
    speakers: {"主人公": "主角"},
    byId: {},
    byText: {"\\cself[5]の鍵を開けた": "打开了\\cself[5]的门"},
  });
  const open = vi.fn(async () => ({
    id: "tr",
    abi: "content-io-v1" as const,
    sizeBytes: binary.byteLength,
    readInto: vi.fn(),
    tryReadInto: () => null,
    stream: async function* () {yield binary;},
    close: vi.fn(async () => {}),
  }));
  const content = {
    assetIndex: {},
    contentSession: {
      open,
      materialize: vi.fn(async () => ({
        kind: "BYTES" as const,
        bytes: binary,
        receipt: {
          objectKey: "tr",
          storageGeneration: "g",
          sizeBytes: binary.byteLength,
          localSha256: "e".repeat(64),
          assurance: "EXPECTED_SHA256" as const,
          pinnedEtag: null,
        },
      })),
      closeFile: vi.fn(),
      inputPolicy: () => eagerPolicy(64 * 1024 * 1024),
    },
    onFailure: vi.fn(),
    signal: new AbortController().signal,
  } as unknown as AdapterContentOptions;
  const translation = {url: "http://localhost/tr.rthk", sha256: "e".repeat(64), sizeBytes: binary.byteLength};

  const translated = await mountWolf({...parameters, translation}, document.body, window, null, content, vi.fn());
  try {
    expect(open).toHaveBeenCalledOnce();
    expect(f.create.mock.calls[0]?.[0].textHook).toEqual(binary);
  } finally {await translated.exit();}

  open.mockClear();
  const overlaid = await mountWolf(
    {...parameters, overlayRoot: ".retrom/patches/chs", translation},
    document.body, window, null, content, vi.fn(),
  );
  try {
    expect(open).not.toHaveBeenCalled();
    expect(f.create.mock.calls[1]?.[0].textHook).toBeUndefined();
  } finally {await overlaid.exit();}
});
