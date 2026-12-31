import {afterEach, expect, it, vi} from "vitest";
import {mountQlie, parseQlieCompatOptions, qlieBrowserAssets} from "./adapter.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {loadCoreModule} from "../provider/core-module.js";
import {rangePolicy} from "../provider/content-policies.js";
import {qlieTarget} from "../providers/retrom-runtime/qlie-declaration.js";
import {createVnTranslationDocument, shortOriginalHash} from "../translation/schema.js";
import {decodeRetromTextHookBinary} from "../translation/text-hook.js";
import {encodeQlieSave, qlieSaveFormat, type QlieSaveSnapshot} from "./checkpoint.js";
import type {AdapterContentOptions, AdapterContentSession} from "../provider/content-inputs.js";

vi.mock("../provider/core-module.js", () => ({loadCoreModule: vi.fn()}));
vi.mock("../provider/indexed-project-content.js", () => ({IndexedProjectContent: vi.fn()}));
afterEach(() => {vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren();});

const parameters: {
  contentDigest: string;
  projectIndexURL: string;
  textEncoding: "auto" | "sjis" | "gbk" | "utf8";
  runtimeBaseURL: string;
} = {
  contentDigest: "a".repeat(64),
  projectIndexURL: "http://localhost/index.json",
  textEncoding: "auto",
  runtimeBaseURL: "http://localhost/core/",
};

function makeImosaveBase64(tag = "slot1"): string {
  const bytes = new Uint8Array(64);
  bytes.set([0x4e, 0x4d, 0x32, 0xfd], 0);
  const sig = "IMOSAVE110";
  for (let i = 0; i < sig.length; i++) {bytes[12 + i] = sig.charCodeAt(i);}
  for (let i = 0; i < tag.length; i++) {bytes[32 + i] = tag.charCodeAt(i);}
  return btoa(String.fromCharCode(...bytes));
}

const snapshot = (scope = parameters.contentDigest): QlieSaveSnapshot => ({
  format: "qlie-save-files",
  version: 1,
  scope,
  files: [
    {path: "gamedata/system/config.txt", data: btoa("FullScreen=0\n")},
    {path: "savedata/save001.dat", data: makeImosaveBase64("slot1")},
    {path: "systemdata.dat", data: btoa("CrySirrorQLIEsd\0payload")},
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
    module: {abi: "qlie-host-v1", create},
    assets: {
      "qlie_bg.wasm": "blob:verified-qlie-wasm",
      "qlie-worker.mjs": "blob:verified-qlie-worker",
      "audio-worklet.mjs": "blob:verified-qlie-audio",
      "font.ttf": "blob:verified-qlie-font",
    },
    close: closeModule,
  });
  vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  const contentSession = syncWorker
    ? {inputPolicy: () => qlieTarget.contentIO.game}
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
      gbkWrappers?: boolean;
      relaxedRuby?: boolean;
    }>,
  ) => mountQlie({...parameters, ...extra}, document.body, window, restore, content, reportExit);
  return {
    game, create, closeContent, closeModule, openSyncGroup, syncClient, content, mount, reportExit,
    triggerExit: () => triggerExit?.(),
    setRevision: (value: string) => {revision = value;},
    noSave: () => {progress = false;},
  };
}

it("restores QLIE progress before boot, wires SYNC_WORKER, and forwards compat options", async () => {
  expect(qlieBrowserAssets).toEqual(["qlie.mjs", "qlie-worker.mjs", "qlie_bg.wasm", "audio-worklet.mjs", "font.ttf"]);
  const f = fixture(undefined, true);
  const adapter = await f.mount(encodeQlieSave(snapshot(), parameters.contentDigest), {
    textEncoding: "gbk",
    gbkWrappers: true,
    relaxedRuby: true,
  });
  try {
    expect(f.create.mock.calls[0]?.[0]).toMatchObject({
      restore: snapshot(),
      wasmURL: "blob:verified-qlie-wasm",
      workerURL: "blob:verified-qlie-worker",
      audioWorkletURL: "blob:verified-qlie-audio",
      fontURL: "blob:verified-qlie-font",
      textEncoding: "gbk",
      gbkWrappers: true,
      relaxedRuby: true,
      openSyncGroup: f.openSyncGroup,
      syncClientURL: "blob:verified-sync-client",
    });
    expect(adapter.getCheckpointAvailability()).toMatchObject({
      available: true,
      save: {capture: "IN_GAME", restore: "IN_GAME", dataKind: "PROGRESS"},
    });
    expect(adapter.getFrameCount()).toBe(60);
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
  expect(document.querySelector("[data-gamepad-cursor]")).toBeNull();
});

it("preserves screenshotUnchanged semantics on checkpoint and graceful exit", async () => {
  const f = fixture({screenshotUnchanged: true});
  const adapter = await f.mount();
  try {
    const captured = await adapter.checkpoint();
    expect(captured.format).toBe(qlieSaveFormat);
    expect(captured.screenshot).toBe("UNCHANGED");

    f.triggerExit();
    await vi.waitFor(() => expect(f.reportExit).toHaveBeenCalledOnce());
    expect(f.game.screenshot).not.toHaveBeenCalled();
    expect(f.reportExit).toHaveBeenCalledWith({
      checkpoint: expect.objectContaining({format: qlieSaveFormat, screenshot: "UNCHANGED"}),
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
  const originalSave = encodeQlieSave(snapshot(parameters.contentDigest), parameters.contentDigest);
  const patchedSave = encodeQlieSave(snapshot(patchedScope), patchedScope);

  const f1 = fixture();
  await expect(f1.mount(originalSave, {overlayRoot, overlayFontPath}))
    .rejects.toThrow("QLIE_CHECKPOINT_INVALID");

  const f2 = fixture();
  const patchedAdapter = await f2.mount(patchedSave, {overlayRoot, overlayFontPath});
  try {
    expect(vi.mocked(IndexedProjectContent)).toHaveBeenLastCalledWith(
      expect.anything(),
      "QLIE_PROJECT_INDEX_INVALID",
      {overlayRoots: [overlayRoot]},
    );
    expect(f2.create.mock.calls[0]?.[0]).toMatchObject({
      identity: patchedScope,
      overlayRoots: [overlayRoot],
      overlayFontPath,
    });
  } finally {await patchedAdapter.exit();}

  const f3 = fixture();
  await expect(f3.mount(patchedSave)).rejects.toThrow("QLIE_CHECKPOINT_INVALID");

  const f4 = fixture();
  const originalAdapter = await f4.mount(originalSave);
  try {
    expect(vi.mocked(IndexedProjectContent)).toHaveBeenLastCalledWith(
      expect.anything(),
      "QLIE_PROJECT_INDEX_INVALID",
      {overlayRoots: []},
    );
    expect(f4.create.mock.calls[0]?.[0]).toMatchObject({
      identity: parameters.contentDigest,
      overlayRoots: [],
      overlayFontPath: null,
    });
  } finally {await originalAdapter.exit();}
});

it("compiles optional translation blob to RTXTTHK1 textHook and yields when overlayRoot is active", async () => {
  const bytes = new TextEncoder().encode(JSON.stringify(createVnTranslationDocument({
    engine: "qlie",
    sourceDigest: parameters.contentDigest,
    extractedAt: "2026-12-30T00:00:00Z",
    speakers: {蓮: "莲"},
    files: [{path: "scenario/01.s", entries: [
      {id: "1", kind: "dialogue", original: "こんにちは", translation: "你好", origHash: shortOriginalHash("こんにちは")},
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
  const a1 = await mountQlie({...parameters, translation}, document.body, window, null, c1.content, f1.reportExit);
  try {
    const hook = f1.create.mock.calls[0]?.[0]?.textHook as Uint8Array;
    expect(hook).toBeInstanceOf(Uint8Array);
    expect(decodeRetromTextHookBinary(hook)).toMatchObject({
      fontPriority: true,
      speakers: {蓮: "莲"},
      byText: {こんにちは: "你好"},
    });
  } finally {await a1.exit();}

  const f2 = fixture();
  const c2 = makeContent();
  const a2 = await mountQlie({...parameters, overlayRoot: ".retrom/patches/chs_v1", translation}, document.body, window, null, c2.content, f2.reportExit);
  try {
    expect(f2.create.mock.calls[0]?.[0]?.textHook).toBeUndefined();
    expect(c2.open).not.toHaveBeenCalled();
  } finally {await a2.exit();}
});

it("validates boolean compat options strictly", () => {
  expect(parseQlieCompatOptions({})).toEqual({});
  expect(parseQlieCompatOptions({gbkWrappers: true, relaxedRuby: false})).toEqual({gbkWrappers: true, relaxedRuby: false});
  expect(() => parseQlieCompatOptions({gbkWrappers: "yes"})).toThrow("PROVIDER_LAUNCH_REQUEST_INVALID");
  expect(() => parseQlieCompatOptions({relaxedRuby: 1})).toThrow("PROVIDER_LAUNCH_REQUEST_INVALID");
});
