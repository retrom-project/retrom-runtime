import { afterEach, describe, expect, it, vi } from "vitest";
import { mountEasyRpg } from "./adapter";
import {rpgSaveFileSystem} from "../../tests/rpg-save-files-fixture.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";
import {eagerPolicy} from "../provider/content-policies.js";
import {StartupActivity} from "../provider/startup-watchdog.js";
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

function easyConfig(generation: "RPG2000" | "RPG2003" = "RPG2003"): EasyRpgParameters {
  const sessionId = "01980000-0000-7000-8000-000000000001";
  return {
    sessionId,
    engineMode: generation === "RPG2003" ? "rpg2k3" : "rpg2k",
    runtimeBaseUrl: "/runtime/easyrpg/",
    projectRootUrl: `https://games.example/projects/${sessionId}/`,
    rtpSource: null,
  };
}

describe("EasyRPG Pan-CJK fallback font loading", () => {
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
});
