import {afterEach, expect, it, vi} from "vitest";
import {rangePolicy} from "../provider/content-policies.js";
import {contentHash} from "../runtime/identity.js";
import {mountCatSystem2} from "./adapter.js";
import type {CatSystem2Core} from "./core.js";

const index = {schemaVersion: 1, files: [{path: "game.exe", sizeBytes: 10, sha256: "a".repeat(64),
  mediaType: "application/octet-stream", url: "/fixture/game.exe"}]};
const contentDigest = contentHash(index.files.map(file => ({...file, name: file.path, logicalKey: file.path})), "TREE");
const storageNamespace = `33333333-3333-4333-8333-333333333333:PRODUCT:${contentDigest}`;

afterEach(() => {document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals();});

it("suspends AudioContext on pause, blocks unlock while paused, and resumes on resume", async () => {
  const target = document.createElement("div");
  document.body.append(target);
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(index)));
  const input = {configuration: {keys: {enableJoypad: 1}}, gamepad: vi.fn(), releaseAll: vi.fn(),
    acceptsKeyboard: vi.fn(() => true), keyboard: vi.fn()};
  const engine = {inputBindings: input, initialize: vi.fn(async () => {}), dispose: vi.fn(async () => {}),
    render: vi.fn(async () => {}), step: vi.fn(async () => {}), cancelHostModal: vi.fn(), pointerButton: vi.fn(),
    beginFrameWait: vi.fn(() => null), frameWaitTime: vi.fn(() => 0), suspendFramePacing: vi.fn(),
    gameSaveStatus: vi.fn(() => ({progress: false, revision: "0", slotRevision: "0", busy: false})),
    exportGameSave: vi.fn(async () => null)};
  const modules = {CatSystem2: class {constructor(o: {storageNamespace: string}) {return {...engine, storageNamespace: o.storageNamespace};}},
    GameFiles: class {open = vi.fn(async () => {});}, RangeFile: class {}} as unknown as CatSystem2Core;
  const audio = {state: "running" as AudioContextState, suspend: vi.fn(async () => {audio.state = "suspended";}),
    resume: vi.fn(async () => {audio.state = "running";}), close: vi.fn(async () => {audio.state = "closed";})};
  const session = {preloaded: false, inputPolicy: () => rangePolicy("ASYNC", 256), open: vi.fn(), materialize: vi.fn(), closeFile: vi.fn()};
  const player = await mountCatSystem2({indexURL: "/fixture/index", indexDigest: contentDigest, contentDigest,
    runtimeBaseURL: "/runtime/assets/catsystem2_web/", storageNamespace}, target, window, null,
  {assetIndex: {}, contentSession: session}, vi.fn(), {load: async () => modules, audio: () => audio as unknown as AudioContext});

  const canvas = player.getCanvas()!;
  expect(audio.state).toBe("running");

  await player.pause?.();
  expect(audio.suspend).toHaveBeenCalledOnce();
  expect(audio.state).toBe("suspended");

  canvas.dispatchEvent(new Event("pointerdown"));
  canvas.dispatchEvent(new Event("keydown"));
  expect(audio.resume).not.toHaveBeenCalled();
  expect(audio.state).toBe("suspended");

  await player.resume?.();
  expect(audio.resume).toHaveBeenCalledOnce();
  expect(audio.state).toBe("running");

  await player.exit();
});
