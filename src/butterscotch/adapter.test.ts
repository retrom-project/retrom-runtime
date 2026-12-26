import {CoreAssetURLs} from "../provider/core-asset-urls.js";
const mountButterscotch = (...args: Parameters<typeof mount>) => {
  args[6] ??= {contentSession: targetContentFixture({} as never, "butterscotch-gamemaker"), assetIndex: {}};
  return mount(...args);
};
const assets = vi.hoisted(() => ({url: vi.fn(async (path: string) => `blob:${path}`), close: vi.fn()}));
vi.mock("../provider/core-asset-urls.js", () => ({CoreAssetURLs: vi.fn(function () {return assets;})}));
import {prepareButterscotchProject} from "./project-store.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import {targetContentFixture} from "../../tests/target-content-fixture.js";
import { mountButterscotch as mount } from "./adapter.js";
import type {ButterscotchParameters} from "./parameters.js";
import {deferred} from "../../tests/provider-adapter-fixture.js";
import {retromRuntimeProviderDefinition} from "../providers/retrom-runtime/catalog.js";
import {projectProviderManifest} from "../provider/manifest.js";

vi.mock("./project-store.js", () => ({prepareButterscotchProject: vi.fn(async (config: ButterscotchParameters) => ({
  gamePath: `/butterscotch/projects/${config.contentDigest}/00000000-0000-4000-8000-000000000000/data/data.win`,
  savePath: `/butterscotch/saves/${config.sessionId}`, release: vi.fn(),
}))}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  Reflect.deleteProperty(window.navigator, "getGamepads");
});

it("[ST-08] UNIT/workspace does not acquire a project lease before Worker construction succeeds",async()=>{
 installIsolatedBrowserGlobals();
 Object.defineProperty(HTMLCanvasElement.prototype,"transferControlToOffscreen",{configurable:true,value:()=>({})});
 Object.defineProperty(window.navigator,"storage",{configurable:true,value:{getDirectory:async()=>new MemoryDirectory()}});
 Object.defineProperty(window,"Worker",{configurable:true,value:class{constructor(){throw new Error("worker denied");}}});
 vi.mocked(prepareButterscotchProject).mockClear();
 await expect(mountButterscotch(config(),document.createElement("div"),window,null)).rejects.toThrow("worker denied");
 expect(prepareButterscotchProject).not.toHaveBeenCalled();
});

it("[ST-04] UNIT/workspace-denied never starts native code and releases the constructed Worker", async () => {
  installIsolatedBrowserGlobals();
  const workers: FakeWorker[] = [];
  Object.defineProperty(window, "Worker", {configurable: true,
    value: class extends FakeWorker {constructor(url: URL) {super(url); workers.push(this);}}});
  Object.defineProperty(HTMLCanvasElement.prototype, "transferControlToOffscreen", {configurable: true, value: () => ({})});
  Object.defineProperty(window.navigator, "storage", {configurable: true, value: {getDirectory: async () => new MemoryDirectory()}});
  vi.mocked(prepareButterscotchProject).mockRejectedValueOnce(new Error("CONTENT_IO_WORKSPACE_UNAVAILABLE"));
  const target = document.createElement("div");
  await expect(mountButterscotch(config(), target, window, null)).rejects.toThrow("CONTENT_IO_WORKSPACE_UNAVAILABLE");
  expect(workers).toHaveLength(1); expect(workers[0].terminated).toBe(true);
  expect(workers[0].messages.some(message => message.type === "START")).toBe(false);
  expect(target.childElementCount).toBe(0);
});

describe("Butterscotch Web adapter", () => {
  it("declares native game saves and a distinct format from execution snapshots", () => {
    const target = projectProviderManifest(retromRuntimeProviderDefinition).targets.find(target => target.id === "butterscotch-gamemaker");
    expect(target?.checkpoint).toMatchObject({semantics: "GAME_SAVE",
      writeFormat: "butterscotch-game-save-v1-storage-v1",
      readFormats: ["butterscotch-game-save-v1-storage-v1"]});
    expect(target?.capabilities.volume).toBe(true);
  });

  it("imports native files before game initialization and confirms only persisted bytes", async () => {
    installIsolatedBrowserGlobals();
    const workers: FakeWorker[] = [];
    Object.defineProperty(window, "Worker", {configurable: true,
      value: class extends FakeWorker {constructor(url: URL) {super(url); workers.push(this);}}});
    Object.defineProperty(HTMLCanvasElement.prototype, "transferControlToOffscreen", {configurable: true, value: () => ({})});
    Object.defineProperty(window.navigator, "storage", {configurable: true, value: {getDirectory: async () => new MemoryDirectory()}});
    const restore = Uint8Array.of(66, 83, 71, 83, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0);
    const adapter = await mountButterscotch(config(), document.createElement("div"), window, restore);
    try {
      expect(workers[0].messages.find(message => message.type === "START")).toMatchObject({restoreBytes: restore});
      expect(workers[0].commands).not.toContain("RESTORE");
      expect(adapter.getCheckpointAvailability()).toMatchObject({available: true,
        save: {dataKind: "STORAGE", capture: "IN_GAME", restore: "IN_GAME", captureAvailable: false}});
      const saved = await adapter.checkpoint();
      expect(saved.format).toBe("butterscotch-game-save-v1");
      expect(adapter.getCheckpointAvailability().available).toBe(true);
      expect(adapter.acknowledgeCheckpoint).toBeTypeOf("function");
      await adapter.acknowledgeCheckpoint!(saved);
      expect(adapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "UNCHANGED"});
    } finally {await adapter.exit();}
  });

  it.each(["host", "core"])("awaits project cleanup on %s exit before resolving the adapter", async source => {
    installIsolatedBrowserGlobals();
    const workers: FakeWorker[] = [];
    Object.defineProperty(window, "Worker", {configurable: true,
      value: class extends FakeWorker {constructor(url: URL) {super(url); workers.push(this);}}});
    Object.defineProperty(HTMLCanvasElement.prototype, "transferControlToOffscreen", {configurable: true, value: () => ({})});
    Object.defineProperty(window.navigator, "storage", {configurable: true, value: {getDirectory: async () => new MemoryDirectory()}});
    const released = deferred<void>(), release = vi.fn(() => released.promise);
    vi.mocked(prepareButterscotchProject).mockResolvedValueOnce({gamePath: "/content/data.win", savePath: "/saves/launch-one",
      persistentSaves: false, files: [], connect: vi.fn(), release});
    const target = document.createElement("div");
    const adapter = await mountButterscotch(config(), target, window, null);
    if (source === "core") {workers[0].emit({type: "runnerExit"});}
    let finished = false;
    const exiting = adapter.exit().then(() => {finished = true;});
    try {
      await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
      expect(finished).toBe(false);
    } finally {released.resolve(); await exiting;}
    expect(workers[0].terminated).toBe(true); expect(target.childElementCount).toBe(0);
  });

  it.each(["canvas-blur", "window-blur", "hidden", "pause"])("releases held directions on %s after restore", async boundary => {
    installIsolatedBrowserGlobals();
    const workers: FakeWorker[] = [];
    Object.defineProperty(window, "Worker", {configurable: true,
      value: class extends FakeWorker {constructor(url: URL) {super(url); workers.push(this);}}});
    Object.defineProperty(HTMLCanvasElement.prototype, "transferControlToOffscreen", {configurable: true, value: () => ({})});
    Object.defineProperty(window.navigator, "storage", {configurable: true, value: {getDirectory: async () => new MemoryDirectory()}});
    vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
    const target = document.createElement("div");
    document.body.append(target);
    const adapter = await mountButterscotch(config(), target, window, Uint8Array.of(66, 83, 71, 83, 1, 0, 0, 0, 1, 0, 0, 0));
    const canvas = adapter.getCanvas()!;
    const key = (type: string) => new KeyboardEvent(type, {bubbles: true, code: "ArrowDown"});
    canvas.dispatchEvent(key("keydown"));
    const releases = () => workers[0].messages.filter(m => m.type === "KEY" && m.keyCode === 40 && m.pressed === false);
    expect(releases()).toHaveLength(0);
    if (boundary === "canvas-blur") {canvas.blur();}
    if (boundary === "window-blur") {window.dispatchEvent(new Event("blur"));}
    if (boundary === "hidden") {
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
    }
    if (boundary === "pause") {await adapter.pause();}
    // The real keyup may go to the host menu/body, never back to this canvas.
    document.body.dispatchEvent(key("keyup"));
    expect(releases()).toHaveLength(1);
    window.dispatchEvent(new Event("blur"));
    expect(releases()).toHaveLength(1);
    if (boundary === "pause") {
      const presses = () => workers[0].messages.filter(m => m.type === "KEY" && m.pressed === true).length;
      const count = presses();
      canvas.dispatchEvent(key("keydown"));
      expect(presses()).toBe(count);
      await adapter.resume();
    }
    canvas.focus();
    canvas.dispatchEvent(key("keydown"));
    canvas.dispatchEvent(key("keyup"));
    expect(releases()).toHaveLength(2);
    await adapter.exit();
    const count = workers[0].messages.length;
    window.dispatchEvent(new Event("blur"));
    document.dispatchEvent(new Event("visibilitychange"));
    canvas.dispatchEvent(key("keydown"));
    expect(workers[0].messages).toHaveLength(count);
  });

  it("mounts cached project bytes, imports native saves, maps input and exports bounded files", async () => {
    installIsolatedBrowserGlobals();
    const workers: FakeWorker[] = [];
    Object.defineProperty(window, "Worker", {
      configurable: true,
      value: class extends FakeWorker {constructor(url: URL) {super(url); workers.push(this);}},
    });
    Object.defineProperty(HTMLCanvasElement.prototype, "transferControlToOffscreen", {
      configurable: true,
      value() {return { height: this.height, width: this.width };},
    });
    Object.defineProperty(window.navigator, "storage", {
      configurable: true, value: { getDirectory: async () => new MemoryDirectory() },
    });
    const animationFrames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      animationFrames.push(callback);
      return animationFrames.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
    const gamepad = { axes: [0.75, 0], buttons: [{ pressed: true, value: 1 }], connected: true, mapping: "standard" };
    let gamepads: Array<typeof gamepad | null> = [null, gamepad];
    Object.defineProperty(window.navigator, "getGamepads", { configurable: true, value: () => gamepads });
    mockProject();
    const target = document.createElement("div");
    document.body.append(target);
    const restore = Uint8Array.of(66, 83, 71, 83, 1, 0, 0, 0, 1, 0, 0, 0);

    const adapter = await mountButterscotch(config(), target, window, restore, () => undefined, () => undefined);
    const canvas = adapter.getCanvas();
    if (!canvas) {throw new Error("test canvas missing");}
    canvas.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, code: "ArrowUp" }));
    animationFrames.shift()?.(16);
    const snapshot = {axes: [0.75, 0], buttons: [1]};
    expect(workers[0]?.messages.at(-1)).toEqual({type: "GAMEPAD", gamepads: [null, snapshot]});
    // Discovering slot zero must not move the already active slot one.
    gamepads = [{...gamepad, axes: [-0.5, 0]}, gamepad];
    animationFrames.shift()?.(32);
    expect(workers[0]?.messages.at(-1)).toEqual({type: "GAMEPAD",
      gamepads: [{...snapshot, axes: [-0.5, 0]}, snapshot]});
    // A disconnected or unsupported controller must leave a hole, including after restore.
    for (const first of [null, {...gamepad, connected: false}, {...gamepad, mapping: ""}]) {
      gamepads = [first, gamepad];
      animationFrames.shift()?.(48);
      expect(workers[0]?.messages.at(-1)).toEqual({type: "GAMEPAD", gamepads: [null, snapshot]});
    }
    const checkpoint = await adapter.checkpoint();
    await expect(adapter.screenshot()).resolves.toEqual(expect.objectContaining({type: "image/png"}));

    expect(checkpoint).toEqual({
      bytes: Uint8Array.of(66, 83, 71, 83, 1, 0, 0, 0, 4, 0, 0, 0, 1, 2, 3, 4),
      format: "butterscotch-game-save-v1",
      screenshot: "UNCHANGED",
    });
    expect(workers[0]?.commands).not.toContain("RESTORE");
    expect(workers[0]?.messages.find(message => message.type === "START")).toMatchObject({
      restoreBytes: restore, gamepads: [null, snapshot],
    });
    expect(CoreAssetURLs).toHaveBeenCalled();
    expect(workers[0]?.messages).toContainEqual(expect.objectContaining({type: "START",
      moduleUrl: new URL("/runtime/retrom-runtime/v0.8.0/butterscotch.mjs", location.href).href,
      wasmUrl: "blob:assets/butterscotch/butterscotch.wasm"}));
    expect(workers[0]?.url.pathname).toBe("/runtime/retrom-runtime/v0.8.0/worker.mjs");
    expect(workers[0]?.messages).toContainEqual(expect.objectContaining({ keyCode: 38, pressed: true, type: "KEY" }));
    expect(workers[0]?.messages).toContainEqual(expect.objectContaining({ type: "GAMEPAD" }));
    expect(adapter.getCheckpointAvailability()).toMatchObject({ available: true, blocker: null });
    expect(document.activeElement).toBe(canvas);
    expect(Number.parseFloat(canvas.style.width)).toBeCloseTo(1_333.333, 2);
    expect(Number.parseFloat(canvas.style.height)).toBeCloseTo(1_000, 2);

    await adapter.exit();
    expect(workers[0]?.messages).toContainEqual({type: "GAMEPAD", gamepads: []});
    expect(workers[0]?.terminated).toBe(true);
    expect(assets.close).toHaveBeenCalled();
    expect(target.childElementCount).toBe(0);
  });

  it("reports a core-owned exit once and disables checkpointing", async () => {
    installIsolatedBrowserGlobals();
    const workers: FakeWorker[] = [];
    Object.defineProperty(window, "Worker", {
      configurable: true,
      value: class extends FakeWorker {constructor(url: URL) {super(url); workers.push(this);}},
    });
    Object.defineProperty(HTMLCanvasElement.prototype, "transferControlToOffscreen", {
      configurable: true, value: () => ({ height: 480, width: 640 }),
    });
    Object.defineProperty(window.navigator, "storage", {
      configurable: true, value: { getDirectory: async () => new MemoryDirectory() },
    });
    mockProject();
    const exits = vi.fn();
    const adapter = await mountButterscotch(
      config(), document.createElement("div"), window, null, () => undefined, exits,
    );
    const worker = workers[0];

    worker?.emit({ type: "runnerExit" });
    worker?.emit({ type: "runnerExit" });

    expect(exits).toHaveBeenCalledTimes(1);
    expect(adapter.getCheckpointAvailability()).toEqual({ available: false, blocker: "NOT_READY" });
    await expect(adapter.checkpoint()).rejects.toThrow("BUTTERSCOTCH_RUNTIME_INVALID_STATE");
    await adapter.exit();
  });

  it("reports missing files and export failures without VM resource blockers", async () => {
    installIsolatedBrowserGlobals();
    const workers: FakeWorker[] = [];
    Object.defineProperty(window, "Worker", {
      configurable: true,
      value: class extends FakeWorker {constructor(url: URL) {super(url, "NO_SAVE"); workers.push(this);}},
    });
    Object.defineProperty(HTMLCanvasElement.prototype, "transferControlToOffscreen", {
      configurable: true, value: () => ({ height: 480, width: 640 }),
    });
    Object.defineProperty(window.navigator, "storage", {
      configurable: true, value: { getDirectory: async () => new MemoryDirectory() },
    });
    mockProject();
    const adapter = await mountButterscotch(
      config(), document.createElement("div"), window, null, () => undefined, () => undefined,
    );

    expect(adapter.getCheckpointAvailability()).toMatchObject({ available: false, blocker: "NO_SAVE" });
    workers[0]?.emit({ available: false, status: "FAILED", type: "checkpointAvailability" });
    expect(adapter.getCheckpointAvailability()).toMatchObject({ available: false, blocker: "FAILED" });
    workers[0]?.emit({ available: true, revision: "new-save", status: "READY", type: "checkpointAvailability" });
    expect(adapter.getCheckpointAvailability()).toMatchObject({ available: true, blocker: null });
    await adapter.exit();
  });
});

class FakeWorker extends EventTarget {
  readonly messages: Array<Record<string, unknown>> = [];
  readonly commands: string[] = [];
  terminated = false;
  constructor(readonly url: URL, private readonly initialStatus = "READY") {super();}
  postMessage(message: Record<string, unknown>) {
    this.messages.push(message);
    if (message.type === "START") {
      queueMicrotask(() => {
        this.emit({ type: "runnerReady" });
        this.emit({ available: this.initialStatus === "READY", status: this.initialStatus, revision: "first-save", type: "checkpointAvailability" });
      });
      return;
    }
    if (message.type !== "HOST_COMMAND") {return;}
    const command = String(message.command);
    this.commands.push(command);
    const response: Record<string, unknown> = {
      command, ok: true, requestId: message.requestId, type: "HOST_RESPONSE",
    };
    if (command === "STATUS") {
      response.available = this.initialStatus === "READY";
      response.status = this.initialStatus;
      response.revision = "first-save";
    }
    if (command === "CHECKPOINT") {
      response.bytes = Uint8Array.of(66, 83, 71, 83, 1, 0, 0, 0, 4, 0, 0, 0, 1, 2, 3, 4);
    }
    if (command === "SCREENSHOT") {response.bytes = Uint8Array.of(137, 80, 78, 71);}
    queueMicrotask(() => this.emit(response));
  }
  terminate() {this.terminated = true;}
  emit(data: Record<string, unknown>) {this.dispatchEvent(new MessageEvent("message", { data }));}
}

class MemoryDirectory {
  private readonly directories = new Map<string, MemoryDirectory>();
  private readonly files = new Map<string, Uint8Array>();
  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    const found = this.directories.get(name);
    if (found) {return found;}
    if (!options?.create) {throw new DOMException("missing", "NotFoundError");}
    const value = new MemoryDirectory();
    this.directories.set(name, value);
    return value;
  }
  async getFileHandle(name: string, options?: { create?: boolean }) {
    if (!this.files.has(name) && !options?.create) {throw new DOMException("missing", "NotFoundError");}
    return {
      createWritable: async () => ({
        abort: async () => {this.files.delete(name);},
        close: async () => undefined,
        write: async (bytes: Uint8Array) => {this.files.set(name, new Uint8Array(bytes));},
      }),
      getFile: async () => new File([new Uint8Array(this.files.get(name) ?? [])], name),
    };
  }
  async removeEntry(name: string) {this.files.delete(name);}
}

function config(): ButterscotchParameters {
  return {
    sessionId: "launch-1",
    contentDigest: "c".repeat(64),
    projectIndexUrl: "https://content.example/index.json",
    runtimeBaseUrl: "/runtime/retrom-runtime/v0.8.0/",
  };
}

function mockProject() {
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith("index.json")) {
      return new Response(JSON.stringify({
        files: [{ path: "data.win", sizeBytes: 4, sha256: "a".repeat(64), mediaType: "application/octet-stream", url: "https://content.example/data.win" }],
        schemaVersion: 1,
      }));
    }
    return new Response(Uint8Array.of(1, 2, 3, 4));
  }));
}

function installIsolatedBrowserGlobals() {
  Object.defineProperty(window, "crossOriginIsolated", { configurable: true, value: true });
  Object.defineProperty(window, "SharedArrayBuffer", { configurable: true, value: globalThis.SharedArrayBuffer });
  vi.stubGlobal("ResizeObserver", class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    disconnect() {}
    observe(target: Element) {
      this.callback([{
        contentRect: { height: 1_000, width: 1_440 }, target,
      } as ResizeObserverEntry], this as unknown as ResizeObserver);
    }
    unobserve() {}
  });
}
