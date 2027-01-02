import {afterEach, expect, it, vi} from "vitest";
import {mountMajiro, majiroBrowserAssets, majiroDerivedMediaDir, majiroDerivedMediaManifestPath} from "./adapter.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {loadCoreModule} from "../provider/core-module.js";
import {rangePolicy} from "../provider/content-policies.js";
import {majiroTarget} from "../providers/retrom-runtime/majiro-declaration.js";
import {createVnTranslationDocument, shortOriginalHash} from "../translation/schema.js";
import {decodeRetromTextHookBinary} from "../translation/text-hook.js";
import {encodeMajiroSave, majiroSaveFormat, type MajiroSaveSnapshot} from "./checkpoint.js";
import type {AdapterContentOptions, AdapterContentSession} from "../provider/content-inputs.js";

vi.mock("../provider/core-module.js", () => ({loadCoreModule: vi.fn()}));
vi.mock("../provider/indexed-project-content.js", () => ({IndexedProjectContent: vi.fn()}));
afterEach(() => {vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren();});

const parameters: {
  contentDigest: string;
  projectIndexURL: string;
  textEncoding: "auto" | "cp932" | "gbk" | "utf-8";
  runtimeBaseURL: string;
} = {
  contentDigest: "a".repeat(64),
  projectIndexURL: "http://localhost/index.json",
  textEncoding: "auto",
  runtimeBaseURL: "http://localhost/core/",
};

const toBase64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

const snapshot = (scope = parameters.contentDigest): MajiroSaveSnapshot => ({
  format: "majiro-save-files",
  version: 1,
  scope,
  files: [
    {path: "majiro_0001.sav", data: toBase64("MajiroSavV1.103\0".padEnd(64, "A"))},
    {path: "majiro_system.mss", data: toBase64("MajiroSysV1.000\0system")},
  ],
});

const png = () => new Blob([Uint8Array.of(137, 80, 78, 71)], {type: "image/png"});

function fixture(exportExtra?: {screenshot?: Blob | "UNCHANGED"; screenshotUnchanged?: boolean}, syncWorker = false) {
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
  const openSyncGroup = vi.fn();
  const syncClient = vi.fn(async () => "blob:verified-sync-client");
  vi.mocked(IndexedProjectContent).mockImplementation(function () {
    return {
      project: vi.fn(async () => []),
      read: vi.fn(),
      close: closeContent,
      openSyncGroup,
      syncClient,
    } as unknown as IndexedProjectContent;
  });
  vi.mocked(loadCoreModule).mockResolvedValue({
    module: {abi: "majiro-host-v1", create},
    assets: {
      "majiro_bg.wasm": "blob:verified-majiro-wasm",
      "majiro-worker.mjs": "blob:verified-majiro-worker",
      "font.ttf": "blob:verified-majiro-font",
    },
    close: closeModule,
  });
  vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  const contentSession = syncWorker
    ? {inputPolicy: () => majiroTarget.contentIO.game}
    : {};
  const content = {
    assetIndex: {},
    contentSession,
    onFailure: vi.fn(),
    signal: new AbortController().signal,
  } as unknown as AdapterContentOptions;
  const mount = (
    restore: Uint8Array | null = null,
    extra?: Partial<typeof parameters & {
      overlayRoot?: string | null;
      overlayFontPath?: string | null;
    }>,
  ) => mountMajiro({...parameters, ...extra}, document.body, window, restore, content, reportExit);
  return {
    game, create, closeContent, closeModule, openSyncGroup, syncClient, content, mount, reportExit,
    triggerExit: () => triggerExit?.(),
    setRevision: (value: string) => {revision = value;},
    noSave: () => {progress = false;},
  };
}

it("restores Majiro progress before boot, loads from assets/majiro/, and wires SYNC_WORKER", async () => {
  expect(majiroBrowserAssets).toEqual([
    "majiro.mjs",
    "majiro-worker.mjs",
    "majiro_bg.wasm",
    "font.ttf",
  ]);
  const f = fixture(undefined, true);
  const adapter = await f.mount(encodeMajiroSave(snapshot(), parameters.contentDigest), {textEncoding: "gbk"});
  try {
    expect(vi.mocked(loadCoreModule)).toHaveBeenCalledWith(expect.objectContaining({
      assetDirectory: "assets/majiro/",
      entry: "majiro.mjs",
      registration: "retromMajiro",
      files: [...majiroBrowserAssets],
    }));
    expect(f.create.mock.calls[0]?.[0]).toMatchObject({
      restore: snapshot(),
      wasmURL: "blob:verified-majiro-wasm",
      workerURL: "blob:verified-majiro-worker",
      fontURL: "blob:verified-majiro-font",
      textEncoding: "gbk",
      derivedMediaManifestPath: majiroDerivedMediaManifestPath,
      openSyncGroup: f.openSyncGroup,
      syncClientURL: "blob:verified-sync-client",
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

it("preserves screenshotUnchanged semantics on checkpoint and graceful exit", async () => {
  const f = fixture({screenshotUnchanged: true});
  const adapter = await f.mount();
  try {
    const captured = await adapter.checkpoint();
    expect(captured.format).toBe(majiroSaveFormat);
    expect(captured.screenshot).toBe("UNCHANGED");

    f.triggerExit();
    await vi.waitFor(() => expect(f.reportExit).toHaveBeenCalledOnce());
    expect(f.game.screenshot).not.toHaveBeenCalled();
    expect(f.reportExit).toHaveBeenCalledWith({
      checkpoint: expect.objectContaining({format: majiroSaveFormat, screenshot: "UNCHANGED"}),
      screenshot: null,
    });
  } finally {await adapter.exit();}

  const shot = png();
  const f2 = fixture({screenshot: shot});
  const adapter2 = await f2.mount();
  try {
    const captured = await adapter2.checkpoint();
    expect(captured.screenshot).toBe(shot);
    f2.setRevision("2");
    await adapter2.acknowledgeCheckpoint?.({...captured, bytes: captured.bytes.slice()});
    expect(f2.game.acknowledge).toHaveBeenLastCalledWith("1");
    expect(adapter2.getCheckpointAvailability()).toMatchObject({available: true, revision: "2"});
    const latest = await adapter2.checkpoint();
    await adapter2.acknowledgeCheckpoint?.({...latest, bytes: latest.bytes.slice()});
    expect(adapter2.getCheckpointAvailability()).toMatchObject({available: false, blocker: "UNCHANGED"});
  } finally {await adapter2.exit();}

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

it("scopes patched overlay saves independently from original saves", async () => {
  const overlayRoot = ".retrom/patches/chs_v1";
  const overlayFontPath = `${overlayRoot}/font.ttf`;
  const patchedScope = `${parameters.contentDigest}:${overlayRoot}`;
  const originalSave = encodeMajiroSave(snapshot(parameters.contentDigest), parameters.contentDigest);
  const patchedSave = encodeMajiroSave(snapshot(patchedScope), patchedScope);

  const f1 = fixture();
  await expect(f1.mount(originalSave, {overlayRoot, overlayFontPath}))
    .rejects.toThrow("MAJIRO_CHECKPOINT_INVALID");

  const f2 = fixture();
  const patchedAdapter = await f2.mount(patchedSave, {overlayRoot, overlayFontPath});
  try {
    expect(vi.mocked(IndexedProjectContent)).toHaveBeenLastCalledWith(
      expect.anything(),
      "MAJIRO_PROJECT_INDEX_INVALID",
      {overlayRoots: [overlayRoot], allowedMetadataPrefixes: [majiroDerivedMediaDir]},
    );
    expect(f2.create.mock.calls[0]?.[0]).toMatchObject({
      identity: patchedScope,
      overlayRoots: [overlayRoot],
      overlayFontPath,
      derivedMediaManifestPath: majiroDerivedMediaManifestPath,
    });
  } finally {await patchedAdapter.exit();}

  const f3 = fixture();
  await expect(f3.mount(patchedSave)).rejects.toThrow("MAJIRO_CHECKPOINT_INVALID");

  const f4 = fixture();
  const originalAdapter = await f4.mount(originalSave);
  try {
    expect(vi.mocked(IndexedProjectContent)).toHaveBeenLastCalledWith(
      expect.anything(),
      "MAJIRO_PROJECT_INDEX_INVALID",
      {overlayRoots: [], allowedMetadataPrefixes: [majiroDerivedMediaDir]},
    );
    expect(f4.create.mock.calls[0]?.[0]).toMatchObject({
      identity: parameters.contentDigest,
      overlayRoots: [],
      overlayFontPath: null,
      derivedMediaManifestPath: majiroDerivedMediaManifestPath,
    });
  } finally {await originalAdapter.exit();}
});

it("compiles optional translation blob to RTXTTHK1 textHook and yields when overlayRoot is active", async () => {
  const bytes = new TextEncoder().encode(JSON.stringify(createVnTranslationDocument({
    engine: "majiro",
    sourceDigest: parameters.contentDigest,
    extractedAt: "2027-01-01T00:00:00Z",
    speakers: {朝霧海斗: "朝雾海斗"},
    files: [{path: "start.mjo", entries: [
      {id: "1", kind: "dialogue", original: "おはよう", translation: "早上好", origHash: shortOriginalHash("おはよう")},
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
  const a1 = await mountMajiro({...parameters, translation}, document.body, window, null, c1.content, f1.reportExit);
  try {
    const hook = f1.create.mock.calls[0]?.[0]?.textHook as Uint8Array;
    expect(hook).toBeInstanceOf(Uint8Array);
    expect(decodeRetromTextHookBinary(hook)).toMatchObject({
      fontPriority: true,
      speakers: {朝霧海斗: "朝雾海斗"},
      byText: {おはよう: "早上好"},
    });
  } finally {await a1.exit();}

  const f2 = fixture();
  const c2 = makeContent();
  const a2 = await mountMajiro({...parameters, overlayRoot: ".retrom/patches/chs_v1", translation}, document.body, window, null, c2.content, f2.reportExit);
  try {
    expect(f2.create.mock.calls[0]?.[0]?.textHook).toBeUndefined();
    expect(c2.open).not.toHaveBeenCalled();
  } finally {await a2.exit();}
});
