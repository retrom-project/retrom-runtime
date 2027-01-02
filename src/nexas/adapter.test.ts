import {afterEach, expect, it, vi} from "vitest";
import {mountOpenNexas} from "./adapter.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {loadCoreModule} from "../provider/core-module.js";
import {rangePolicy} from "../provider/content-policies.js";
import {sharedVnCjkFontAsset} from "../provider/lazy-core-asset.js";
import {createVnTranslationDocument, shortOriginalHash} from "../translation/schema.js";
import {decodeRetromTextHookBinary} from "../translation/text-hook.js";
import {encodeNexasSave, nexasSaveFormat, type NexasSaveSnapshot} from "./checkpoint.js";
import type {AdapterContentOptions, AdapterContentSession} from "../provider/content-inputs.js";

vi.mock("../provider/core-module.js", () => ({loadCoreModule: vi.fn()}));
vi.mock("../provider/indexed-project-content.js", () => ({IndexedProjectContent: vi.fn()}));
afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren();});

const baseParams = {
  contentDigest: "c".repeat(64),
  projectIndexURL: "http://localhost/nexas/index.json",
  textEncoding: "auto" as const,
  runtimeBaseURL: "http://localhost/providers/retrom-runtime/assets/opennexas/",
};

const sampleSave = (scope = baseParams.contentDigest): NexasSaveSnapshot => ({
  format: "nexas-save-files",
  version: 1,
  scope,
  files: [
    {path: "global/global.json", data: btoa("{\"read\":12}")},
    {path: "slots/save01.json", data: btoa("{\"script\":\"001.bin\",\"pc\":9}")},
  ],
});

const samplePng = () => new Blob([Uint8Array.of(0x89, 0x50, 0x4e, 0x47)], {type: "image/png"});

function harness(extra?: {screenshot?: Blob | "UNCHANGED"; screenshotUnchanged?: boolean}) {
  let rev = "1", acked = "0", hasProgress = true;
  const onExit = vi.fn();
  const instance = {
    frames: () => 120,
    status: () => ({progress: hasProgress, revision: rev, changed: rev !== acked}),
    acknowledge: vi.fn((captured: string) => {if (rev === captured) {acked = captured;}}),
    export: vi.fn(async () => ({snapshot: sampleSave(), revision: rev, ...extra})),
    screenshot: vi.fn(async () => samplePng()),
    pause: vi.fn(async () => {}),
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    volume: vi.fn(),
  };
  let fireExit: (() => void) | undefined;
  const create = vi.fn(async (opts: Record<string, unknown>) => {
    fireExit = opts.onExit as (() => void) | undefined;
    return instance;
  });
  const closeMod = vi.fn();
  const closeStore = vi.fn(async () => {});
  vi.mocked(IndexedProjectContent).mockImplementation(function () {
    return {project: vi.fn(async () => []), read: vi.fn(), close: closeStore} as unknown as IndexedProjectContent;
  });
  vi.mocked(loadCoreModule).mockResolvedValue({
    module: {abi: "nexas-host-v1", create},
    assets: {
      "opennexas.wasm": "blob:opennexas-wasm",
      "opennexas-worker.mjs": "blob:opennexas-worker",
      "audio-worklet.mjs": "blob:opennexas-audio",
      "font.ttf": "blob:opennexas-font",
    },
    close: closeMod,
  });
  vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  const content = {
    assetIndex: {},
    contentSession: {},
    onFailure: vi.fn(),
    signal: new AbortController().signal,
  } as unknown as AdapterContentOptions;
  return {
    instance, create, closeMod, closeStore, content, onExit,
    mount: (restore: Uint8Array | null = null, overrides: Partial<typeof baseParams> = {}) =>
      mountOpenNexas({...baseParams, ...overrides}, document.body, window, restore, content, onExit),
    triggerExit: () => fireExit?.(),
    setRev: (v: string) => {rev = v;},
    setAcked: (v: string) => {acked = v;},
    clearProgress: () => {hasProgress = false;},
  };
}

it("loads assets/opennexas with sharedVnCjkFontAsset, restores before boot, and tears down cleanly", async () => {
  const h = harness();
  const adapter = await h.mount(encodeNexasSave(sampleSave(), baseParams.contentDigest));
  try {
    expect(vi.mocked(loadCoreModule).mock.calls[0]?.[0]).toMatchObject({
      assetDirectory: "assets/opennexas/",
      entry: "opennexas.mjs",
      registration: "retromOpenNexas",
      sharedAssets: sharedVnCjkFontAsset,
    });
    expect(h.create.mock.calls[0]?.[0]).toMatchObject({
      restore: sampleSave(),
      wasmURL: "blob:opennexas-wasm",
      workerURL: "blob:opennexas-worker",
      audioWorkletURL: "blob:opennexas-audio",
      fontURL: "blob:opennexas-font",
      textEncoding: "auto",
      identity: baseParams.contentDigest,
      overlayRoots: [],
      overlayFontPath: null,
    });
    expect(adapter.getCheckpointAvailability()).toMatchObject({
      available: true,
      save: {capture: "IN_GAME", restore: "IN_GAME", dataKind: "PROGRESS"},
    });
    expect(adapter.getFrameCount()).toBe(120);
    adapter.setVolume?.(0.75);
    expect(h.instance.volume).toHaveBeenCalledWith(0.75);
    await adapter.pause();
    await adapter.resume();
    expect(h.instance.pause).toHaveBeenCalledOnce();
    expect(h.instance.resume).toHaveBeenCalledOnce();
  } finally {await adapter.exit();}
  expect(h.instance.close).toHaveBeenCalledOnce();
  expect(h.closeMod).toHaveBeenCalledOnce();
  expect(h.closeStore).toHaveBeenCalledOnce();
  expect(document.querySelector("[data-gamepad-cursor]")).toBeNull();
});

it("tracks save revisions, handles NO_SAVE and exit screenshot preservation, and cleans up on create error", async () => {
  const shot = samplePng();
  const h = harness({screenshot: shot});
  const adapter = await h.mount();
  try {
    const saved = await adapter.checkpoint();
    expect(saved.format).toBe(nexasSaveFormat);
    expect(saved.screenshot).toBe(shot);
    h.setRev("2");
    await adapter.acknowledgeCheckpoint?.({...saved, bytes: saved.bytes.slice()});
    expect(h.instance.acknowledge).toHaveBeenLastCalledWith("1");
    expect(adapter.getCheckpointAvailability()).toMatchObject({available: true, revision: "2"});
    const second = await adapter.checkpoint();
    await adapter.acknowledgeCheckpoint?.({...second, bytes: second.bytes.slice()});
    expect(adapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "UNCHANGED"});
  } finally {await adapter.exit();}

  const unchanged = harness({screenshot: "UNCHANGED"});
  const unchangedAdapter = await unchanged.mount();
  try {
    unchanged.triggerExit();
    await vi.waitFor(() => expect(unchanged.onExit).toHaveBeenCalledOnce());
    expect(unchanged.onExit.mock.calls[0]?.[0]).toMatchObject({
      checkpoint: {format: nexasSaveFormat, screenshot: "UNCHANGED"},
      screenshot: null,
    });
    expect(unchanged.instance.screenshot).not.toHaveBeenCalled();
  } finally {await unchangedAdapter.exit();}

  const noSave = harness();
  noSave.clearProgress();
  noSave.setAcked("1");
  const noSaveAdapter = await noSave.mount();
  try {
    expect(noSaveAdapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "NO_SAVE"});
    noSave.triggerExit();
    await vi.waitFor(() => expect(noSave.onExit).toHaveBeenCalledWith(undefined));
    expect(noSave.instance.export).not.toHaveBeenCalled();
  } finally {await noSaveAdapter.exit();}

  noSave.create.mockRejectedValueOnce(new Error("opennexas boot failed"));
  await expect(noSave.mount()).rejects.toThrow("opennexas boot failed");
  expect(document.querySelector("canvas")).toBeNull();
});

it("isolates patched save scopes with contentDigest:overlayRoot and forwards overlay options", async () => {
  const overlayRoot = ".retrom/patches/zh";
  const overlayFontPath = ".retrom/patches/zh/font.otf";
  const patchedScope = `${baseParams.contentDigest}:${overlayRoot}`;
  const foreignScope = `${baseParams.contentDigest}:.retrom/patches/other`;
  const patchedSave = sampleSave(patchedScope);
  const h = harness();
  h.instance.export.mockResolvedValue({snapshot: patchedSave, revision: "1"});

  // Reject unpatched save in patched launch, patched save in unpatched launch, and foreign patch saves.
  await expect(mountOpenNexas(
    {...baseParams, textEncoding: "gbk", overlayRoot, overlayFontPath},
    document.body, window, encodeNexasSave(sampleSave(), baseParams.contentDigest), h.content, vi.fn(),
  )).rejects.toThrow("NEXAS_CHECKPOINT_INVALID");
  await expect(mountOpenNexas(
    baseParams, document.body, window, encodeNexasSave(patchedSave, patchedScope), h.content, vi.fn(),
  )).rejects.toThrow("NEXAS_CHECKPOINT_INVALID");
  await expect(mountOpenNexas(
    {...baseParams, textEncoding: "gbk", overlayRoot, overlayFontPath},
    document.body, window, encodeNexasSave(sampleSave(foreignScope), foreignScope), h.content, vi.fn(),
  )).rejects.toThrow("NEXAS_CHECKPOINT_INVALID");

  const adapter = await mountOpenNexas(
    {...baseParams, textEncoding: "gbk", overlayRoot, overlayFontPath},
    document.body, window, encodeNexasSave(patchedSave, patchedScope), h.content, vi.fn(),
  );
  try {
    expect(vi.mocked(IndexedProjectContent).mock.calls.at(-1)).toEqual([
      h.content,
      "NEXAS_PROJECT_INDEX_INVALID",
      {overlayRoots: [overlayRoot]},
    ]);
    expect(h.create.mock.calls.at(-1)?.[0]).toMatchObject({
      textEncoding: "gbk",
      overlayRoots: [overlayRoot],
      overlayFontPath,
      identity: patchedScope,
      restore: patchedSave,
    });
  } finally {await adapter.exit();}
});

it("compiles optional translation document into RTXTTHK1 textHook and yields when overlayRoot is active", async () => {
  const docBytes = new TextEncoder().encode(JSON.stringify(createVnTranslationDocument({
    engine: "nexas",
    sourceDigest: baseParams.contentDigest,
    extractedAt: "2027-01-02T00:00:00Z",
    speakers: {歩: "步"},
    files: [
      {path: "001.bin", entries: [
        {id: "c12", kind: "dialogue", original: "おはよう@n世界", translation: "早上好@n世界", origHash: shortOriginalHash("おはよう@n世界")},
      ]},
      {path: "002.bin", entries: [
        {id: "c4", kind: "dialogue", original: "また明日", translation: "明天见", origHash: shortOriginalHash("また明日")},
      ]},
    ],
  })));
  const translation = {url: "/tr/nexas-zh.json", sha256: "f".repeat(64), sizeBytes: docBytes.byteLength};
  const makeSession = () => {
    const open = vi.fn(async () => ({id: "tr-nexas", close: vi.fn(async () => {})}));
    const session = {
      inputPolicy: () => rangePolicy("ASYNC", 256),
      open,
      materialize: vi.fn(async () => ({kind: "BYTES" as const, bytes: docBytes})),
      closeFile: vi.fn(async () => {}),
    };
    return {
      open,
      content: {assetIndex: {}, contentSession: session as unknown as AdapterContentSession, onFailure: vi.fn(), signal: new AbortController().signal} as unknown as AdapterContentOptions,
    };
  };

  const h1 = harness();
  const s1 = makeSession();
  const a1 = await mountOpenNexas({...baseParams, translation}, document.body, window, null, s1.content, h1.onExit);
  try {
    const hook = h1.create.mock.calls[0]?.[0]?.textHook as Uint8Array;
    expect(hook).toBeInstanceOf(Uint8Array);
    expect(decodeRetromTextHookBinary(hook)).toMatchObject({
      fontPriority: true,
      speakers: {歩: "步"},
      byId: {"001.bin\0c12": "早上好@n世界", "002.bin\0c4": "明天见"},
      byText: {"おはよう@n世界": "早上好@n世界", "また明日": "明天见"},
    });
  } finally {await a1.exit();}

  const h2 = harness();
  const s2 = makeSession();
  const a2 = await mountOpenNexas({...baseParams, overlayRoot: ".retrom/patches/zh", translation}, document.body, window, null, s2.content, h2.onExit);
  try {
    expect(h2.create.mock.calls[0]?.[0]?.textHook).toBeUndefined();
    expect(s2.open).not.toHaveBeenCalled();
  } finally {await a2.exit();}
});

it("wires onTextSample into TextDiagnosticsCollector, exposes frame accessor, and cleans up on exit", async () => {
  const h = harness();
  const adapter = await h.mount();
  const win = window as Window & {__retromTextDiagnostics?: () => Record<string, unknown>};
  try {
    expect(adapter.getTextDiagnosticsSnapshot?.()).toMatchObject({observable: true, sampleCount: 0});
    expect(typeof win.__retromTextDiagnostics).toBe("function");
    const onTextSample = h.create.mock.calls[0]?.[0]?.onTextSample as (sample: Record<string, unknown>) => void;
    expect(typeof onTextSample).toBe("function");
    onTextSample({
      surface: "bitmap_font",
      text: "目覚めると、俺は白い海に漂っていた",
      font: "System24.fnt",
      fontGeometry: "127x191",
      bitmapGlyphs: 17,
      missingGlyphs: 0,
    });
    onTextSample({surface: "bitmap_font", text: "枰齋偪傲偐墹偵懶偠夗循旖傑偁偠倍", font: "System24.fnt", bitmapGlyphs: 16, missingGlyphs: 1});
    const snap = adapter.getTextDiagnosticsSnapshot?.();
    expect(snap).toMatchObject({
      observable: true,
      sampleCount: 2,
      surfaces: {bitmap_font: 2},
      missingGlyphCount: 1,
      mojibakeAnomalyCount: 1,
    });
    expect(win.__retromTextDiagnostics?.()).toEqual(snap);
  } finally {await adapter.exit();}
  expect(win.__retromTextDiagnostics).toBeUndefined();
  expect(adapter.getTextDiagnosticsSnapshot?.()).toBeNull();
});
