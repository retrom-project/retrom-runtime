import {afterEach, expect, it, vi} from "vitest";
import {mountAi5} from "./adapter.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {loadCoreModule} from "../provider/core-module.js";
import {rangePolicy} from "../provider/content-policies.js";
import {createVnTranslationDocument, shortOriginalHash} from "../translation/schema.js";
import {decodeRetromTextHookBinary} from "../translation/text-hook.js";
import {ai5SaveFormat, encodeAi5Save, type Ai5Snapshot} from "./checkpoint.js";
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

const snapshot = (): Ai5Snapshot => ({
  format: "ai5-save-files",
  version: 1,
  scope: parameters.contentDigest,
  files: [{path: "flag01", data: btoa("p".repeat(128))}],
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
    module: {abi: "ai5-host-v1", create},
    assets: {
      "ai5.js": "blob:verified-js",
      "ai5.wasm": "blob:verified-wasm",
      "font.ttf": "blob:verified-font",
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
  const reportExit = vi.fn();
  const mount = (restore: Uint8Array | null = null) =>
    mountAi5(parameters, document.body, window, restore, content, reportExit);
  return {
    game, create, closeContent, closeModule, reportExit, mount,
    setRevision: (value: string) => {revision = value;},
    noSave: () => {progress = false;},
  };
}

it("imports authorized native progress before initialization and exposes explicit in-game capture/load semantics", async () => {
  const f = fixture(), adapter = await f.mount(encodeAi5Save(snapshot(), snapshot().scope));
  try {
    expect(f.create.mock.calls[0]?.[0]).toMatchObject({
      restore: snapshot(),
      emscriptenJsURL: "blob:verified-js",
      wasmURL: "blob:verified-wasm",
      fontURL: "blob:verified-font",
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

it("acknowledges only persisted matching bytes after public gzip makes a copy, preserving subsequent changes", async () => {
  const f = fixture(), adapter = await f.mount();
  try {
    const checkpoint = await adapter.checkpoint();
    expect(checkpoint.format).toBe(ai5SaveFormat);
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

it("reports EXIT_REQUESTED once with final native snapshot and cleans up on initialization failure", async () => {
  const f = fixture();
  f.noSave();
  const adapter = await f.mount();
  expect(adapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "NO_SAVE"});
  const createOpts = f.create.mock.calls[0]?.[0] as {onExit: () => void};
  createOpts.onExit();
  createOpts.onExit();
  await vi.waitFor(() => expect(f.reportExit).toHaveBeenCalledOnce());
  await adapter.exit();
  await adapter.exit();
  expect(f.closeContent).toHaveBeenCalledOnce();
  f.create.mockRejectedValueOnce(new Error("AI5_INI_MISSING"));
  await expect(f.mount()).rejects.toThrow("AI5_INI_MISSING");
  expect(f.closeModule).toHaveBeenCalledTimes(2);
  expect(document.querySelector("canvas")).toBeNull();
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
  expect(f.game.close).toHaveBeenCalledOnce();
  expect(f.closeModule).toHaveBeenCalledOnce();
});

it("passes overlayRoots, overlayFontPath, textCodepagePath and scopes save identity when overlayRoot is set", async () => {
  const f = fixture();
  const overlayRoot = ".retrom/patches/uif-char-sub";
  const overlayFontPath = `${overlayRoot}/custom.ttf`;
  const textCodepagePath = `${overlayRoot}/metadata/text-codepage.bin`;
  const scopedScope = `${parameters.contentDigest}:${overlayRoot}`;
  const scopedSnap: Ai5Snapshot = {...snapshot(), scope: scopedScope};
  f.game.export.mockResolvedValueOnce({snapshot: scopedSnap, revision: "1"});
  const adapter = await mountAi5(
    {...parameters, overlayRoot, overlayFontPath, textCodepagePath},
    document.body,
    window,
    encodeAi5Save(scopedSnap, scopedScope),
    {assetIndex: {}, contentSession: {}, onFailure: vi.fn(), signal: new AbortController().signal} as unknown as AdapterContentOptions,
    f.reportExit,
  );
  try {
    expect(IndexedProjectContent).toHaveBeenCalledWith(expect.anything(), "AI5_PROJECT_INDEX_INVALID", {overlayRoots: [overlayRoot]});
    expect(f.create.mock.calls[0]?.[0]).toMatchObject({
      overlayRoots: [overlayRoot],
      overlayFontPath,
      textCodepagePath,
    });
  } finally {await adapter.exit();}
});

it("compiles optional translation blob to RTXTTHK1 textHook and yields when overlayRoot is active", async () => {
  const bytes = new TextEncoder().encode(JSON.stringify(createVnTranslationDocument({
    engine: "ai5",
    sourceDigest: parameters.contentDigest,
    extractedAt: "2026-12-25T00:00:00Z",
    speakers: {たくや: "拓也"},
    files: [{path: "start.mes", entries: [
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
  const a1 = await mountAi5({...parameters, translation}, document.body, window, null, c1.content, f1.reportExit);
  try {
    const hook = (f1.create.mock.calls[0]?.[0] as {textHook?: Uint8Array})?.textHook;
    expect(hook).toBeInstanceOf(Uint8Array);
    expect(decodeRetromTextHookBinary(hook!)).toMatchObject({
      fontPriority: true,
      speakers: {たくや: "拓也"},
      byText: {おはよう: "【Retrom实测】鲷鱼烧·邋遢·骤"},
    });
  } finally {await a1.exit();}

  const f2 = fixture();
  const c2 = makeContent();
  const a2 = await mountAi5({...parameters, overlayRoot: ".retrom/patches/chs", translation}, document.body, window, null, c2.content, f2.reportExit);
  try {
    expect((f2.create.mock.calls[0]?.[0] as {textHook?: Uint8Array})?.textHook).toBeUndefined();
    expect(c2.open).not.toHaveBeenCalled();
  } finally {await a2.exit();}
});
