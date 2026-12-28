import {afterEach, expect, it, vi} from "vitest";
import {mountLivenyan, livenyanBrowserAssets, livenyanDerivedMediaDir, livenyanDerivedMediaManifestPath} from "./adapter.js";
import {loadCoreAsset} from "../provider/core-assets.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {loadCoreModule} from "../provider/core-module.js";
import {rangePolicy} from "../provider/content-policies.js";
import {livemakerTarget} from "../providers/retrom-runtime/livenyan-declaration.js";
import {createVnTranslationDocument, shortOriginalHash} from "../translation/schema.js";
import {decodeRetromTextHookBinary} from "../translation/text-hook.js";
import {encodeLivenyanSave, livenyanSaveFormat, type LivenyanSnapshot} from "./checkpoint.js";
import type {AdapterContentOptions, AdapterContentSession} from "../provider/content-inputs.js";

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

const snapshot = (): LivenyanSnapshot => ({
  format: "livenyan-save-files",
  version: 1,
  scope: parameters.contentDigest,
  files: [
    {path: "global/status.bin", data: btoa("g".repeat(64))},
    {path: "slots/save.dat", data: btoa("p".repeat(128))},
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
    module: {abi: "livenyan-host-v1", create},
    assets: {
      "livenyan_bg.wasm": "blob:verified-livenyan-wasm",
      "livenyan-worker.mjs": "blob:verified-livenyan-worker",
      "audio-worklet.mjs": "blob:verified-livenyan-audio",
      "font.ttf": "blob:verified-livenyan-font",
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
  const mount = (restore: Uint8Array | null = null, extra?: Partial<typeof parameters & {overlayRoot?: string | null; overlayFontPath?: string | null; textCodepagePath?: string | null}>) =>
    mountLivenyan({...parameters, ...extra}, document.body, window, restore, content, reportExit);
  return {
    game, create, closeContent, closeModule, content, mount, reportExit,
    triggerExit: () => triggerExit?.(),
    setRevision: (value: string) => {revision = value;},
    setAcknowledged: (value: string) => {acknowledged = value;},
    noSave: () => {progress = false;},
  };
}

it("restores LiveMaker progress before boot and passes verified asset URLs and textEncoding", async () => {
  const f = fixture(), adapter = await f.mount(encodeLivenyanSave(snapshot(), snapshot().scope));
  try {
    expect(f.create.mock.calls[0]?.[0]).toMatchObject({
      restore: snapshot(),
      wasmURL: "blob:verified-livenyan-wasm",
      workerURL: "blob:verified-livenyan-worker",
      audioWorkletURL: "blob:verified-livenyan-audio",
      fontURL: "blob:verified-livenyan-font",
      textEncoding: "auto",
      derivedMediaManifestPath: livenyanDerivedMediaManifestPath,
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

it("acknowledges persisted matching revisions and handles NO_SAVE and exit screenshots", async () => {
  const shot = png();
  const f = fixture({screenshot: shot}), adapter = await f.mount();
  try {
    const checkpoint = await adapter.checkpoint();
    expect(checkpoint.format).toBe(livenyanSaveFormat);
    expect(checkpoint.screenshot).toBe(shot);
    f.setRevision("2");
    await adapter.acknowledgeCheckpoint?.({...checkpoint, bytes: checkpoint.bytes.slice()});
    expect(f.game.acknowledge).toHaveBeenLastCalledWith("1");
    expect(adapter.getCheckpointAvailability()).toMatchObject({available: true, revision: "2"});
    const latest = await adapter.checkpoint();
    await adapter.acknowledgeCheckpoint?.({...latest, bytes: latest.bytes.slice()});
    expect(adapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "UNCHANGED"});
  } finally {await adapter.exit();}

  const noSave = fixture();
  noSave.noSave();
  const noSaveAdapter = await noSave.mount();
  try {
    expect(noSaveAdapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "NO_SAVE"});
    noSave.triggerExit();
    await vi.waitFor(() => expect(noSave.reportExit).toHaveBeenCalledOnce());
    expect(noSave.reportExit).toHaveBeenCalledWith(undefined);
  } finally {await noSaveAdapter.exit();}
});

it("passes overlayRoots, overlayFontPath, textCodepagePath into core.create and isolates patched save scope from original", async () => {
  const overlayRoot = ".retrom/patches/syyh_CHS";
  const overlayFontPath = `${overlayRoot}/font.ttf`;
  const textCodepagePath = `${overlayRoot}/metadata/text-codepage.bin`;
  const patchedScope = `${parameters.contentDigest}:${overlayRoot}`;
  const originalSave = encodeLivenyanSave(snapshot(), parameters.contentDigest);
  const patchedSnap: LivenyanSnapshot = {...snapshot(), scope: patchedScope};
  const patchedSave = encodeLivenyanSave(patchedSnap, patchedScope);

  const f1 = fixture();
  await expect(f1.mount(originalSave, {overlayRoot, overlayFontPath, textCodepagePath}))
    .rejects.toThrow("LIVENYAN_CHECKPOINT_INVALID");

  const f2 = fixture();
  const patchedAdapter = await f2.mount(patchedSave, {overlayRoot, overlayFontPath, textCodepagePath});
  try {
    expect(vi.mocked(IndexedProjectContent)).toHaveBeenLastCalledWith(
      expect.anything(),
      "LIVENYAN_PROJECT_INDEX_INVALID",
      {overlayRoots: [overlayRoot], allowedMetadataPrefixes: [livenyanDerivedMediaDir]},
    );
    expect(f2.create.mock.calls[0]?.[0]).toMatchObject({
      identity: patchedScope,
      overlayRoots: [overlayRoot],
      overlayFontPath,
      textCodepagePath,
      derivedMediaManifestPath: livenyanDerivedMediaManifestPath,
    });
  } finally {await patchedAdapter.exit();}

  const f3 = fixture();
  await expect(f3.mount(patchedSave)).rejects.toThrow("LIVENYAN_CHECKPOINT_INVALID");

  const f4 = fixture();
  const originalAdapter = await f4.mount(originalSave);
  try {
    expect(vi.mocked(IndexedProjectContent)).toHaveBeenLastCalledWith(
      expect.anything(),
      "LIVENYAN_PROJECT_INDEX_INVALID",
      {overlayRoots: [], allowedMetadataPrefixes: [livenyanDerivedMediaDir]},
    );
    expect(f4.create.mock.calls[0]?.[0]).toMatchObject({
      identity: parameters.contentDigest,
      overlayRoots: [],
      overlayFontPath: null,
      textCodepagePath: null,
      derivedMediaManifestPath: livenyanDerivedMediaManifestPath,
    });
  } finally {await originalAdapter.exit();}
});

it("compiles optional translation blob to RTXTTHK1 textHook and yields when overlayRoot is active", async () => {
  const bytes = new TextEncoder().encode(JSON.stringify(createVnTranslationDocument({
    engine: "livemaker",
    sourceDigest: parameters.contentDigest,
    extractedAt: "2026-12-25T00:00:00Z",
    speakers: {主人公: "主角"},
    files: [{path: "00000001.lsb", entries: [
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
  const a1 = await mountLivenyan({...parameters, translation}, document.body, window, null, c1.content, f1.reportExit);
  try {
    const hook = f1.create.mock.calls[0]?.[0]?.textHook as Uint8Array;
    expect(hook).toBeInstanceOf(Uint8Array);
    expect(decodeRetromTextHookBinary(hook)).toMatchObject({
      fontPriority: true,
      speakers: {主人公: "主角"},
      byText: {おはよう: "【Retrom实测】鲷鱼烧·邋遢·骤"},
    });
  } finally {await a1.exit();}

  const f2 = fixture();
  const c2 = makeContent();
  const a2 = await mountLivenyan({...parameters, overlayRoot: ".retrom/patches/syyh_CHS", translation}, document.body, window, null, c2.content, f2.reportExit);
  try {
    expect(f2.create.mock.calls[0]?.[0]?.textHook).toBeUndefined();
    expect(c2.open).not.toHaveBeenCalled();
  } finally {await a2.exit();}
});

it("declares shared soundfont.sf2 in assetPaths without eager boot fetch, lazily loads on demand, retries on error, and aborts on exit", async () => {
  expect(livenyanBrowserAssets).not.toContain("soundfont.sf2");
  expect(livemakerTarget.assetPaths).toContain("assets/xsystem35/soundfont.sf2");
  expect(livemakerTarget.coreAssetPaths).not.toContain("assets/xsystem35/soundfont.sf2");

  const f = fixture();
  f.content.runtimeBaseURL = "http://localhost/provider/";
  const adapter = await f.mount();
  const loadSoundfont = f.create.mock.calls[0]?.[0]?.loadSoundfont as () => Promise<Uint8Array>;
  expect(typeof loadSoundfont).toBe("function");
  expect(loadCoreAsset).not.toHaveBeenCalled();

  vi.mocked(loadCoreAsset).mockRejectedValueOnce(new Error("CONTENT_IO_NETWORK_FAILED"));
  await expect(loadSoundfont()).rejects.toThrow("CONTENT_IO_NETWORK_FAILED");
  expect(loadCoreAsset).toHaveBeenCalledTimes(1);
  expect(vi.mocked(loadCoreAsset).mock.calls[0]?.slice(0, 4)).toEqual([
    f.content,
    "http://localhost/provider/assets/xsystem35/soundfont.sf2",
    "assets/xsystem35/soundfont.sf2",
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

it("resolves lazy soundfont URL relative to runtimeBaseURL when content.runtimeBaseURL is omitted", async () => {
  const f = fixture();
  const adapter = await f.mount(null, {runtimeBaseURL: "http://localhost/provider/assets/livenyan/"});
  try {
    const loadSoundfont = f.create.mock.calls[0]?.[0]?.loadSoundfont as () => Promise<Uint8Array>;
    const sf2 = Uint8Array.of(0x52, 0x49, 0x46, 0x46);
    vi.mocked(loadCoreAsset).mockResolvedValueOnce(sf2);
    const bytes = await loadSoundfont();
    expect(Array.from(bytes)).toEqual(Array.from(sf2));
    expect(vi.mocked(loadCoreAsset).mock.calls[0]?.slice(0, 4)).toEqual([
      f.content,
      "http://localhost/provider/assets/xsystem35/soundfont.sf2",
      "assets/xsystem35/soundfont.sf2",
      32 * 1024 * 1024,
    ]);
  } finally {await adapter.exit();}
});
