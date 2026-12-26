import {afterEach, expect, it, vi} from "vitest";
import {mountXsystem4} from "./adapter.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {loadCoreModule} from "../provider/core-module.js";
import {rangePolicy} from "../provider/content-policies.js";
import {createVnTranslationDocument, shortOriginalHash} from "../translation/schema.js";
import {decodeRetromTextHookBinary} from "../translation/text-hook.js";
import {encodeXsystem4Save, xsystem4SaveFormat, type Xsystem4Snapshot} from "./checkpoint.js";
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

const snapshot = (): Xsystem4Snapshot => ({
  format: "xsystem4-save-files",
  version: 1,
  scope: parameters.contentDigest,
  files: [{path: "save001.rsm", data: btoa("p".repeat(128))}],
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
    module: {abi: "xsystem4-host-v1", create},
    assets: {
      "xsystem4.js": "blob:verified-js",
      "xsystem4.wasm": "blob:verified-wasm",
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
  const mount = (restore: Uint8Array | null = null) =>
    mountXsystem4(parameters, document.body, window, restore, content, vi.fn());
  return {
    game, create, closeContent, closeModule, mount,
    setRevision: (value: string) => {revision = value;},
    noSave: () => {progress = false;},
  };
}

it("imports authorized native progress before initialization and exposes explicit in-game capture/load semantics", async () => {
  const f = fixture(), adapter = await f.mount(encodeXsystem4Save(snapshot(), snapshot().scope));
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
    expect(checkpoint.format).toBe(xsystem4SaveFormat);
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

it("never offers settings-only data as progress and cleans verified assets after core initialization failure", async () => {
  const f = fixture();
  f.noSave();
  const adapter = await f.mount();
  expect(adapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "NO_SAVE"});
  await adapter.exit();
  await adapter.exit();
  expect(f.closeContent).toHaveBeenCalledOnce();
  f.create.mockRejectedValueOnce(new Error("AIN v14+ unsupported"));
  await expect(f.mount()).rejects.toThrow("AIN v14+ unsupported");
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

it("compiles optional translation blob to RTXTTHK1 textHook and passes it into core.create", async () => {
  const bytes = new TextEncoder().encode(JSON.stringify(createVnTranslationDocument({
    engine: "xsystem4",
    sourceDigest: parameters.contentDigest,
    extractedAt: "2026-12-25T00:00:00Z",
    speakers: {ランス: "兰斯"},
    files: [{path: "game.ain", entries: [
      {id: "1", kind: "dialogue", original: "おはよう", translation: "【Retrom实测】鲷鱼烧·邋遢·骤", origHash: shortOriginalHash("おはよう")},
    ]}],
  })));
  const session = {
    inputPolicy: () => rangePolicy("ASYNC", 256),
    open: vi.fn(async () => ({id: "tr-1", close: vi.fn(async () => {})})),
    materialize: vi.fn(async () => ({kind: "BYTES" as const, bytes})),
    closeFile: vi.fn(async () => {}),
  };
  const content = {assetIndex: {}, contentSession: session as unknown as AdapterContentSession, onFailure: vi.fn(), signal: new AbortController().signal} as unknown as AdapterContentOptions;
  const f = fixture();
  const adapter = await mountXsystem4(
    {...parameters, translation: {url: "/tr/zh.json", sha256: "e".repeat(64), sizeBytes: bytes.byteLength}},
    document.body, window, null, content, vi.fn(),
  );
  try {
    const hook = (f.create.mock.calls[0]?.[0] as {textHook?: Uint8Array})?.textHook;
    expect(hook).toBeInstanceOf(Uint8Array);
    expect(decodeRetromTextHookBinary(hook!)).toMatchObject({
      fontPriority: true,
      speakers: {ランス: "兰斯"},
      byText: {おはよう: "【Retrom实测】鲷鱼烧·邋遢·骤"},
    });
  } finally {await adapter.exit();}
});
