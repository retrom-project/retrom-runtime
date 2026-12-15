import "../../../tests/emulatorjs-content-fixture.js";
import {describe, expect, it, vi} from "vitest";
import {launchEnvelope} from "../../../tests/emulatorjs-provider-fixtures.js";
import {hostFixture} from "../../../tests/provider-adapter-fixture.js";
import {installFlycastCompatibility} from "./flycast.js";
import {createEmulatorJsPlayer} from "./provider-runtime.js";
import {installEmulatorJsWebGLHealth} from "./webgl-health.js";

function withFrame(run: (target: Window & typeof globalThis) => Promise<void> | void) {
  return async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    try {await run(frame.contentWindow as Window & typeof globalThis);} finally {frame.remove();}
  };
}

describe("EmulatorJS WebGL health observer", () => {
  it("fails fast on fatal RetroArch/Emscripten WebGL native logs and ignores normal notices", withFrame(target => {
    const onFailure = vi.fn();
    const health = installEmulatorJsWebGLHealth(target, onFailure);
    try {
      health.observeNativeLine("[INFO] [EMSCRIPTEN/WebGL] Dimensions: 400x480.");
      expect(onFailure).not.toHaveBeenCalled();

      health.observeNativeLine("[ERROR] [EMSCRIPTEN/WebGL] Failed to initialize webgl.");
      expect(onFailure).toHaveBeenCalledOnce();
      expect(onFailure.mock.calls[0]?.[0]).toMatchObject({
        code: "PLAYER_WEBGL_UNAVAILABLE", category: "CORE",
        diagnostics: ["[ERROR] [EMSCRIPTEN/WebGL] Failed to initialize webgl."],
      });

      // Only reports once.
      health.observeNativeLine('[ERROR] Fatal error received in: "video_driver_init_internal()"');
      expect(onFailure).toHaveBeenCalledOnce();
    } finally {health.cleanup();}
  }));

  it("ignores detached probe canvases and allows synchronous webgl2-to-webgl fallback", withFrame(async target => {
    const fakeWebGL1 = {} as unknown as WebGLRenderingContext;
    const original = vi.spyOn(target.HTMLCanvasElement.prototype, "getContext")
      .mockImplementation((kind: string) => (kind === "webgl" ? fakeWebGL1 : null) as RenderingContext | null);
    const onFailure = vi.fn();
    const health = installEmulatorJsWebGLHealth(target, onFailure);
    try {
      const detached = target.document.createElement("canvas");
      expect(detached.getContext("webgl2")).toBeNull();

      const connected = target.document.createElement("canvas");
      target.document.body.append(connected);
      expect(connected.getContext("2d")).toBeNull();
      expect(connected.getContext("webgl2")).toBeNull();
      expect(connected.getContext("webgl")).toBe(fakeWebGL1);

      await Promise.resolve();
      expect(onFailure).not.toHaveBeenCalled();
    } finally {health.cleanup(); original.mockRestore();}
  }));

  it("fails immediately when a connected canvas gets null for WebGL and attaches statusMessage", withFrame(async target => {
    const original = vi.spyOn(target.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const onFailure = vi.fn();
    const health = installEmulatorJsWebGLHealth(target, onFailure);
    try {
      const canvas = target.document.createElement("canvas");
      target.document.body.append(canvas);
      const err = new Event("webglcontextcreationerror", {cancelable: true});
      Object.defineProperty(err, "statusMessage", {value: "Could not create a WebGL context, VENDOR = 0x8086"});
      canvas.dispatchEvent(err);
      expect(canvas.getContext("webgl2")).toBeNull();
      await Promise.resolve();
      expect(onFailure).toHaveBeenCalledOnce();
      expect(onFailure.mock.calls[0]?.[0]).toMatchObject({
        code: "PLAYER_WEBGL_UNAVAILABLE", category: "CORE",
        diagnostics: ["WebGL2 context unavailable: Could not create a WebGL context, VENDOR = 0x8086"],
      });
    } finally {health.cleanup(); original.mockRestore();}
  }));

  it("reports runtime webglcontextlost on connected canvases and stops reporting after disarm or cleanup", withFrame(target => {
    const onFailure = vi.fn();
    const health = installEmulatorJsWebGLHealth(target, onFailure);
    try {
      const detached = target.document.createElement("canvas");
      detached.dispatchEvent(new Event("webglcontextlost", {cancelable: true}));
      expect(onFailure).not.toHaveBeenCalled();

      const connected = target.document.createElement("canvas");
      target.document.body.append(connected);
      connected.dispatchEvent(new Event("webglcontextlost", {cancelable: true}));
      expect(onFailure).toHaveBeenCalledOnce();
      expect(onFailure.mock.calls[0]?.[0]).toMatchObject({
        code: "PLAYER_WEBGL_CONTEXT_LOST", category: "CORE", diagnostics: ["WebGL context lost."],
      });
    } finally {health.cleanup();}

    const afterDisarm = vi.fn();
    const originalGetContext = target.HTMLCanvasElement.prototype.getContext;
    const second = installEmulatorJsWebGLHealth(target, afterDisarm);
    try {
      const canvas = target.document.createElement("canvas");
      target.document.body.append(canvas);
      second.disarm();
      canvas.dispatchEvent(new Event("webglcontextlost", {cancelable: true}));
      expect(afterDisarm).not.toHaveBeenCalled();
    } finally {second.cleanup();}
    expect(target.HTMLCanvasElement.prototype.getContext).toBe(originalGetContext);
  }));

  it("fails fast with PLAYER_WEBGL_UNAVAILABLE when EmulatorJS preflight rejects startup via startGameError", withFrame(target => {
    type FakeFrontend = {prototype: {
      supportsWebgl2?: boolean;
      getCore?: () => string;
      requiresWebGL2?: (core: string) => boolean;
      localization?: (key: string) => string;
      startGameError: (message: string) => void;
    }};
    const originalGetContext = vi.spyOn(target.HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, kind: string) {
      if (kind === "webgl2") {
        const err = new Event("webglcontextcreationerror", {cancelable: true});
        Object.defineProperty(err, "statusMessage", {value: "WebGL2 blocked by domain cooldown"});
        this.dispatchEvent(err);
      }
      return null;
    });
    const onFailure = vi.fn();
    const health = installEmulatorJsWebGLHealth(target, onFailure);
    try {
      const originalStartError = vi.fn();
      const Frontend: FakeFrontend = {prototype: {
        requiresWebGL2: core => core === "azahar",
        localization: key => (key === "Outdated graphics driver" ? "图形驱动程序过时" : key),
        startGameError: originalStartError,
      }};
      Reflect.set(target, "EmulatorJS", Frontend);
      // Mirror emulator.js:274 detached probe + emulator.js:537-538 localized startGameError.
      const supportsWebgl2 = Boolean(target.document.createElement("canvas").getContext("webgl2"));
      const instance = Object.create(Frontend.prototype) as FakeFrontend["prototype"];
      instance.supportsWebgl2 = supportsWebgl2;
      instance.getCore = () => "azahar";
      instance.startGameError(instance.localization!("Outdated graphics driver"));
      expect(originalStartError).toHaveBeenCalledWith("图形驱动程序过时");
      expect(onFailure).toHaveBeenCalledOnce();
      expect(onFailure.mock.calls[0]?.[0]).toMatchObject({
        code: "PLAYER_WEBGL_UNAVAILABLE", category: "CORE",
        diagnostics: expect.arrayContaining([expect.stringContaining("WebGL2 blocked by domain cooldown")]),
      });
      health.cleanup();
      expect(Frontend.prototype.startGameError).toBe(originalStartError);
    } finally {health.cleanup(); originalGetContext.mockRestore(); Reflect.deleteProperty(target, "EmulatorJS");}
  }));

  it("composes cleanly with Flycast EmulatorJS compatibility and fails fast on non-WebGL startGameError", withFrame(target => {
    const cleanupFlycast = installFlycastCompatibility(target);
    const onFailure = vi.fn();
    const health = installEmulatorJsWebGLHealth(target, onFailure);
    try {
      const originalRequires = vi.fn<(core: string) => boolean>(() => false);
      const originalStartError = vi.fn();
      const Frontend = {prototype: {
        supportsWebgl2: false,
        getCore: () => "flycast",
        requiresWebGL2: originalRequires,
        startGameError: originalStartError,
      }};
      Reflect.set(target, "EmulatorJS", Frontend);
      const instance = Object.create(Frontend.prototype) as typeof Frontend["prototype"];
      expect(instance.requiresWebGL2("flycast")).toBe(true);
      instance.startGameError("Outdated graphics driver");
      expect(onFailure).toHaveBeenCalledOnce();
      expect(onFailure.mock.calls[0]?.[0]).toMatchObject({code: "PLAYER_WEBGL_UNAVAILABLE", category: "CORE"});
      health.cleanup();
      cleanupFlycast();
      expect(Frontend.prototype.requiresWebGL2).toBe(originalRequires);
      expect(Frontend.prototype.startGameError).toBe(originalStartError);
    } finally {health.cleanup(); cleanupFlycast(); Reflect.deleteProperty(target, "EmulatorJS");}

    const onOtherFailure = vi.fn();
    const second = installEmulatorJsWebGLHealth(target, onOtherFailure);
    try {
      const Frontend = {prototype: {supportsWebgl2: true, startGameError: vi.fn()}};
      Reflect.set(target, "EmulatorJS", Frontend);
      const instance = Object.create(Frontend.prototype) as typeof Frontend["prototype"];
      instance.startGameError("Failed to start game");
      expect(onOtherFailure).toHaveBeenCalledOnce();
      expect(onOtherFailure.mock.calls[0]?.[0]).toMatchObject({
        code: "PLAYER_RUNTIME_FAILED", category: "CORE", diagnostics: ["Failed to start game"],
      });
    } finally {second.cleanup(); Reflect.deleteProperty(target, "EmulatorJS");}
  }));

  it("fails EmulatorJS player startup immediately when preflight calls startGameError for a WebGL2 core", withFrame(async target => {
    const runtimeWindow = target as Window & typeof globalThis & Record<string, unknown>;
    const frame = target.frameElement as HTMLIFrameElement;
    const original = vi.spyOn(runtimeWindow.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const events: unknown[] = [];
    const player = await createEmulatorJsPlayer(launchEnvelope(), hostFixture({
      mountFrame: async () => ({contentWindow: runtimeWindow, element: frame, origin: location.origin}),
    }), {
      "assets/4.2.3/data/cores/fceumm-wasm.data": {
        sha256: "8c449fd5c36646fb0769423ed6ffa9efbdfc21fbfdc9bac7952b559d34d5b493", sizeBytes: 1054015,
      },
    });
    player.subscribe(event => events.push(event));
    try {
      const mounting = player.mount(document.createElement("div"));
      await vi.waitFor(() => expect(runtimeWindow.document.querySelector("script[data-retrom-loader]")).not.toBeNull());
      const startGameError = vi.fn();
      class FakeEmulatorJS {
        supportsWebgl2 = Boolean(runtimeWindow.document.createElement("canvas").getContext("webgl2"));
        getCore() {return "azahar";}
        requiresWebGL2(core: string) {return core === "azahar";}
        localization(key: string) {return key === "Outdated graphics driver" ? "图形驱动程序过时" : key;}
        startGameError(message: string) {startGameError(message);}
      }
      runtimeWindow.EmulatorJS = FakeEmulatorJS;
      const instance = new FakeEmulatorJS();
      instance.startGameError(instance.localization("Outdated graphics driver"));
      await expect(mounting).rejects.toMatchObject({code: "PLAYER_WEBGL_UNAVAILABLE"});
      expect(startGameError).toHaveBeenCalledWith("图形驱动程序过时");
      expect(events).toContainEqual(expect.objectContaining({
        type: "FATAL_ERROR",
        failure: expect.objectContaining({code: "PLAYER_WEBGL_UNAVAILABLE", category: "CORE", phase: "STARTUP"}),
      }));
    } finally {await player.exit(); original.mockRestore();}
  }));
});
