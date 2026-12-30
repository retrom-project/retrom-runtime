import {afterEach, describe, expect, it, vi} from "vitest";
import {configureRuntime} from "../runtime/configure.js";
import {prepareRuntime} from "../runtime/prepare.js";
import {runtimeCatalog} from "../runtime/catalog.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {loadCoreModule} from "../provider/core-module.js";
import {rangePolicy} from "../provider/content-policies.js";
import {createVnTranslationDocument, shortOriginalHash} from "../translation/schema.js";
import {decodeRetromTextHookBinary} from "../translation/text-hook.js";
import {mountXsystem35} from "../xsystem35/adapter.js";
import {decodeXsystem35Save, encodeXsystem35Save, xsystem35SaveFormat} from "../xsystem35/checkpoint.js";
import {mountSystem3} from "../system3/adapter.js";
import {decodeSystem3Save, encodeSystem3Save, system3SaveFormat} from "../system3/checkpoint.js";
import type {AdapterContentOptions, AdapterContentSession} from "../provider/content-inputs.js";
import type {TranslationBlobSource} from "../provider/translation-hook.js";

vi.mock("../provider/core-module.js", () => ({loadCoreModule: vi.fn()}));
vi.mock("../provider/indexed-project-content.js", () => ({IndexedProjectContent: vi.fn()}));
afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren();});

const sha = "a".repeat(64);
const fingerprint = "b".repeat(64);
const file = (logicalKey: string) => ({name: logicalKey, logicalKey, sizeBytes: 128, sha256: sha});

describe.each([
  {
    name: "xsystem35",
    platformId: "xsystem35",
    coreId: "xsystem35",
    targetId: "xsystem35",
    contentKind: "XSYSTEM35_PROJECT",
    invalidCode: "RUNTIME_XSYSTEM35_PROJECT_INVALID",
    validTrees: [
      ["System36.exe", "守神SA.ALD", "守神GA.ALD", "守神MA.ALD", "守神WA.ALD"],
      ["xsystem35.gr", "ADISK.ALD"],
    ],
    collisionTree: ["守神SA.ALD", "守神sa.ald"],
    saveFormat: xsystem35SaveFormat,
    snapshotFormat: "xsystem35-save-files" as const,
    validSaveFiles: ["asleep.asd", "save01.sav", "slot1.dat"],
    nonProgressFiles: ["game.msgskip", "msgskip.asd", "config.dat"],
    noSaveError: "XSYSTEM35_NO_SAVE",
    invalidSaveError: "XSYSTEM35_CHECKPOINT_INVALID",
    encode: encodeXsystem35Save,
    decode: decodeXsystem35Save,
    abi: "xsystem35-host-v1",
    expectedConfig: {content: {kind: "XSYSTEM35_PROJECT"}, cores: {xsystem35: {options: {textEncoding: "auto"}}}},
    mount: (
      params: {contentDigest: string; projectIndexURL: string; runtimeBaseURL: string; translation?: TranslationBlobSource | null},
      target: HTMLElement,
      frameWindow: Window,
      restore: Uint8Array | null,
      content: AdapterContentOptions,
      reportExit: () => void,
    ) => mountXsystem35({...params, textEncoding: "auto"}, target, frameWindow, restore, content, reportExit),
    assets: {
      "xsystem35.js": "blob:xsystem35-js",
      "xsystem35.wasm": "blob:xsystem35-wasm",
      "font.ttf": "blob:xsystem35-font",
    } as Readonly<Record<string, string>>,
    expectedCreateArgs: {
      emscriptenJsURL: "blob:xsystem35-js",
      wasmURL: "blob:xsystem35-wasm",
      fontURL: "blob:xsystem35-font",
      loadSoundfont: expect.any(Function),
      textEncoding: "auto",
    },
  },
  {
    name: "system3",
    platformId: "system3",
    coreId: "system3",
    targetId: "system3",
    contentKind: "SYSTEM3_PROJECT",
    invalidCode: "RUNTIME_SYSTEM3_PROJECT_INVALID",
    validTrees: [
      ["system3.ini", "ADISK.DAT", "GDISK.DAT", "bgm/playlist.txt", "bgm/02.mp3"],
      ["ADISK.DAT", "AMUS.DAT", "AMUS.MDA"],
      ["DISKA.DAT"],
    ],
    collisionTree: ["ADISK.DAT", "adisk.dat"],
    saveFormat: system3SaveFormat,
    snapshotFormat: "system3-save-files" as const,
    validSaveFiles: ["asleep_a.dat", "save01.sav", "slot1.asd"],
    nonProgressFiles: ["msgskip.dat", "config.dat", "config.sav"],
    noSaveError: "SYSTEM3_NO_SAVE",
    invalidSaveError: "SYSTEM3_CHECKPOINT_INVALID",
    encode: encodeSystem3Save,
    decode: decodeSystem3Save,
    abi: "system3-host-v1",
    expectedConfig: {content: {kind: "SYSTEM3_PROJECT"}},
    mount: mountSystem3,
    assets: {
      "system3.js": "blob:system3-js",
      "system3.wasm": "blob:system3-wasm",
      "font.ttf": "blob:system3-font",
    } as Readonly<Record<string, string>>,
    expectedCreateArgs: {
      emscriptenJsURL: "blob:system3-js",
      wasmURL: "blob:system3-wasm",
      fontURL: "blob:system3-font",
    },
  },
])("$name AliceSoft runtime integration", (spec) => {
  const directory = {platformId: spec.platformId, defaultCoreId: spec.coreId, allowedCoreIds: [spec.coreId]};

  it("configures and prepares valid projects with ON_DEMAND_AND_PRELOAD and GAME_SAVE", () => {
    for (const names of spec.validTrees) {
      const files = names.map(file);
      const config = configureRuntime({...directory, coreIds: [spec.coreId], files});
      expect(config).toEqual(spec.expectedConfig);
      const prepared = prepareRuntime({
        directory, config, files, fingerprints: {[`retrom-runtime/${spec.targetId}`]: fingerprint},
      });
      expect(prepared.targetId).toBe(spec.targetId);
      expect(prepared.resources[0]).toMatchObject({kind: "FILE_TREE", files: names});
      expect(prepared.checkpoint).toMatchObject({semantics: "GAME_SAVE"});
    }
    const target = runtimeCatalog().providers.flatMap(p => p.targets).find(t => t.id === spec.targetId);
    expect(target?.capabilities).toMatchObject({
      contentLoading: "ON_DEMAND_AND_PRELOAD",
      standardGamepad: true,
      requiresThreads: true,
    });
    expect(() => configureRuntime({...directory, coreIds: [spec.coreId], files: ["readme.txt", "Game.exe"].map(file)}))
      .toThrow(spec.invalidCode);
    expect(() => configureRuntime({...directory, coreIds: [spec.coreId], files: spec.collisionTree.map(file)}))
      .toThrow(spec.invalidCode);
  });

  it("encodes and validates native progress snapshots while rejecting system-only or malformed payloads", () => {
    for (const path of spec.validSaveFiles) {
      const value = {format: spec.snapshotFormat, version: 1 as const, scope: sha, files: [{path, data: btoa("p".repeat(64))}]};
      const encoded = spec.encode(value, sha);
      expect(spec.decode(encoded, sha)).toEqual(value);
      expect(() => spec.decode(encoded, "other")).toThrow(spec.invalidSaveError);
    }
    for (const path of spec.nonProgressFiles) {
      const value = {format: spec.snapshotFormat, version: 1 as const, scope: sha, files: [{path, data: btoa("m".repeat(64))}]};
      expect(() => spec.encode(value, sha)).toThrow(spec.noSaveError);
    }
  });

  it("mounts the core with verified assets, restores saves, handles pause/resume/checkpoint/ack, and cleans up", async () => {
    const snap = {
      format: spec.snapshotFormat,
      version: 1 as const,
      scope: sha,
      files: [{path: spec.validSaveFiles[0], data: btoa("s".repeat(128))}],
    };
    let revision = "1", acknowledged = "0";
    const game = {
      frames: () => 60,
      status: () => ({progress: true, revision, changed: revision !== acknowledged}),
      acknowledge: vi.fn((captured: string) => {if (revision === captured) {acknowledged = captured;}}),
      export: vi.fn(async () => ({snapshot: snap, revision})),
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
      module: {abi: spec.abi, create},
      assets: spec.assets,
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
    const adapter = await spec.mount(
      {contentDigest: sha, projectIndexURL: "http://localhost/index.json", runtimeBaseURL: "http://localhost/core/"},
      document.body,
      window,
      spec.encode(snap, sha),
      content,
      vi.fn(),
    );
    try {
      if (spec.name === "xsystem35") {
        expect(vi.mocked(loadCoreModule).mock.calls[0]?.[0].files).not.toContain("soundfont.sf2");
      }
      expect(create.mock.calls[0]?.[0]).toMatchObject({restore: snap, ...spec.expectedCreateArgs});
      expect(adapter.getCheckpointAvailability()).toMatchObject({
        available: true,
        save: {capture: "IN_GAME", restore: "IN_GAME"},
      });
      await adapter.pause();
      await adapter.resume();
      expect(game.pause).toHaveBeenCalledOnce();
      expect(game.resume).toHaveBeenCalledOnce();
      const checkpoint = await adapter.checkpoint();
      expect(checkpoint.format).toBe(spec.saveFormat);
      revision = "2";
      await adapter.acknowledgeCheckpoint?.({...checkpoint, bytes: checkpoint.bytes.slice()});
      expect(game.acknowledge).toHaveBeenLastCalledWith("1");
      const latest = await adapter.checkpoint();
      await adapter.acknowledgeCheckpoint?.({...latest, bytes: latest.bytes.slice()});
      expect(adapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "UNCHANGED"});
    } finally {
      await adapter.exit();
    }
    if (spec.name === "xsystem35") {
      const args = create.mock.calls[0]?.[0] as {loadSoundfont?: () => Promise<Uint8Array>};
      await expect(args.loadSoundfont?.()).rejects.toMatchObject({code: "CONTENT_IO_ABORTED"});
    }
    expect(game.close).toHaveBeenCalledOnce();
    expect(closeModule).toHaveBeenCalledOnce();
    expect(closeContent).toHaveBeenCalledOnce();
  });

  it("compiles optional translation blob to RTXTTHK1 textHook and passes it into core.create", async () => {
    const bytes = new TextEncoder().encode(JSON.stringify(createVnTranslationDocument({
      engine: spec.targetId,
      sourceDigest: sha,
      extractedAt: "2026-12-25T00:00:00Z",
      speakers: {ランス: "兰斯"},
      files: [{path: "scenario.ald", entries: [
        {id: "1", kind: "dialogue", original: "おはよう", translation: "【Retrom实测】鲷鱼烧·邋遢·骤", origHash: shortOriginalHash("おはよう")},
      ]}],
    })));
    const game = {
      frames: () => 60,
      status: () => ({progress: false, revision: "0", changed: false}),
      acknowledge: vi.fn(),
      export: vi.fn(),
      pause: vi.fn(async () => {}),
      resume: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      volume: vi.fn(),
    };
    const create = vi.fn(async (_options: unknown) => game);
    vi.mocked(IndexedProjectContent).mockImplementation(function () {
      return {project: vi.fn(async () => []), read: vi.fn(), close: vi.fn(async () => {})} as unknown as IndexedProjectContent;
    });
    vi.mocked(loadCoreModule).mockResolvedValue({
      module: {abi: spec.abi, create},
      assets: spec.assets,
      close: vi.fn(),
    });
    vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    const session = {
      inputPolicy: () => rangePolicy("ASYNC", 256),
      open: vi.fn(async () => ({id: "tr-1", close: vi.fn(async () => {})})),
      materialize: vi.fn(async () => ({kind: "BYTES" as const, bytes})),
      closeFile: vi.fn(async () => {}),
    };
    const content = {
      assetIndex: {},
      contentSession: session as unknown as AdapterContentSession,
      onFailure: vi.fn(),
      signal: new AbortController().signal,
    } as unknown as AdapterContentOptions;
    const adapter = await spec.mount(
      {
        contentDigest: sha,
        projectIndexURL: "http://localhost/index.json",
        runtimeBaseURL: "http://localhost/core/",
        translation: {url: "/tr/zh.json", sha256: "e".repeat(64), sizeBytes: bytes.byteLength},
      },
      document.body, window, null, content, vi.fn(),
    );
    try {
      const hook = (create.mock.calls[0]?.[0] as {textHook?: Uint8Array})?.textHook;
      expect(hook).toBeInstanceOf(Uint8Array);
      expect(decodeRetromTextHookBinary(hook!)).toMatchObject({
        fontPriority: true,
        speakers: {ランス: "兰斯"},
        byText: {おはよう: "【Retrom实测】鲷鱼烧·邋遢·骤"},
      });
    } finally {await adapter.exit();}
  });
});
