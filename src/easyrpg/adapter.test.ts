import { afterEach, describe, expect, it, vi } from "vitest";
import { mountEasyRpg } from "./adapter";
import { encodeRpgCheckpoint } from "../checkpoint";

import {rpgSaveFileSystem} from "../../tests/rpg-save-files-fixture.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";
import {eagerPolicy} from "../provider/content-policies.js";
import {panCjkFallbackFontAssetPath} from "../provider/translation-hook.js";
import {encodeRetromTextHookBinary} from "../translation/text-hook.js";
import type {EasyRpgParameters} from "./parameters.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (window as Window & { createEasyRpgPlayer?: unknown }).createEasyRpgPlayer;
  Object.defineProperty(window, "createImageBitmap", { configurable: true, value: undefined });
  document.head.querySelectorAll("script[data-rpg-runtime=easyrpg]").forEach((script) => script.remove());
  document.body.replaceChildren();
});

describe("EasyRPG adapter cleanup", () => {
  it("waits for the restored map without requiring fixture variables or a position proof", async () => {
    const payload = await encodeRpgCheckpoint({
      engine: "RPG2003",
      entries: [{store: "FILESYSTEM", key: "Save01.lsd", mediaType: "application/octet-stream", data: new Uint8Array([1])}],
    });
    const target = document.createElement("div");
    document.body.append(target);
    const readRuntimeState = vi.fn()
      .mockReturnValueOnce(JSON.stringify({engine: "RPG2003", ready: false, canCheckpoint: false,
        frameCount: 10}))
      .mockReturnValue(JSON.stringify({engine: "RPG2003", ready: true, canCheckpoint: true,
        frameCount: 20}));
    const createPlayer = vi.fn().mockResolvedValue({
      FS: rpgSaveFileSystem().fs, canvas: document.createElement("canvas"), runtimeFileSystemReady: true,
      initApi: vi.fn(), pauseMainLoop: vi.fn(), resumeMainLoop: vi.fn(),
      api: {runtimeState: readRuntimeState},
    });
    Object.defineProperty(window, "createEasyRpgPlayer", {configurable: true, value: createPlayer});
    const mounting = mountEasyRpg(easyConfig("RPG2003"), target, window, payload, {signal: new AbortController().signal, reportExitRequested: () => {}});
    await vi.waitFor(() => expect(document.head.querySelector("script[data-rpg-runtime=easyrpg]")).not.toBeNull());
    document.head.querySelector("script[data-rpg-runtime=easyrpg]")?.dispatchEvent(new Event("load"));
    const mounted = await mounting;
    expect(createPlayer.mock.calls[0][0]).not.toHaveProperty("runtimeRestoreSlot");
    expect(readRuntimeState).toHaveBeenCalledTimes(1);
    expect(mounted.getCheckpointAvailability()).toMatchObject({available: false, blocker: "NO_SAVE"});
    expect(mounted.getFrameCount()).toBe(20);
    await mounted.exit();
  });

  it.each([false, true])("does not treat loading frames as a final engine identity (persistent mismatch: %s)", async (persistent) => {
    vi.useFakeTimers();
    const target = document.createElement("div");
    document.body.append(target);
    let initialized = false;
    Object.defineProperty(window, "createEasyRpgPlayer", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        FS: rpgSaveFileSystem().fs, canvas: document.createElement("canvas"), runtimeFileSystemReady: true,
        initApi: vi.fn(), pauseMainLoop: vi.fn(), resumeMainLoop: vi.fn(),
        api: {runtimeState: () => JSON.stringify({
          engine: initialized ? "RPG2003" : "RPG2000", ready: false, canCheckpoint: false,
          frameCount: 10, mapId: 0, playerX: 0, playerY: 0, fixtureState: 0,
        })},
      }),
    });
    let settled = false;
    const mounting = mountEasyRpg(easyConfig("RPG2003"), target, window, null, {signal: new AbortController().signal, reportExitRequested: () => {}})
      .then((value) => {settled = true; return value;}, (error: unknown) => {settled = true; return error;});
    await vi.advanceTimersByTimeAsync(0);
    const script = document.head.querySelector("script[data-rpg-runtime=easyrpg]");
    expect(script).not.toBeNull();
    script?.dispatchEvent(new Event("load"));
    await vi.advanceTimersByTimeAsync(100);
    expect(settled).toBe(false);
    initialized = !persistent;
    await vi.advanceTimersByTimeAsync(persistent ? 30_000 : 50);
    const result = await mounting;
    if (persistent) {
      expect(result).toMatchObject({code: "PLAYER_CORE_INITIALIZATION_TIMEOUT"});
      expect(target.childElementCount).toBe(0);
    } else {
      expect(result).toHaveProperty("getFrameCount");
    }
  });

  it("removes the mount DOM and failed loader before rejecting", async () => {
    const target = document.createElement("div");
    document.body.append(target);
    const mounting = mountEasyRpg(easyConfig(), target, window, null, {signal: new AbortController().signal, reportExitRequested: () => {}});
    await vi.waitFor(() => expect(document.head.querySelector("script[data-rpg-runtime=easyrpg]")).not.toBeNull());
    const script = document.head.querySelector<HTMLScriptElement>("script[data-rpg-runtime=easyrpg]");
    expect(script).not.toBeNull();
    script?.dispatchEvent(new Event("error"));

    await expect(mounting).rejects.toThrow("RPG_RUNTIME_ARTIFACT_UNAVAILABLE");
    expect(target.childElementCount).toBe(0);
    expect(document.head.querySelector("script[data-rpg-runtime=easyrpg]")).toBeNull();
    target.remove();
  });

  it("rejects a runtime that resolves before its persistent filesystem is ready", async () => {
    const target = document.createElement("div");
    document.body.append(target);
    const canvas = document.createElement("canvas");
    Object.defineProperty(window, "createEasyRpgPlayer", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        FS: rpgSaveFileSystem().fs, api: { runtimeState: () => "{}" }, canvas,
        runtimeFileSystemReady: false, initApi: vi.fn(), pauseMainLoop: vi.fn(), resumeMainLoop: vi.fn(),
      }),
    });
    const mounting = mountEasyRpg(easyConfig(), target, window, null, {signal: new AbortController().signal, reportExitRequested: () => {}});
    await vi.waitFor(() => expect(document.head.querySelector("script[data-rpg-runtime=easyrpg]")).not.toBeNull());
    document.head.querySelector<HTMLScriptElement>("script[data-rpg-runtime=easyrpg]")
      ?.dispatchEvent(new Event("load"));

    await expect(mounting).rejects.toThrow("RPG_RUNTIME_FILESYSTEM_NOT_READY");
    expect(target.childElementCount).toBe(0);
    expect(document.head.querySelector("script[data-rpg-runtime=easyrpg]")).toBeNull();
    delete (window as Window & { createEasyRpgPlayer?: unknown }).createEasyRpgPlayer;
    target.remove();
  });

  it("starts the current release after its persistent filesystem is ready", async () => {
    const target = document.createElement("div");
    document.body.append(target);
    const canvas = document.createElement("canvas");
    const createPlayer = vi.fn().mockResolvedValue({
      FS: rpgSaveFileSystem().fs,
      api: {
        createRuntimeCheckpoint: vi.fn(),
        runtimeState: () => JSON.stringify({
          engine: "RPG2000", ready: true, canCheckpoint: true,
          frameCount: 1, mapId: 1, playerX: 8, playerY: 6, fixtureState: 0,
        }),
      },
      canvas, runtimeFileSystemReady: true, initApi: vi.fn(), pauseMainLoop: vi.fn(), resumeMainLoop: vi.fn(),
    });
    Object.defineProperty(window, "createEasyRpgPlayer", {
      configurable: true,
      value: createPlayer,
    });
    const config = easyConfig();
    const reportExitRequested = vi.fn();
    const mounting = mountEasyRpg(config, target, window, null, {signal: new AbortController().signal, reportExitRequested});
    await vi.waitFor(() => expect(document.head.querySelector("script[data-rpg-runtime=easyrpg]")).not.toBeNull());
    document.head.querySelector<HTMLScriptElement>("script[data-rpg-runtime=easyrpg]")
      ?.dispatchEvent(new Event("load"));

    const mounted = await mounting;
    expect(createPlayer).toHaveBeenCalledWith(expect.objectContaining({
      noExitRuntime: true,
      onRuntimeExitRequested: expect.any(Function),
      runtimeProjectRootUrl: config.projectRootUrl,
    }));
    const options = createPlayer.mock.calls[0]?.[0] as {onRuntimeExitRequested?: () => void};
    options.onRuntimeExitRequested?.();
    expect(reportExitRequested).toHaveBeenCalledOnce();
    expect(mounted.getCheckpointAvailability()).toMatchObject({available: false, blocker: "NO_SAVE"});
    await mounted.exit();
    delete (window as Window & { createEasyRpgPlayer?: unknown }).createEasyRpgPlayer;
    target.remove();
  });

  it("mounts on an interactive title scene while checkpoints remain unavailable", async () => {
    const target = document.createElement("div");
    document.body.append(target);
    const canvas = document.createElement("canvas");
    Object.defineProperty(window, "createEasyRpgPlayer", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        FS: rpgSaveFileSystem().fs,
        api: {
          createRuntimeCheckpoint: vi.fn(),
          runtimeState: () => JSON.stringify({
            engine: "RPG2003", ready: false, canCheckpoint: false,
            frameCount: 120, mapId: 0, playerX: 0, playerY: 0, fixtureState: 0,
          }),
        },
        canvas, runtimeFileSystemReady: true,
        initApi: vi.fn(), pauseMainLoop: vi.fn(), resumeMainLoop: vi.fn(),
      }),
    });
    const mounting = mountEasyRpg(easyConfig("RPG2003"), target, window, null, {signal: new AbortController().signal, reportExitRequested: () => {}});
    await vi.waitFor(() => expect(document.head.querySelector("script[data-rpg-runtime=easyrpg]")).not.toBeNull());
    document.head.querySelector<HTMLScriptElement>("script[data-rpg-runtime=easyrpg]")
      ?.dispatchEvent(new Event("load"));

    const mounted = await mounting;
    expect(mounted.getFrameCount()).toBe(120);
    expect(mounted.getCheckpointAvailability()).toMatchObject({available: false, blocker: "NO_SAVE"});
    await mounted.exit();
    target.remove();
  });

  it("passes an RTP file tree to the core without downloading RTP payload files", async () => {
    const target = document.createElement("div");
    document.body.append(target);
    const canvas = document.createElement("canvas");
    const indexUrl = new URL("/runtime/rtp/index.json", window.location.href).href;
    const response = new Response(JSON.stringify({
      schemaVersion: 1,
      files: [
        { path: "CharSet/Hero.PNG", sizeBytes: 41, url: "/runtime/rtp/CharSet/Hero.PNG" },
        { path: "ExFont.png", sizeBytes: 42, url: "/runtime/rtp/ExFont.png" },
        { path: "Data/Config.INI", sizeBytes: 43, url: "/runtime/rtp/Data/Config.INI" },
      ],
    }), { status: 200, headers: { "content-type": "application/json" } });
    Object.defineProperty(response, "url", { configurable: true, value: indexUrl });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
    const createPlayer = vi.fn().mockResolvedValue({
      FS: rpgSaveFileSystem().fs,
      api: {
        createRuntimeCheckpoint: vi.fn(),
        runtimeState: () => JSON.stringify({
          engine: "RPG2000", ready: true, canCheckpoint: true,
          frameCount: 1, mapId: 1, playerX: 8, playerY: 6, fixtureState: 0,
        }),
      },
      canvas, runtimeFileSystemReady: true, initApi: vi.fn(), pauseMainLoop: vi.fn(), resumeMainLoop: vi.fn(),
    });
    Object.defineProperty(window, "createEasyRpgPlayer", { configurable: true, value: createPlayer });
    const config = easyConfig();
    config.rtpSource = { kind: "FILE_TREE", indexUrl };
    const mounting = mountEasyRpg(config, target, window, null, {signal: new AbortController().signal, reportExitRequested: () => {}});
    await vi.waitFor(() => expect(document.head.querySelector("script[data-rpg-runtime=easyrpg]")).not.toBeNull());
    document.head.querySelector<HTMLScriptElement>("script[data-rpg-runtime=easyrpg]")
      ?.dispatchEvent(new Event("load"));

    const mounted = await mounting;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(indexUrl, {
      cache: "default", credentials: "same-origin", redirect: "error",
      signal: expect.any(AbortSignal),
    });
    expect(createPlayer).toHaveBeenCalledWith(expect.objectContaining({
      runtimeRtpRemoteFiles: [
        { lookupPath: "charset/hero", path: "CharSet/Hero.PNG", url: new URL("/runtime/rtp/CharSet/Hero.PNG", indexUrl).href },
        { lookupPath: "exfont", path: "ExFont.png", url: new URL("/runtime/rtp/ExFont.png", indexUrl).href },
        { lookupPath: "data/config.ini", path: "Data/Config.INI", url: new URL("/runtime/rtp/Data/Config.INI", indexUrl).href },
      ],
    }));
    await mounted.exit();
  });

  it("forces the runtime WebGL context to retain the displayed frame for screenshots", async () => {
    const target = document.createElement("div");
    document.body.append(target);
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const createPlayer = vi.fn().mockImplementation(async () => {
      const canvas = document.querySelector<HTMLCanvasElement>("#canvas");
      expect(canvas).not.toBeNull();
      canvas?.getContext("webgl", { alpha: false, preserveDrawingBuffer: false });
      return {
        FS: rpgSaveFileSystem().fs,
        api: {
          createRuntimeCheckpoint: vi.fn(),
          runtimeState: () => JSON.stringify({
            engine: "RPG2000", ready: true, canCheckpoint: true,
            frameCount: 1, mapId: 1, playerX: 10, playerY: 8, fixtureState: 0,
          }),
        },
        canvas, runtimeFileSystemReady: true,
        initApi: vi.fn(), pauseMainLoop: vi.fn(), resumeMainLoop: vi.fn(),
      };
    });
    Object.defineProperty(window, "createEasyRpgPlayer", { configurable: true, value: createPlayer });
    const mounting = mountEasyRpg(easyConfig(), target, window, null, {signal: new AbortController().signal, reportExitRequested: () => {}});
    await vi.waitFor(() => expect(document.head.querySelector("script[data-rpg-runtime=easyrpg]")).not.toBeNull());
    document.head.querySelector<HTMLScriptElement>("script[data-rpg-runtime=easyrpg]")
      ?.dispatchEvent(new Event("load"));

    const mounted = await mounting;
    expect(getContext).toHaveBeenCalledWith("webgl", {
      alpha: false,
      preserveDrawingBuffer: true,
    });
    await mounted.exit();
    getContext.mockRestore();
    delete (window as Window & { createEasyRpgPlayer?: unknown }).createEasyRpgPlayer;
    target.remove();
  });

  it("waits for a non-black encoded frame before returning a screenshot", async () => {
    const target = document.createElement("div");
    document.body.append(target);
    const black = new Blob(["black"], { type: "image/png" });
    const screenshot = new Blob(["visible"], { type: "image/png" });
    let sampled = black;
    Object.defineProperty(window, "createImageBitmap", {
      configurable: true,
      value: vi.fn(async (blob: Blob) => {
        sampled = blob;
        return { width: 4, height: 4, close: vi.fn() } as unknown as ImageBitmap;
      }),
    });
    const context2d = {
      drawImage: vi.fn(),
      getImageData: vi.fn(() => {
        const data = new Uint8ClampedArray(4 * 4 * 4);
        if (sampled === screenshot) {
          for (let offset = 0; offset < data.length; offset += 4) {
            data.set([45, 180, 138, 255], offset);
          }
        }
        return { data } as ImageData;
      }),
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((contextId) =>
      contextId === "2d" ? context2d as unknown as CanvasRenderingContext2D : null,
    );
    const toBlob = vi.fn((callback: BlobCallback) => {
      callback(toBlob.mock.calls.length === 1 ? black : screenshot);
    });
    Object.defineProperty(window, "createEasyRpgPlayer", {
      configurable: true,
      value: vi.fn().mockImplementation(async () => {
        const canvas = document.querySelector<HTMLCanvasElement>("#canvas");
        expect(canvas).not.toBeNull();
        if (!canvas) {throw new Error("test canvas missing");}
        canvas.width = 4;
        canvas.height = 4;
        Object.defineProperty(canvas, "toBlob", { configurable: true, value: toBlob });
        return {
          FS: rpgSaveFileSystem().fs,
          api: {
            createRuntimeCheckpoint: vi.fn(),
            runtimeState: () => JSON.stringify({
              engine: "RPG2000", ready: true, canCheckpoint: true,
              frameCount: 1, mapId: 1, playerX: 10, playerY: 8, fixtureState: 0,
            }),
          },
          canvas, runtimeFileSystemReady: true,
          initApi: vi.fn(), pauseMainLoop: vi.fn(), resumeMainLoop: vi.fn(),
        };
      }),
    });
    const mounting = mountEasyRpg(easyConfig(), target, window, null, {signal: new AbortController().signal, reportExitRequested: () => {}});
    await vi.waitFor(() => expect(document.head.querySelector("script[data-rpg-runtime=easyrpg]")).not.toBeNull());
    document.head.querySelector<HTMLScriptElement>("script[data-rpg-runtime=easyrpg]")
      ?.dispatchEvent(new Event("load"));

    const mounted = await mounting;
    await expect(mounted.screenshot()).resolves.toBe(screenshot);
    expect(toBlob).toHaveBeenCalledTimes(2);
    await mounted.exit();
  });

  it("waits through an incomplete startup state and validates the ready engine", async () => {
    const target = document.createElement("div");
    document.body.append(target);
    const canvas = document.createElement("canvas");
    const runtimeState = vi.fn()
      .mockReturnValueOnce("{}")
      .mockReturnValue(JSON.stringify({
        engine: "RPG2003", ready: true, canCheckpoint: true,
        frameCount: 1, mapId: 1, playerX: 10, playerY: 8, fixtureState: 0,
      }));
    Object.defineProperty(window, "createEasyRpgPlayer", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        FS: rpgSaveFileSystem().fs, api: { runtimeState, createRuntimeCheckpoint: vi.fn() }, canvas,
        runtimeFileSystemReady: true, initApi: vi.fn(), pauseMainLoop: vi.fn(), resumeMainLoop: vi.fn(),
      }),
    });
    const mounting = mountEasyRpg(easyConfig("RPG2003"), target, window, null, {signal: new AbortController().signal, reportExitRequested: () => {}});
    await vi.waitFor(() => expect(document.head.querySelector("script[data-rpg-runtime=easyrpg]")).not.toBeNull());
    document.head.querySelector<HTMLScriptElement>("script[data-rpg-runtime=easyrpg]")
      ?.dispatchEvent(new Event("load"));

    const mounted = await mounting;
    expect(runtimeState).toHaveBeenCalledTimes(2);
    expect(mounted.getCheckpointAvailability()).toMatchObject({available: false, blocker: "NO_SAVE"});
    await mounted.exit();
    delete (window as Window & { createEasyRpgPlayer?: unknown }).createEasyRpgPlayer;
    target.remove();
  });

  it("writes optional RTXTTHK1 translation binary to /retrom-text-hook.rthk in onRuntimeInitialized", async () => {
    const target = document.createElement("div");
    document.body.append(target);
    const {fs, files, directories} = rpgSaveFileSystem();
    directories.push("");
    const writeFileSpy = vi.spyOn(fs, "writeFile");
    const binary = encodeRetromTextHookBinary({
      version: 1,
      fontPriority: true,
      speakers: {"アレックス": "亚历克斯"},
      byId: {},
      byText: {"ニューゲーム": "开始游戏"},
    });
    const createPlayer = vi.fn().mockImplementation(async (options: {onRuntimeInitialized?(this: {FS: typeof fs}): void}) => {
      options.onRuntimeInitialized?.call({FS: fs});
      return {
        FS: fs,
        canvas: document.createElement("canvas"),
        runtimeFileSystemReady: true,
        initApi: vi.fn(),
        pauseMainLoop: vi.fn(),
        resumeMainLoop: vi.fn(),
        api: {
          runtimeState: () => JSON.stringify({engine: "RPG2000", ready: true, canCheckpoint: true, frameCount: 1}),
        },
      };
    });
    Object.defineProperty(window, "createEasyRpgPlayer", {configurable: true, value: createPlayer});
    const open = vi.fn(async () => ({
      id: "tr",
      abi: "content-io-v1" as const,
      sizeBytes: binary.byteLength,
      readInto: vi.fn(),
      tryReadInto: () => null,
      stream: async function* () {yield binary;},
      close: vi.fn(async () => {}),
    }));
    const content = {
      assetIndex: {},
      contentSession: {
        open,
        materialize: vi.fn(async () => ({
          kind: "BYTES" as const,
          bytes: binary,
          receipt: {
            objectKey: "tr",
            storageGeneration: "g",
            sizeBytes: binary.byteLength,
            localSha256: "e".repeat(64),
            assurance: "EXPECTED_SHA256" as const,
            pinnedEtag: null,
          },
        })),
        closeFile: vi.fn(),
        inputPolicy: () => eagerPolicy(64 * 1024 * 1024),
      },
      onFailure: vi.fn(),
    } as unknown as AdapterContentOptions;
    const config: EasyRpgParameters = {
      ...easyConfig("RPG2000"),
      translation: {url: "https://games.example/tr.rthk", sha256: "e".repeat(64), sizeBytes: binary.byteLength},
    };
    const mounting = mountEasyRpg(config, target, window, null, {
      signal: new AbortController().signal,
      reportExitRequested: () => {},
      content,
    });
    await vi.waitFor(() => expect(document.head.querySelector("script[data-rpg-runtime=easyrpg]")).not.toBeNull());
    document.head.querySelector("script[data-rpg-runtime=easyrpg]")?.dispatchEvent(new Event("load"));

    const mounted = await mounting;
    expect(open).toHaveBeenCalledOnce();
    expect(writeFileSpy).toHaveBeenCalledWith("/retrom-text-hook.rthk", binary);
    expect(files.get("/retrom-text-hook.rthk")).toEqual(binary);
    await mounted.exit();

    // Fails closed when translation is configured without a content session
    await expect(mountEasyRpg(config, target, window, null, {
      signal: new AbortController().signal,
      reportExitRequested: () => {},
    })).rejects.toThrow("CONTENT_IO_ABI_MISMATCH");
  });

  it("lazily writes Pan-CJK fallback font to /retrom-font.ttf only when both fontPriority and extCjk are enabled", async () => {
    const target = document.createElement("div");
    document.body.append(target);
    const fontBytes = Uint8Array.of(0x4f, 0x54, 0x54, 0x4f, 0x00, 0x0c);
    const runCase = async (fontPriority: boolean, extCjk: boolean, translated: string) => {
      const {fs, files, directories} = rpgSaveFileSystem();
      directories.push("");
      const hookBytes = encodeRetromTextHookBinary({
        version: 1, fontPriority, extCjk, speakers: {}, byId: {}, byText: {"New Game": translated},
      });
      const createPlayer = vi.fn().mockImplementation(async (options: {onRuntimeInitialized?(this: {FS: typeof fs}): void}) => {
        options.onRuntimeInitialized?.call({FS: fs});
        return {
          FS: fs, canvas: document.createElement("canvas"), runtimeFileSystemReady: true,
          initApi: vi.fn(), pauseMainLoop: vi.fn(), resumeMainLoop: vi.fn(),
          api: {runtimeState: () => JSON.stringify({engine: "RPG2003", ready: true, canCheckpoint: true, frameCount: 1})},
        };
      });
      Object.defineProperty(window, "createEasyRpgPlayer", {configurable: true, value: createPlayer});
      const open = vi.fn(async (source: {url: string}) => ({
        id: source.url,
        abi: "content-io-v1" as const,
        sizeBytes: source.url.endsWith("font.ttf") ? fontBytes.byteLength : hookBytes.byteLength,
        readInto: vi.fn(),
        tryReadInto: () => null,
        stream: async function* () {yield source.url.endsWith("font.ttf") ? fontBytes : hookBytes;},
        close: vi.fn(async () => {}),
      }));
      const materialize = vi.fn(async (id: string) => {
        const bytes = id.endsWith("font.ttf") ? fontBytes : hookBytes;
        return {
          kind: "BYTES" as const, bytes,
          receipt: {objectKey: id, storageGeneration: "g", sizeBytes: bytes.byteLength, localSha256: "f".repeat(64), assurance: "EXPECTED_SHA256" as const, pinnedEtag: null},
        };
      });
      const content = {
        runtimeBaseURL: "https://runtime.example/provider/",
        assetIndex: {[panCjkFallbackFontAssetPath]: {sha256: "f".repeat(64), sizeBytes: fontBytes.byteLength}},
        contentSession: {open, materialize, closeFile: vi.fn(), inputPolicy: () => eagerPolicy(64 * 1024 * 1024)},
        onFailure: vi.fn(),
      } as unknown as AdapterContentOptions;
      const config: EasyRpgParameters = {
        ...easyConfig("RPG2003"),
        translation: {url: "https://games.example/tr.rthk", sha256: "e".repeat(64), sizeBytes: hookBytes.byteLength},
      };
      const mounting = mountEasyRpg(config, target, window, null, {
        signal: new AbortController().signal, reportExitRequested: () => {}, content,
      });
      await vi.waitFor(() => expect(document.head.querySelector("script[data-rpg-runtime=easyrpg]")).not.toBeNull());
      document.head.querySelector("script[data-rpg-runtime=easyrpg]")?.dispatchEvent(new Event("load"));
      const mounted = await mounting;
      await mounted.exit();
      return {files, open};
    };

    const withExtCjk = await runCase(true, true, "开始𠮷㐀");
    expect(withExtCjk.open).toHaveBeenCalledTimes(2);
    expect(withExtCjk.open.mock.calls[1]?.[0].url).toBe("https://runtime.example/provider/assets/ethornell/font.ttf");
    expect(withExtCjk.files.get("/retrom-font.ttf")).toEqual(fontBytes);

    const bmpOnly = await runCase(true, false, "鬱齉龍々〇ヶ 骨直门广复");
    expect(bmpOnly.open).toHaveBeenCalledTimes(1);
    expect(bmpOnly.files.has("/retrom-font.ttf")).toBe(false);

    const withoutPriority = await runCase(false, true, "开始𠮷㐀");
    expect(withoutPriority.open).toHaveBeenCalledTimes(1);
    expect(withoutPriority.files.has("/retrom-font.ttf")).toBe(false);
  });

  it("keeps startup alive past 30s while Pan-CJK fallback font streams byte progress via Content I/O", async () => {
    vi.useFakeTimers();
    const {StartupActivity} = await import("../provider/startup-watchdog.js");
    const {encodeRetromTextHookBinary} = await import("../translation/text-hook.js");
    const hookBytes = encodeRetromTextHookBinary({version: 1, fontPriority: true, extCjk: true, speakers: {}, byId: {}, byText: {"Start": "开始𠮷"}});
    const fontBytes = new Uint8Array([0x00, 0x01, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04]);
    const target = document.createElement("div");
    const files = new Map<string, Uint8Array>();
    const fs = {
      analyzePath: (path: string) => ({exists: files.has(path)}),
      mkdirTree: () => {},
      readdir: () => [".", ".."],
      readFile: (path: string) => files.get(path)!,
      unlink: (path: string) => {files.delete(path);},
      writeFile: (path: string, bytes: Uint8Array) => {files.set(path, new Uint8Array(bytes));},
    };
    const createPlayer = vi.fn(async (options: {onRuntimeInitialized(): void}) => {
      options.onRuntimeInitialized.call({FS: fs});
      return {
        FS: fs, canvas: document.createElement("canvas"), runtimeFileSystemReady: true,
        initApi: vi.fn(), pauseMainLoop: vi.fn(), resumeMainLoop: vi.fn(),
        api: {runtimeState: () => JSON.stringify({engine: "RPG2003", ready: true, canCheckpoint: true, frameCount: 1})},
      };
    });
    Object.defineProperty(window, "createEasyRpgPlayer", {configurable: true, value: createPlayer});

    let resolveFont!: () => void;
    let fontProgress: ((progress: {readyBytes: number; totalBytes: number; networkBytes: number; attempt: number; committed: boolean}) => void) | undefined;
    const open = vi.fn(async (source: {url: string}) => ({
      id: source.url,
      abi: "content-io-v1" as const,
      sizeBytes: source.url.endsWith("font.ttf") ? fontBytes.byteLength : hookBytes.byteLength,
      readInto: vi.fn(),
      tryReadInto: () => null,
      stream: async function* () {yield source.url.endsWith("font.ttf") ? fontBytes : hookBytes;},
      close: vi.fn(async () => {}),
    }));
    const materialize = vi.fn((id: string, _req: unknown, _sig: unknown, report?: typeof fontProgress) => {
      if (!id.endsWith("font.ttf")) {
        return Promise.resolve({
          kind: "BYTES" as const,
          bytes: hookBytes,
          receipt: {objectKey: id, storageGeneration: "g", sizeBytes: hookBytes.byteLength, localSha256: "e".repeat(64), assurance: "EXPECTED_SHA256" as const, pinnedEtag: null},
        });
      }
      fontProgress = report;
      return new Promise(resolve => {
        resolveFont = () => resolve({
          kind: "BYTES" as const,
          bytes: fontBytes,
          receipt: {objectKey: id, storageGeneration: "g", sizeBytes: fontBytes.byteLength, localSha256: "f".repeat(64), assurance: "EXPECTED_SHA256" as const, pinnedEtag: null},
        });
      });
    });

    const activity = new StartupActivity();
    const content = {
      runtimeBaseURL: "https://runtime.example/provider/",
      assetIndex: {[panCjkFallbackFontAssetPath]: {sha256: "f".repeat(64), sizeBytes: fontBytes.byteLength}},
      contentSession: {open, materialize, closeFile: vi.fn(), inputPolicy: () => eagerPolicy(64 * 1024 * 1024)},
      startupActivity: activity,
      onFailure: vi.fn(),
    } as unknown as AdapterContentOptions;
    const config: EasyRpgParameters = {
      ...easyConfig("RPG2003"),
      translation: {url: "https://games.example/tr.rthk", sha256: "e".repeat(64), sizeBytes: hookBytes.byteLength},
    };
    const mounting = mountEasyRpg(config, target, window, null, {
      signal: new AbortController().signal, reportExitRequested: () => {}, content,
    });
    await vi.waitFor(() => expect(fontProgress).toBeDefined());
    for (let step = 1; step <= 3; step++) {
      await vi.advanceTimersByTimeAsync(15_000);
      fontProgress!({readyBytes: step * 2, totalBytes: fontBytes.byteLength, networkBytes: step * 2, attempt: 1, committed: false});
    }
    resolveFont();
    await vi.waitFor(() => expect(document.head.querySelector("script[data-rpg-runtime=easyrpg]")).not.toBeNull());
    document.head.querySelector("script[data-rpg-runtime=easyrpg]")?.dispatchEvent(new Event("load"));
    const mounted = await mounting;
    expect(files.get("/retrom-font.ttf")).toEqual(fontBytes);
    await mounted.exit();
    vi.useRealTimers();
  });

  it("virtualizes frameWindow devicePixelRatio to 1 during EasyRPG lifecycle and restores it on exit", async () => {
    const originalDpr = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
    Object.defineProperty(window, "devicePixelRatio", {configurable: true, get: () => 2});
    try {
      const target = document.createElement("div");
      document.body.append(target);
      let dprAtScriptLoad = 0;
      let dprAtCreate = 0;
      const createPlayer = vi.fn().mockImplementation(async () => {
        dprAtCreate = window.devicePixelRatio;
        return {
          FS: rpgSaveFileSystem().fs, canvas: document.createElement("canvas"), runtimeFileSystemReady: true,
          initApi: vi.fn(), pauseMainLoop: vi.fn(), resumeMainLoop: vi.fn(),
          api: {runtimeState: () => JSON.stringify({engine: "RPG2000", ready: true, canCheckpoint: true, frameCount: 1})},
        };
      });
      Object.defineProperty(window, "createEasyRpgPlayer", {configurable: true, value: createPlayer});
      const mounting = mountEasyRpg(easyConfig("RPG2000"), target, window, null, {
        signal: new AbortController().signal, reportExitRequested: () => {},
      });
      await vi.waitFor(() => expect(document.head.querySelector("script[data-rpg-runtime=easyrpg]")).not.toBeNull());
      dprAtScriptLoad = window.devicePixelRatio;
      document.head.querySelector("script[data-rpg-runtime=easyrpg]")?.dispatchEvent(new Event("load"));
      const mounted = await mounting;
      expect(dprAtScriptLoad).toBe(1);
      expect(dprAtCreate).toBe(1);
      expect(window.devicePixelRatio).toBe(1);
      await mounted.exit();
      expect(window.devicePixelRatio).toBe(2);
    } finally {
      if (originalDpr) {Object.defineProperty(window, "devicePixelRatio", originalDpr);}
      else {Reflect.deleteProperty(window, "devicePixelRatio");}
    }
  });

  it("restores frameWindow devicePixelRatio when EasyRPG mount fails", async () => {
    const originalDpr = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
    Object.defineProperty(window, "devicePixelRatio", {configurable: true, get: () => 2});
    try {
      const target = document.createElement("div");
      document.body.append(target);
      const mounting = mountEasyRpg(easyConfig("RPG2000"), target, window, null, {
        signal: new AbortController().signal, reportExitRequested: () => {},
      });
      await vi.waitFor(() => expect(document.head.querySelector("script[data-rpg-runtime=easyrpg]")).not.toBeNull());
      expect(window.devicePixelRatio).toBe(1);
      document.head.querySelector("script[data-rpg-runtime=easyrpg]")?.dispatchEvent(new Event("error"));
      await expect(mounting).rejects.toThrow("RPG_RUNTIME_ARTIFACT_UNAVAILABLE");
      expect(window.devicePixelRatio).toBe(2);
    } finally {
      if (originalDpr) {Object.defineProperty(window, "devicePixelRatio", originalDpr);}
      else {Reflect.deleteProperty(window, "devicePixelRatio");}
    }
  });
});

function easyConfig(generation: "RPG2000" | "RPG2003" = "RPG2000"): EasyRpgParameters {
  const sessionId = "01980000-0000-7000-8000-000000000001";
  const root = `https://games.example/projects/${sessionId}/`;
  const rpg2003 = generation === "RPG2003";
  return {
    sessionId,
    engineMode: rpg2003 ? "rpg2k3" : "rpg2k",
    runtimeBaseUrl: "/runtime/easyrpg/",
    projectRootUrl: root,
    rtpSource: null,
  };
}
