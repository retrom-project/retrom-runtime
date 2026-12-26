import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { encodeRetromTextHookBinary } from "../translation/text-hook.js";

type BridgeEvent = {
  data: unknown;
  origin: string;
  source?: unknown;
  ports: FakePort[];
  stopImmediatePropagation: () => void;
};

type FakePort = {
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage: (message: unknown) => void;
  start: () => void;
};

describe("native-web RPG Maker bridge", () => {
  it("reports readiness without fixture-variable proofs and applies video modes inside the isolated frame", async () => {
    const source = readFileSync(
      resolve(process.cwd(), "assets/runtime/native/bridge.js"),
      "utf8",
    );
    const listeners = new Map<string, Array<(event: BridgeEvent) => void>>();
    const replies: unknown[] = [];
    const nativeExit = vi.fn();
    const setImageRendering = vi.fn();
    const sceneManager = { _scene: null, exit: nativeExit, run: () => undefined, updateMain: () => undefined };
    const runtime = {
      location: {href: "https://runtime.example/game/www/index.html"},
      DataManager: {}, localStorage, Scene_Boot: class {start() {}},
      document: {querySelectorAll: () => [{style: {setProperty: setImageRendering}}]},
      SceneManager: sceneManager,
      StorageManager: {},
      Utils: { RPGMAKER_NAME: "MV" },
      addEventListener: (name: string, callback: (event: BridgeEvent) => void) => {
        listeners.set(name, [...(listeners.get(name) ?? []), callback]);
      },
      parent: { postMessage: () => undefined },
      requestAnimationFrame: () => 1,
    };
    runInNewContext(source, { URL, TextDecoder, TextEncoder, performance, window: runtime });
    const port: FakePort = {
      onmessage: null,
      postMessage: (message) => replies.push(message),
      start: () => undefined,
    };

    listeners.get("message")?.[0]?.({
      data: {
        launchId: "01980000-0000-7000-8000-000000000001",
        nonce: "test-nonce",
        parentOrigin: "https://host.example",
        profile: "RPGMV",
        protocolVersion: 1,
        type: "RPG_RUNTIME_NATIVE_CONNECT", saves: null, pluginFiles: [],
      },
      origin: "https://host.example", source: runtime.parent,
      ports: [port],
      stopImmediatePropagation: () => undefined,
    });
    listeners.get("load")?.forEach(listener => listener({target: runtime.document} as unknown as BridgeEvent));
    sceneManager.run(); await new Promise(resolve => setTimeout(resolve, 0));
    sceneManager.updateMain();

    expect(replies).toContainEqual({
      body: {
        engine: "RPGMV",
        engineProfile: "RPGMV",
      },
      launchId: "01980000-0000-7000-8000-000000000001",
      nonce: "test-nonce",
      protocolVersion: 1,
      requestId: 0,
      type: "READY",
    });

    port.onmessage?.({data: {
      body: {mode: "pixel"},
      launchId: "01980000-0000-7000-8000-000000000001",
      nonce: "test-nonce",
      protocolVersion: 1,
      requestId: 1,
      type: "SET_VIDEO_MODE",
    }});
    await vi.waitFor(() => expect(replies).toContainEqual(expect.objectContaining({
      requestId: 1, type: "SET_VIDEO_MODE_RESULT",
    })));
    expect(setImageRendering).toHaveBeenCalledWith("image-rendering", "pixelated", "important");

    sceneManager.exit();
    sceneManager.exit();
    expect(nativeExit).toHaveBeenCalledTimes(2);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(replies.filter((reply) => (reply as {type?: string}).type === "EXIT_REQUESTED")).toEqual([{
      body: {},
      launchId: "01980000-0000-7000-8000-000000000001",
      nonce: "test-nonce",
      protocolVersion: 1,
      requestId: 0,
      type: "EXIT_REQUESTED",
    }]);
  });

  it("preserves CanvasTextAlign semantics and does not wait for keepalive cleanup", async () => {
    const source = readFileSync(
      resolve(process.cwd(), "assets/runtime/native/bridge.js"),
      "utf8",
    );
    const listeners = new Map<string, Array<(event: BridgeEvent) => void>>();
    const replies: unknown[] = [];
    const alignments = new WeakMap<object, string>();
    const nativeTextAlignSetter = vi.fn(function setTextAlign(this: object, value: string) {
      alignments.set(this, value);
    });
    class FakeCanvasRenderingContext2D {}
    Object.defineProperty(FakeCanvasRenderingContext2D.prototype, "textAlign", {
      configurable: true,
      get(this: object) {return alignments.get(this) ?? "start";},
      set: nativeTextAlignSetter,
    });
    const fetcher = vi.fn();
    const runtime = {
      location: {href: "https://runtime.example/game/www/index.html"},
      CanvasRenderingContext2D: FakeCanvasRenderingContext2D,
      addEventListener: (name: string, callback: (event: BridgeEvent) => void) => {
        listeners.set(name, [...(listeners.get(name) ?? []), callback]);
      },
      fetch: fetcher,

      parent: {postMessage: () => undefined},
      requestAnimationFrame: () => 1,
    };
    runInNewContext(source, {TextDecoder, TextEncoder, URL, window: runtime});
    const port: FakePort = {
      onmessage: null,
      postMessage: (message) => replies.push(message),
      start: () => undefined,
    };
    const launchId = "01980000-0000-7000-8000-000000000001";
    const nonce = "test-nonce";
    listeners.get("message")?.[0]?.({
      data: {
        launchId, nonce, parentOrigin: "https://host.example", profile: "RPGMV",
        protocolVersion: 1, type: "RPG_RUNTIME_NATIVE_CONNECT", saves: null, pluginFiles: [],
      },
      origin: "https://host.example", source: runtime.parent,
      ports: [port],
      stopImmediatePropagation: () => undefined,
    });

    const context = new FakeCanvasRenderingContext2D() as FakeCanvasRenderingContext2D & {textAlign: string};
    context.textAlign = "center";
    context.textAlign = undefined as unknown as string;
    expect(context.textAlign).toBe("center");
    expect(nativeTextAlignSetter).toHaveBeenCalledTimes(1);
    expect(nativeTextAlignSetter).toHaveBeenCalledWith("center");

    port.onmessage?.({data: {
      body: {}, launchId, nonce, protocolVersion: 1, requestId: 1, type: "CLEANUP",
    }});
    expect(fetcher).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(replies).toContainEqual(expect.objectContaining({
      requestId: 1, type: "CLEANUP_RESULT",
    })));
  });

  it("installs RTXTTHK1 translation overlay and SC font priority inside the isolated bridge", async () => {
    const source = readFileSync(
      resolve(process.cwd(), "assets/runtime/native/bridge.js"),
      "utf8",
    );
    const listeners = new Map<string, Array<(event: BridgeEvent) => void>>();
    const replies: unknown[] = [];
    const sceneManager = { _scene: null, run: vi.fn(), updateMain: () => undefined };
    const runtime = {
      location: {href: "https://runtime.example/game/www/index.html"},
      DataManager: { onLoad: vi.fn() },
      Game_System: { prototype: { mainFontFace() { return "rmmz-mainfont, Verdana, sans-serif"; } } },
      Game_Message: { prototype: { _speaker: "", setSpeakerName(name: string) { this._speaker = name; } } },
      Window_Base: {
        prototype: {
          actorName() { return "ハロルド"; },
          partyMemberName() { return "リード"; },
          standardFontFace() { return "GameFont"; },
        },
      },
      Bitmap: { prototype: { _makeFontNameText() { return "28px GameFont"; } } },
      localStorage,
      localforage: {
        clear: async () => undefined,
        keys: async () => [],
        getItem: async () => null,
        setItem: async () => undefined,
      },
      Scene_Boot: class { start() {} },
      SceneManager: sceneManager,
      StorageManager: {},
      Utils: { RPGMAKER_NAME: "MZ" },
      document: {},
      addEventListener: (name: string, callback: (event: BridgeEvent) => void) => {
        listeners.set(name, [...(listeners.get(name) ?? []), callback]);
      },
      parent: { postMessage: () => undefined },
      requestAnimationFrame: () => 1,
    };
    runInNewContext(source, { URL, TextDecoder, TextEncoder, performance, window: runtime });
    const port: FakePort = {
      onmessage: null,
      postMessage: (message) => replies.push(message),
      start: () => undefined,
    };
    const rthk = encodeRetromTextHookBinary({
      version: 1,
      fontPriority: true,
      speakers: { "ハロルド": "哈罗德" },
      byId: {},
      byText: { "リード": "里德" },
    });
    listeners.get("message")?.[0]?.({
      data: {
        launchId: "01980000-0000-7000-8000-000000000001",
        nonce: "test-nonce",
        parentOrigin: "https://host.example",
        profile: "RPGMZ",
        protocolVersion: 1,
        type: "RPG_RUNTIME_NATIVE_CONNECT",
        saves: null,
        pluginFiles: [],
        translationOverlay: rthk.slice().buffer,
      },
      origin: "https://host.example",
      source: runtime.parent,
      ports: [port],
      stopImmediatePropagation: () => undefined,
    });
    listeners.get("load")?.forEach(listener => listener({target: runtime.document} as unknown as BridgeEvent));
    sceneManager.run();
    await vi.waitFor(() => expect(runtime.Window_Base.prototype.actorName()).toBe("哈罗德"));
    expect(runtime.Window_Base.prototype.partyMemberName()).toBe("里德");
    runtime.Game_Message.prototype.setSpeakerName("ハロルド");
    expect(runtime.Game_Message.prototype._speaker).toBe("哈罗德");
    expect(runtime.Game_System.prototype.mainFontFace()).toMatch(/^"Noto Sans SC", .+, rmmz-mainfont, Verdana, sans-serif$/u);
    expect(runtime.Bitmap.prototype._makeFontNameText()).toMatch(/^28px "Noto Sans SC", .+, GameFont$/u);
    expect(replies.some(reply => (reply as {type?: string}).type === "ERROR")).toBe(false);
  });

});
