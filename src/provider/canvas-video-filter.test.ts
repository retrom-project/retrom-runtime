// @vitest-environment jsdom
import {afterEach, describe, expect, it, vi} from "vitest";
import {CanvasVideoFilterController, supportsCanvasVideoFilter} from "./canvas-video-filter.js";

function createMockWebGl2() {
  const loseContext = vi.fn();
  const drawArrays = vi.fn();
  const texImage2D = vi.fn();
  const useProgram = vi.fn();
  const uniform2f = vi.fn();
  const deleteProgram = vi.fn();
  const deleteTexture = vi.fn();
  let programId = 0;
  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    TEXTURE_2D: 0x0de1,
    TEXTURE0: 0x84c0,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    CLAMP_TO_EDGE: 0x812f,
    LINEAR: 0x2601,
    UNPACK_ALIGNMENT: 0x0cf5,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    TRIANGLES: 0x0004,
    createTexture: vi.fn(() => ({id: "tex"})),
    bindTexture: vi.fn(),
    texParameteri: vi.fn(),
    pixelStorei: vi.fn(),
    createShader: vi.fn((type: number) => ({type})),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => true),
    deleteShader: vi.fn(),
    createProgram: vi.fn(() => ({id: ++programId})),
    attachShader: vi.fn(),
    linkProgram: vi.fn(),
    getProgramParameter: vi.fn(() => true),
    getUniformLocation: vi.fn((_prog: unknown, name: string) => ({name})),
    viewport: vi.fn(),
    activeTexture: vi.fn(),
    texImage2D,
    useProgram,
    uniform1i: vi.fn(),
    uniform2f,
    drawArrays,
    deleteProgram,
    deleteTexture,
    getExtension: vi.fn((name: string) => name === "WEBGL_lose_context" ? {loseContext} : null),
  };
  return {gl, loseContext, drawArrays, texImage2D, useProgram, uniform2f, deleteProgram, deleteTexture};
}

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("CanvasVideoFilterController", () => {
  it("uses zero overlay in original/pixel modes and falls back to CSS when WebGL2 is unavailable", () => {
    const parent = document.createElement("div");
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 144;
    parent.append(canvas);
    document.body.append(parent);

    const controller = new CanvasVideoFilterController();
    controller.apply(canvas, "pixel", true);
    expect(controller.isWebGlActive).toBe(false);
    expect(canvas.style.getPropertyValue("image-rendering")).toBe("pixelated");
    expect(parent.querySelector("canvas[data-retrom-video-filter]")).toBeNull();

    // jsdom returns null for getContext("webgl2"); controller degrades cleanly.
    controller.apply(canvas, "sharp-bilinear", true);
    expect(controller.isWebGlActive).toBe(false);
    expect(canvas.style.getPropertyValue("image-rendering")).toBe("auto");
    expect(parent.querySelector("canvas[data-retrom-video-filter]")).toBeNull();
    controller.dispose();
  });

  it("mounts WebGL2 overlay across sharp-bilinear, adaptive-sharpen, and smooth, and disposes cleanly", () => {
    const mock = createMockWebGl2();
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, kind: string) {
      if (kind === "webgl2" && this.hasAttribute("data-retrom-video-filter")) {
        return mock.gl as unknown as WebGL2RenderingContext;
      }
      return origGetContext.call(this, kind as never);
    });
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);

    const parent = document.createElement("div");
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 224;
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
      left: 20, top: 10, width: 512, height: 448, right: 532, bottom: 458, x: 20, y: 10, toJSON: () => ({}),
    });
    vi.spyOn(parent, "getBoundingClientRect").mockReturnValue({
      left: 0, top: 0, width: 600, height: 500, right: 600, bottom: 500, x: 0, y: 0, toJSON: () => ({}),
    });
    parent.append(canvas);
    document.body.append(parent);

    const controller = new CanvasVideoFilterController();
    controller.apply(canvas, "sharp-bilinear", true);
    expect(controller.isWebGlActive).toBe(true);
    const overlay = parent.querySelector<HTMLCanvasElement>("canvas[data-retrom-video-filter]")!;
    expect(overlay).not.toBeNull();
    expect(overlay.dataset.retromVideoFilter).toBe("sharp-bilinear");
    expect(overlay.style.getPropertyValue("pointer-events")).toBe("none");
    expect(mock.drawArrays).toHaveBeenCalledTimes(1);
    expect(mock.texImage2D).toHaveBeenCalledWith(
      mock.gl.TEXTURE_2D, 0, mock.gl.RGBA, mock.gl.RGBA, mock.gl.UNSIGNED_BYTE, canvas,
    );

    controller.apply(canvas, "adaptive-sharpen", true);
    expect(overlay.dataset.retromVideoFilter).toBe("adaptive-sharpen");
    controller.apply(canvas, "smooth", true);
    expect(overlay.dataset.retromVideoFilter).toBe("smooth");
    expect(mock.drawArrays).toHaveBeenCalledTimes(3);

    // WebGL context loss tears down cleanly without throwing.
    overlay.dispatchEvent(new Event("webglcontextlost"));
    expect(controller.isWebGlActive).toBe(false);
    expect(parent.querySelector("canvas[data-retrom-video-filter]")).toBeNull();
    expect(mock.loseContext).toHaveBeenCalledOnce();

    // Switching back to pixel keeps overlay unmounted.
    controller.apply(canvas, "sharp-bilinear", true);
    expect(controller.isWebGlActive).toBe(true);
    controller.apply(canvas, "pixel", true);
    expect(controller.isWebGlActive).toBe(false);
    expect(canvas.style.getPropertyValue("image-rendering")).toBe("pixelated");
    controller.dispose();
  });

  it("gates WebGL overlay support away from isolated and non-preserved WebGL cores", () => {
    expect(supportsCanvasVideoFilter("wasm4", "SAME_ORIGIN_BLANK")).toBe(true);
    expect(supportsCanvasVideoFilter("kirikiri2-kag", "SAME_ORIGIN_BLANK")).toBe(true);
    expect(supportsCanvasVideoFilter("nexas", "SAME_ORIGIN_BLANK")).toBe(true);
    expect(supportsCanvasVideoFilter("play-ps2", "SAME_ORIGIN_BLANK")).toBe(false);
    expect(supportsCanvasVideoFilter("qlie", "SAME_ORIGIN_BLANK")).toBe(false);
    expect(supportsCanvasVideoFilter("n2system", "SAME_ORIGIN_BLANK")).toBe(false);
    expect(supportsCanvasVideoFilter("majiro", "SAME_ORIGIN_BLANK")).toBe(false);
    expect(supportsCanvasVideoFilter("rpgmaker-mv", "ISOLATED_ORIGIN_RESOURCE")).toBe(false);
  });
});
