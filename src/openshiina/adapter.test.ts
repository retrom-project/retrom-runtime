import {afterEach, expect, it, vi} from "vitest";
import {mountOpenShiina} from "./adapter.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {loadCoreModule} from "../provider/core-module.js";
import {rangePolicy} from "../provider/content-policies.js";
import {createVnTranslationDocument, shortOriginalHash} from "../translation/schema.js";
import {decodeRetromTextHookBinary} from "../translation/text-hook.js";
import {encodeOpenShiinaSave, openshiinaSaveFormat, type OpenShiinaSnapshot} from "./checkpoint.js";
import type {AdapterContentOptions, AdapterContentSession} from "../provider/content-inputs.js";

vi.mock("../provider/core-module.js", () => ({loadCoreModule: vi.fn()}));
vi.mock("../provider/indexed-project-content.js", () => ({IndexedProjectContent: vi.fn()}));
afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren();});

const parameters = {
  contentDigest: "a".repeat(64),
  projectIndexURL: "http://localhost/index.json",
  textEncoding: "auto" as const,
  runtimeBaseURL: "http://localhost/core/",
};

const snapshot = (): OpenShiinaSnapshot => ({
  format: "openshiina-save-files",
  version: 1,
  scope: parameters.contentDigest,
  files: [
    {path: "global/sys.bin", data: btoa("g".repeat(64))},
    {path: "slots/slot000.bin", data: btoa("p".repeat(128))},
  ],
});

const png = () => new Blob([Uint8Array.of(137, 80, 78, 71)], {type: "image/png"});

function fixture(exportExtra?: {screenshot?: Blob | "UNCHANGED"; screenshotUnchanged?: boolean}) {
  let revision = "1", acknowledged = "0", progress = true;
  const reportExit = vi.fn();
  const game = {
    frames: () => 60,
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
    module: {abi: "openshiina-host-v1", create},
    assets: {
      "openshiina.wasm": "blob:verified-openshiina-wasm",
      "openshiina-worker.mjs": "blob:verified-openshiina-worker",
      "audio-worklet.mjs": "blob:verified-openshiina-audio",
      "font.ttf": "blob:verified-openshiina-font",
    },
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
    mountOpenShiina(parameters, document.body, window, restore, content, reportExit);
  return {
    game, create, closeContent, closeModule, mount, reportExit,
    triggerExit: () => triggerExit?.(),
    setRevision: (value: string) => {revision = value;},
    setAcknowledged: (value: string) => {acknowledged = value;},
    noSave: () => {progress = false;},
  };
}

it("restores native ShiinaRio progress before boot and passes verified asset URLs and textEncoding", async () => {
  const f = fixture(), adapter = await f.mount(encodeOpenShiinaSave(snapshot(), snapshot().scope));
  try {
    expect(f.create.mock.calls[0]?.[0]).toMatchObject({
      restore: snapshot(),
      wasmURL: "blob:verified-openshiina-wasm",
      workerURL: "blob:verified-openshiina-worker",
      audioWorkletURL: "blob:verified-openshiina-audio",
      fontURL: "blob:verified-openshiina-font",
      textEncoding: "auto",
    });
    expect(adapter.getCheckpointAvailability()).toMatchObject({
      available: true,
      save: {capture: "IN_GAME", restore: "IN_GAME", dataKind: "PROGRESS"},
    });
    expect(adapter.getFrameCount()).toBe(60);
    adapter.setVolume?.(0.5);
    expect(f.game.volume).toHaveBeenCalledWith(0.5);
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

it("acknowledges only persisted matching revisions across gzip copies and propagates save screenshot status", async () => {
  const shot = png();
  const f = fixture({screenshot: shot}), adapter = await f.mount();
  try {
    const checkpoint = await adapter.checkpoint();
    expect(checkpoint.format).toBe(openshiinaSaveFormat);
    expect(checkpoint.screenshot).toBe(shot);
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
  f.create.mockRejectedValueOnce(new Error("openshiina init failed"));
  await expect(f.mount()).rejects.toThrow("openshiina init failed");
  expect(f.closeModule).toHaveBeenCalledTimes(2);
  expect(document.querySelector("canvas")).toBeNull();
});

it("protects existing screenshots on exit when NO_SAVE, UNCHANGED, or trailing flush marks screenshot UNCHANGED", async () => {
  const fresh = fixture();
  fresh.noSave();
  fresh.setAcknowledged("1");
  const freshAdapter = await fresh.mount();
  try {
    fresh.triggerExit();
    await vi.waitFor(() => expect(fresh.reportExit).toHaveBeenCalledOnce());
    expect(fresh.reportExit).toHaveBeenCalledWith(undefined);
    expect(fresh.game.export).not.toHaveBeenCalled();
    expect(fresh.game.screenshot).not.toHaveBeenCalled();
  } finally {await freshAdapter.exit();}

  const restored = fixture();
  restored.setAcknowledged("1");
  const restoredAdapter = await restored.mount(encodeOpenShiinaSave(snapshot(), snapshot().scope));
  try {
    restored.triggerExit();
    await vi.waitFor(() => expect(restored.reportExit).toHaveBeenCalledOnce());
    expect(restored.reportExit).toHaveBeenCalledWith(undefined);
    expect(restored.game.export).not.toHaveBeenCalled();
    expect(restored.game.screenshot).not.toHaveBeenCalled();
  } finally {await restoredAdapter.exit();}

  const unchangedShot = fixture({screenshot: "UNCHANGED"});
  const unchangedShotAdapter = await unchangedShot.mount();
  try {
    unchangedShot.triggerExit();
    await vi.waitFor(() => expect(unchangedShot.reportExit).toHaveBeenCalledOnce());
    expect(unchangedShot.reportExit.mock.calls[0]?.[0]).toMatchObject({
      checkpoint: {format: openshiinaSaveFormat, screenshot: "UNCHANGED"},
      screenshot: null,
    });
    expect(unchangedShot.game.screenshot).not.toHaveBeenCalled();
  } finally {await unchangedShotAdapter.exit();}

  const savedShot = png();
  const unsynced = fixture({screenshot: savedShot});
  const unsyncedAdapter = await unsynced.mount();
  try {
    unsynced.triggerExit();
    await vi.waitFor(() => expect(unsynced.reportExit).toHaveBeenCalledOnce());
    expect(unsynced.reportExit.mock.calls[0]?.[0]).toMatchObject({
      checkpoint: {format: openshiinaSaveFormat, screenshot: savedShot},
      screenshot: savedShot,
    });
  } finally {await unsyncedAdapter.exit();}
});

it("forwards overlayRoots and overlayFontPath, filters IndexedProjectContent, and isolates patched save scope", async () => {
  const overlayRoot = ".retrom/patches/chs";
  const overlayFontPath = ".retrom/patches/chs/font.ttf";
  const patchedScope = `${parameters.contentDigest}:${overlayRoot}`;
  const otherScope = `${parameters.contentDigest}:.retrom/patches/cht`;
  const patchedSnapshot: OpenShiinaSnapshot = {
    ...snapshot(),
    scope: patchedScope,
  };
  const f = fixture();
  f.game.export.mockResolvedValue({snapshot: patchedSnapshot, revision: "1"});
  const content = {
    assetIndex: {},
    contentSession: {},
    onFailure: vi.fn(),
    signal: new AbortController().signal,
  } as unknown as AdapterContentOptions;

  // Cross-variant restores fail closed in both directions and across different patches.
  await expect(mountOpenShiina(
    {...parameters, textEncoding: "gbk", overlayRoot, overlayFontPath},
    document.body, window, encodeOpenShiinaSave(snapshot(), parameters.contentDigest), content, vi.fn(),
  )).rejects.toThrow("OPENSHIINA_CHECKPOINT_INVALID");

  await expect(mountOpenShiina(
    parameters, document.body, window, encodeOpenShiinaSave(patchedSnapshot, patchedScope), content, vi.fn(),
  )).rejects.toThrow("OPENSHIINA_CHECKPOINT_INVALID");

  await expect(mountOpenShiina(
    {...parameters, textEncoding: "gbk", overlayRoot, overlayFontPath},
    document.body, window, encodeOpenShiinaSave({...snapshot(), scope: otherScope}, otherScope), content, vi.fn(),
  )).rejects.toThrow("OPENSHIINA_CHECKPOINT_INVALID");

  // Patched launch restores matching patched save and forwards active overlay parameters.
  const patchedAdapter = await mountOpenShiina(
    {...parameters, textEncoding: "gbk", overlayRoot, overlayFontPath},
    document.body, window, encodeOpenShiinaSave(patchedSnapshot, patchedScope), content, vi.fn(),
  );
  try {
    expect(vi.mocked(IndexedProjectContent).mock.calls.at(-1)).toEqual([
      content,
      "OPENSHIINA_PROJECT_INDEX_INVALID",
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

  // Original launch keeps empty overlayRoots, null overlayFontPath, and legacy contentDigest identity.
  const originalAdapter = await mountOpenShiina(parameters, document.body, window, null, content, vi.fn());
  try {
    expect(vi.mocked(IndexedProjectContent).mock.calls.at(-1)).toEqual([
      content,
      "OPENSHIINA_PROJECT_INDEX_INVALID",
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

it("compiles optional translation blob to RTXTTHK1 textHook and yields when overlayRoot is active", async () => {
  const bytes = new TextEncoder().encode(JSON.stringify(createVnTranslationDocument({
    engine: "shiina",
    sourceDigest: parameters.contentDigest,
    extractedAt: "2026-12-25T00:00:00Z",
    speakers: {ヒロイン: "女主"},
    files: [{path: "start.scn", entries: [
      {id: "1", kind: "dialogue", original: "おはよう", translation: "【Retrom实测】鲷鱼烧·邋遢·骤", origHash: shortOriginalHash("おはよう")},
    ]}],
  })));
  const translation = {url: "/tr/zh.json", sha256: "e".repeat(64), sizeBytes: bytes.byteLength};
  const makeContent = () => {
    const open = vi.fn(async () => ({id: "tr-1", close: vi.fn(async () => {})}));
    const session = {
      inputPolicy: () => rangePolicy("ASYNC", 256),
      open,
      materialize: vi.fn(async () => ({kind: "BYTES" as const, bytes})),
      closeFile: vi.fn(async () => {}),
    };
    return {
      open,
      content: {assetIndex: {}, contentSession: session as unknown as AdapterContentSession, onFailure: vi.fn(), signal: new AbortController().signal} as unknown as AdapterContentOptions,
    };
  };

  const f1 = fixture();
  const c1 = makeContent();
  const a1 = await mountOpenShiina({...parameters, translation}, document.body, window, null, c1.content, f1.reportExit);
  try {
    const hook = f1.create.mock.calls[0]?.[0]?.textHook as Uint8Array;
    expect(hook).toBeInstanceOf(Uint8Array);
    expect(decodeRetromTextHookBinary(hook)).toMatchObject({
      fontPriority: true,
      speakers: {ヒロイン: "女主"},
      byText: {おはよう: "【Retrom实测】鲷鱼烧·邋遢·骤"},
    });
  } finally {await a1.exit();}

  const f2 = fixture();
  const c2 = makeContent();
  const a2 = await mountOpenShiina({...parameters, overlayRoot: ".retrom/patches/chs", translation}, document.body, window, null, c2.content, f2.reportExit);
  try {
    expect(f2.create.mock.calls[0]?.[0]?.textHook).toBeUndefined();
    expect(c2.open).not.toHaveBeenCalled();
  } finally {await a2.exit();}
});
