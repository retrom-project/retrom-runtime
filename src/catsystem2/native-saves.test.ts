import {afterEach, expect, it, vi} from "vitest";
import {ContentIOError} from "../content-io/errors.js";
import {rangePolicy} from "../provider/content-policies.js";
import {contentHash} from "../runtime/identity.js";
import {mountCatSystem2} from "./adapter.js";
import type {CatSystem2Core, CatSystem2Engine} from "./core.js";
import {decodeCatSystem2GameSave} from "./game-save.js";
import {catSystem2NativeSaves} from "./native-saves.js";

const index = {schemaVersion: 1, files: [{path: "game.exe", sizeBytes: 10, sha256: "a".repeat(64),
  mediaType: "application/octet-stream", url: "/fixture/game.exe"}]};
const contentDigest = contentHash(index.files.map(file => ({...file, name: file.path, logicalKey: file.path})), "TREE");
const storageNamespace = `33333333-3333-4333-8333-333333333333:PRODUCT:${contentDigest}`;
const slot = {path: "save5000.dat", bytes: Uint8Array.of(0x43, 0x53, 0x53, 0, 15), createdMs: 1, accessedMs: 2,
  modifiedMs: 3, attributes: 0x80};

function setup() {
  const target = document.createElement("div");
  document.body.append(target);
  let next: FrameRequestCallback | null = null;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => {next = callback; return 1;});
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {next = null;});
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(index)));
  const input = {configuration: {keys: {enableJoypad: 1}}, gamepad: vi.fn(), releaseAll: vi.fn(),
    acceptsKeyboard: vi.fn(() => true), keyboard: vi.fn()};
  const native = {progress: false, revision: "0", slotRevision: "0", busy: false};
  const nativeFiles = [{...slot}];
  const engine = {inputBindings: input, initialize: vi.fn(async () => {}), dispose: vi.fn(async () => {}),
    render: vi.fn(async () => {}), step: vi.fn(async () => {}), cancelHostModal: vi.fn(), pointerButton: vi.fn(),
    beginFrameWait: vi.fn<() => object | null>(() => null), frameWaitTime: vi.fn(() => 0), suspendFramePacing: vi.fn(),
    gameSaveStatus: vi.fn(() => ({...native})),
    exportGameSave: vi.fn(async () => {
      if (native.busy) {throw new Error("Native game save files are still being committed");}
      return native.progress ? {files: nativeFiles.map(file => ({...file})), revision: native.revision} : null;
    })};
  const modules = {CatSystem2: class {constructor(o: {storageNamespace: string}) {return {...engine, storageNamespace: o.storageNamespace};}},
    GameFiles: class {open = vi.fn(async () => {});}, RangeFile: class {}} as unknown as CatSystem2Core;
  const audio = {state: "running" as AudioContextState, suspend: vi.fn(async () => {audio.state = "suspended";}),
    resume: vi.fn(async () => {audio.state = "running";}), close: vi.fn(async () => {audio.state = "closed";})};
  const session = {preloaded: false, inputPolicy: () => rangePolicy("ASYNC", 256), open: vi.fn(), materialize: vi.fn(), closeFile: vi.fn()};
  return {
    engine, native, nativeFiles,
    async tick(time: number) {const callback = next; next = null; callback?.(time); await new Promise(resolve => setTimeout(resolve, 0));},
    mount: (signal?: AbortSignal) => mountCatSystem2({indexURL: "/fixture/index", indexDigest: contentDigest, contentDigest,
      runtimeBaseURL: "/runtime/assets/catsystem2_web/", storageNamespace}, target, window, null,
    {assetIndex: {}, contentSession: session, signal}, vi.fn(), {load: async () => modules, audio: () => audio as unknown as AudioContext}),
  };
}

afterEach(() => {document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals();});

it("settles an in-flight frame commit before exporting a native save instead of failing BUSY", async () => {
  const f = setup();
  let finishStep: (() => void) | undefined;
  Object.assign(f.native, {progress: true, revision: "1", slotRevision: "1"});
  f.engine.step.mockImplementationOnce(async () => {
    f.native.busy = true;
    await new Promise<void>(resolve => {finishStep = resolve;});
    Object.assign(f.native, {busy: false, revision: "2"});
  });
  const player = await f.mount();
  await f.tick(16);
  expect(f.native.busy).toBe(true);
  const exporting = player.checkpoint({intent: "EXPORT"});
  await Promise.resolve();
  expect(f.engine.exportGameSave).not.toHaveBeenCalled();
  finishStep?.();
  const saved = await exporting;
  expect(decodeCatSystem2GameSave(saved.bytes, contentDigest)).toEqual([slot]);
  expect(f.engine.exportGameSave).toHaveBeenCalledOnce();
  await player.exit();
});

it("maps concurrent core save-commit busy throws to RUNTIME_CATSYSTEM2_SAVE_UNAVAILABLE", async () => {
  const controller = new AbortController();
  const state = {progress: true, revision: "1", slotRevision: "1", busy: false};
  const engine = {
    importedGameSaveRevision: null,
    gameSaveStatus: () => ({...state}),
    exportGameSave: async () => {
      state.busy = true;
      throw new Error("Native game save files are still being committed");
    },
  } as unknown as CatSystem2Engine;
  const saves = catSystem2NativeSaves(contentDigest, null, controller.signal);
  await expect(saves.export(engine)).rejects.toThrow("RUNTIME_CATSYSTEM2_SAVE_UNAVAILABLE");
});

it("allows repeated unacknowledged exports followed by clean teardown without spurious abort errors", async () => {
  const f = setup();
  Object.assign(f.native, {progress: true, revision: "1", slotRevision: "1"});
  const player = await f.mount();
  const first = await player.checkpoint({intent: "EXPORT"});
  const second = await player.checkpoint({intent: "EXPORT"});
  expect(decodeCatSystem2GameSave(first.bytes, contentDigest)).toEqual([slot]);
  expect(decodeCatSystem2GameSave(second.bytes, contentDigest)).toEqual([slot]);
  f.engine.dispose.mockRejectedValueOnce(new AggregateError([
    new DOMException("Aborted", "AbortError"),
    new Error("Registry persistent write failed", {cause: new DOMException("Aborted", "AbortError")}),
  ], "CatSystem2 cleanup failed"));
  await expect(player.exit()).resolves.toBeUndefined();
});

it("still surfaces non-abort cleanup errors during exit", async () => {
  const f = setup();
  const player = await f.mount();
  const controller = new AbortController();
  f.engine.dispose.mockRejectedValueOnce(new AggregateError([
    new ContentIOError("ABORTED"),
    new Error("Native world close requires a settled frame"),
  ], "CatSystem2 cleanup failed"));
  controller.abort();
  await expect(player.exit()).rejects.toThrow("CatSystem2 cleanup failed");
});
