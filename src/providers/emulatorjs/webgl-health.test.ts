import {describe, expect, it, vi} from "vitest";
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
});
