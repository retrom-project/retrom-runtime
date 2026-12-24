import {describe, expect, it, vi} from "vitest";
import {getEmulatorJsDrawViewport, retainEmulatorJsDisplayedFrame} from "./displayed-frame.js";

describe("EmulatorJS displayed frame retention", () => {
  it("retains the displayed WebGL frame through pause and leaves other realms and 2D capture unchanged", () => {
    const frame = document.createElement("iframe"); document.body.append(frame);
    const target = frame.contentWindow as Window & typeof globalThis;
    const original = vi.spyOn(target.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const parentContext = HTMLCanvasElement.prototype.getContext;
    const attributes = {alpha: false, antialias: false, preserveDrawingBuffer: false};
    const cleanup = retainEmulatorJsDisplayedFrame(target);
    const canvas = target.document.createElement("canvas");
    try {
      canvas.getContext("webgl2", attributes);
      expect(original).toHaveBeenLastCalledWith("webgl2", {...attributes, preserveDrawingBuffer: true});
      expect(attributes.preserveDrawingBuffer).toBe(false);
      canvas.getContext("2d", {alpha: false});
      expect(original).toHaveBeenLastCalledWith("2d", {alpha: false});
      expect(HTMLCanvasElement.prototype.getContext).toBe(parentContext);
      cleanup();
      canvas.getContext("webgl2", attributes);
      expect(original).toHaveBeenLastCalledWith("webgl2", attributes);
    } finally {cleanup(); original.mockRestore(); frame.remove();}
  });

  it("tracks the default-FBO drawArrays viewport while ignoring offscreen FBO passes and end-of-frame viewport resets", () => {
    const frame = document.createElement("iframe"); document.body.append(frame);
    const target = frame.contentWindow as Window & typeof globalThis;
    const fakeGl = {
      FRAMEBUFFER: 0x8d40,
      DRAW_FRAMEBUFFER: 0x8ca9,
      bindFramebuffer: vi.fn(),
      viewport: vi.fn(),
      drawArrays: vi.fn(),
      drawElements: vi.fn(),
    };
    const original = vi.spyOn(target.HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(fakeGl as unknown as RenderingContext);
    const cleanup = retainEmulatorJsDisplayedFrame(target);
    try {
      const canvas = target.document.createElement("canvas");
      canvas.width = 1280;
      canvas.height = 720;
      const gl = canvas.getContext("webgl2") as unknown as typeof fakeGl;

      // Pass 1: offscreen FBO render must not overwrite the displayed viewport.
      gl.bindFramebuffer(gl.FRAMEBUFFER, {id: 1});
      gl.viewport(0, 0, 256, 224);
      gl.drawArrays(5, 0, 4);
      expect(getEmulatorJsDrawViewport(canvas)).toBeNull();

      // Pass 2: default FBO main game quad render is recorded.
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(170, 0, 940, 720);
      gl.drawArrays(5, 0, 4);
      expect(getEmulatorJsDrawViewport(canvas)).toEqual({
        x: 170,
        y: 0,
        width: 940,
        height: 720,
        canvasWidth: 1280,
        canvasHeight: 720,
      });

      // RetroArch end-of-frame viewport reset without a draw must not clobber the active rect.
      gl.viewport(0, 0, 1280, 720);
      expect(getEmulatorJsDrawViewport(canvas)).toEqual({
        x: 170,
        y: 0,
        width: 940,
        height: 720,
        canvasWidth: 1280,
        canvasHeight: 720,
      });
    } finally {cleanup(); original.mockRestore(); frame.remove();}
  });

  it("skips preserveDrawingBuffer override and viewport tracking for canvases tagged as retrom stream proxies", () => {
    const frame = document.createElement("iframe"); document.body.append(frame);
    const target = frame.contentWindow as Window & typeof globalThis;
    const origDrawArrays = vi.fn();
    const proxyGl = {
      FRAMEBUFFER: 0x8d40,
      DRAW_FRAMEBUFFER: 0x8ca9,
      bindFramebuffer: vi.fn(),
      viewport: vi.fn(),
      drawArrays: origDrawArrays,
      drawElements: vi.fn(),
    };
    const original = vi.spyOn(target.HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(proxyGl as unknown as RenderingContext);
    const cleanup = retainEmulatorJsDisplayedFrame(target);
    try {
      const proxy = target.document.createElement("canvas");
      proxy.width = 512;
      proxy.height = 448;
      proxy.dataset.retromStreamProxy = "true";
      const attrs = {alpha: false, antialias: false, preserveDrawingBuffer: false};
      const gl = proxy.getContext("webgl2", attrs) as unknown as typeof proxyGl;

      expect(original).toHaveBeenLastCalledWith("webgl2", attrs);
      expect(gl.drawArrays).toBe(origDrawArrays);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, 512, 448);
      gl.drawArrays(5, 0, 4);
      expect(getEmulatorJsDrawViewport(proxy)).toBeNull();
    } finally {cleanup(); original.mockRestore(); frame.remove();}
  });
});
