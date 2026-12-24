import {afterEach, expect, it, vi} from "vitest";
import type {AdapterContentSession} from "../provider/content-inputs.js";
import {rangePolicy} from "../provider/content-policies.js";
import {contentHash} from "../runtime/identity.js";
import {createVnTranslationDocument, shortOriginalHash} from "../translation/schema.js";
import {mountCatSystem2, type CatSystem2Parameters} from "./adapter.js";
import type {CatSystem2Core} from "./core.js";

const index = {schemaVersion: 1, files: [{path: "game.exe", sizeBytes: 10, sha256: "a".repeat(64),
  mediaType: "application/octet-stream", url: "/fixture/game.exe"}]};
const contentDigest = contentHash(index.files.map(file => ({...file, name: file.path, logicalKey: file.path})), "TREE");

afterEach(() => {document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals();});

it("compiles optional translation blob to RTXTTHK1 textHook and yields when overlayRoot is active", async () => {
  vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(index)));
  const bytes = new TextEncoder().encode(JSON.stringify(createVnTranslationDocument({
    engine: "catsystem2", sourceDigest: contentDigest, extractedAt: "2026-12-24T00:00:00Z", speakers: {},
    files: [{path: "scene.cst", entries: [{id: "1", kind: "dialogue", original: "おはよう", translation: "早上好", origHash: shortOriginalHash("おはよう")}]}],
  })));
  const translation = {url: "/tr/zh.json", sha256: "e".repeat(64), sizeBytes: bytes.byteLength};
  const run = async (extra: Partial<CatSystem2Parameters>) => {
    const construct = vi.fn();
    const session = {
      inputPolicy: () => rangePolicy("ASYNC", 256),
      open: vi.fn(async () => ({id: "tr-1", close: vi.fn(async () => {})})),
      materialize: vi.fn(async () => ({kind: "BYTES" as const, bytes})),
      closeFile: vi.fn(async () => {}),
    };
    const audio = {state: "running" as AudioContextState, suspend: vi.fn(async () => {}),
      resume: vi.fn(async () => {}), close: vi.fn(async () => {})};
    const core = {
      CatSystem2: class {
        constructor(options: {storageNamespace: string}) {
          construct(options);
          return {
            storageNamespace: options.storageNamespace, importedGameSaveRevision: null,
            inputBindings: {configuration: {keys: {enableJoypad: 1}}, gamepad: vi.fn(),
              acceptsKeyboard: vi.fn(() => true), keyboard: vi.fn(), wheel: vi.fn(),
              releasePointer: vi.fn(), releaseAll: vi.fn()},
            initialize: vi.fn(async () => {}), dispose: vi.fn(async () => {}),
            render: vi.fn(async () => {}), step: vi.fn(async () => {}),
            cancelHostModal: vi.fn(), hover: vi.fn(), pointerButton: vi.fn(),
            beginFrameWait: vi.fn(() => null), frameWaitTime: vi.fn(() => null),
            suspendFramePacing: vi.fn(),
            gameSaveStatus: vi.fn(() => ({progress: false, revision: "0"})),
            exportGameSave: vi.fn(async () => null),
          };
        }
      },
      GameFiles: class {open = vi.fn(async () => {});},
      RangeFile: class {},
    } as unknown as CatSystem2Core;
    const player = await mountCatSystem2({
      indexURL: "/fixture/index", indexDigest: contentDigest, contentDigest,
      runtimeBaseURL: "/runtime/assets/catsystem2_web/",
      storageNamespace: `33333333-3333-4333-8333-333333333333:PRODUCT:${contentDigest}`,
      ...extra,
    }, document.createElement("div"), window, null, {assetIndex: {}, contentSession: session as unknown as AdapterContentSession}, vi.fn(), {
      load: async () => core, audio: () => audio as unknown as AudioContext,
    });
    await player.exit();
    return {construct, session};
  };

  const translated = await run({translation});
  const hook = translated.construct.mock.lastCall?.[0]?.textHook as Uint8Array;
  expect(hook).toBeInstanceOf(Uint8Array);
  expect(new TextDecoder().decode(hook.slice(0, 8))).toBe("RTXTTHK1");

  const overlaid = await run({translation, overlayRoot: ".retrom/patches/chs"});
  expect(overlaid.construct.mock.lastCall?.[0]?.textHook).toBeUndefined();
  expect(overlaid.session.open).not.toHaveBeenCalled();
});
