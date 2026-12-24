import {describe, expect, it, vi} from "vitest";
import {getEmulatorJsDrawViewport, retainEmulatorJsDisplayedFrame} from "./displayed-frame.js";
import {
  createEmulatorJsStreamProxy,
  resolveEmulatorJsStreamPlan,
  shouldUseEmulatorJsPixelStreamProxy,
} from "./multiplayer-stream-proxy.js";

describe("resolveEmulatorJsStreamPlan", () => {
  it("extracts exact 2x chroma-aligned grid for NES Jackal rendered into 1280x720", () => {
    const plan = resolveEmulatorJsStreamPlan({
      core: "fceumm",
      videoMode: "pixel",
      srcW: 1280,
      srcH: 720,
      nativeW: 256,
      nativeH: 224,
      viewport: {x: 170, y: 0, width: 940, height: 720, canvasWidth: 1280, canvasHeight: 720},
    });
    expect(plan).toEqual({
      mode: "extract",
      rectX: 170,
      rectY: 0,
      rectW: 940,
      rectH: 720,
      dispW: 256,
      dispH: 224,
      scale: 2,
      dstW: 512,
      dstH: 448,
      displayAspect: 940 / 720,
      chromaAligned2x: true,
    });
  });

  it("orients rotated vertical arcade cores (fbneo 1941 384x224 -> 224x384 -> 448x768) and preserves 3:4 DAR", () => {
    const plan = resolveEmulatorJsStreamPlan({
      core: "fbneo",
      videoMode: "pixel",
      srcW: 1280,
      srcH: 720,
      nativeW: 384,
      nativeH: 224,
      viewport: {x: 370, y: 0, width: 540, height: 720, canvasWidth: 1280, canvasHeight: 720},
    });
    expect(plan).toEqual({
      mode: "extract",
      rectX: 370,
      rectY: 0,
      rectW: 540,
      rectH: 720,
      dispW: 224,
      dispH: 384,
      scale: 2,
      dstW: 448,
      dstH: 768,
      displayAspect: 540 / 720,
      chromaAligned2x: true,
    });
  });

  it("requires >= 2x active scale in sharp-bilinear mode and rejects sub-2x scales that degrade to bilinear", () => {
    const ok = resolveEmulatorJsStreamPlan({
      core: "fceumm",
      videoMode: "sharp-bilinear",
      srcW: 1280,
      srcH: 720,
      nativeW: 256,
      nativeH: 224,
      viewport: {x: 170, y: 0, width: 940, height: 720, canvasWidth: 1280, canvasHeight: 720},
    });
    expect(ok?.mode).toBe("extract");

    // 1941 vertical in 720p has vertical scale 720 / 384 = 1.875 (< 2) -> must pass through in sharp-bilinear.
    const sub2x = resolveEmulatorJsStreamPlan({
      core: "fbneo",
      videoMode: "sharp-bilinear",
      srcW: 1280,
      srcH: 720,
      nativeW: 384,
      nativeH: 224,
      viewport: {x: 370, y: 0, width: 540, height: 720, canvasWidth: 1280, canvasHeight: 720},
    });
    expect(sub2x).toEqual({
      mode: "passthrough",
      dstW: 1280,
      dstH: 720,
      displayAspect: null,
      chromaAligned2x: false,
    });
  });

  it("passes through for smooth/original/adaptive-sharpen modes, high-res 3D/FMV/vector cores, and out-of-bounds viewports", () => {
    expect(shouldUseEmulatorJsPixelStreamProxy("ppsspp")).toBe(false);
    expect(shouldUseEmulatorJsPixelStreamProxy("azahar")).toBe(false);
    expect(shouldUseEmulatorJsPixelStreamProxy("daphne")).toBe(false);
    expect(shouldUseEmulatorJsPixelStreamProxy("vecx")).toBe(false);
    expect(shouldUseEmulatorJsPixelStreamProxy("fceumm")).toBe(true);

    for (const videoMode of ["smooth", "original", "adaptive-sharpen"] as const) {
      const plan = resolveEmulatorJsStreamPlan({
        core: "fceumm",
        videoMode,
        srcW: 1280,
        srcH: 720,
        nativeW: 256,
        nativeH: 224,
        viewport: {x: 170, y: 0, width: 940, height: 720, canvasWidth: 1280, canvasHeight: 720},
      });
      expect(plan?.mode).toBe("passthrough");
      expect(plan?.chromaAligned2x).toBe(false);
    }

    // Clipped/negative top-left viewport (e.g. mobile oy = -1 -> y + height > srcH) must pass through.
    const clipped = resolveEmulatorJsStreamPlan({
      core: "fceumm",
      videoMode: "pixel",
      srcW: 390,
      srcH: 844,
      nativeW: 256,
      nativeH: 224,
      viewport: {x: 0, y: 500, width: 390, height: 345, canvasWidth: 390, canvasHeight: 844},
    });
    expect(clipped?.mode).toBe("passthrough");
  });

  it("converts WebGL bottom-left viewport Y to top-left texture coordinates", () => {
    const plan = resolveEmulatorJsStreamPlan({
      core: "mgba",
      videoMode: "pixel",
      srcW: 960,
      srcH: 720,
      nativeW: 240,
      nativeH: 160,
      viewport: {x: 0, y: 40, width: 960, height: 640, canvasWidth: 960, canvasHeight: 720},
    });
    expect(plan).toMatchObject({
      mode: "extract",
      rectX: 0,
      rectY: 40, // 720 - (40 + 640)
      rectW: 960,
      rectH: 640,
      dstW: 480,
      dstH: 320,
      chromaAligned2x: true,
    });
  });
});

function createMockProxyGl() {
  let nextId = 1;
  return {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    TEXTURE_2D: 0x0de1,
    TEXTURE0: 0x84c0,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    NEAREST: 0x2600,
    CLAMP_TO_EDGE: 0x812f,
    UNSIGNED_BYTE: 0x1401,
    RGBA: 0x1908,
    TRIANGLE_STRIP: 0x0005,
    createShader: vi.fn(() => ({id: nextId++})),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => true),
    deleteShader: vi.fn(),
    createProgram: vi.fn(() => ({id: nextId++})),
    attachShader: vi.fn(),
    linkProgram: vi.fn(),
    getProgramParameter: vi.fn(() => true),
    deleteProgram: vi.fn(),
    createBuffer: vi.fn(() => ({id: nextId++})),
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    deleteBuffer: vi.fn(),
    getAttribLocation: vi.fn((_p, name: string) => (name === "a_pos" ? 0 : 1)),
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    createTexture: vi.fn(() => ({id: nextId++})),
    activeTexture: vi.fn(),
    bindTexture: vi.fn(),
    texParameteri: vi.fn(),
    texImage2D: vi.fn(),
    texSubImage2D: vi.fn(),
    deleteTexture: vi.fn(),
    getUniformLocation: vi.fn((_p, name: string) => name),
    useProgram: vi.fn(),
    uniform1i: vi.fn(),
    uniform1f: vi.fn(),
    uniform2f: vi.fn(),
    uniform4f: vi.fn(),
    viewport: vi.fn(),
    drawArrays: vi.fn(),
    isContextLost: vi.fn(() => false),
  };
}

describe("createEmulatorJsStreamProxy", () => {
  it("deduplicates redraws via gameManager.getFrameNum and switches cleanly between extract and passthrough", () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const win = frame.contentWindow as Window & typeof globalThis;
    const emuGl = {
      FRAMEBUFFER: 0x8d40,
      bindFramebuffer: vi.fn(),
      viewport: vi.fn(),
      drawArrays: vi.fn(),
    };
    const proxyGl = createMockProxyGl();
    const rafQueue: FrameRequestCallback[] = [];
    win.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    win.cancelAnimationFrame = vi.fn();

    let createdCount = 0;
    const capturedAttrs: Array<{canvas: HTMLCanvasElement; kind: string; attrs: unknown}> = [];
    const origGetContext = win.HTMLCanvasElement.prototype.getContext;
    win.HTMLCanvasElement.prototype.getContext = vi.fn(function (this: HTMLCanvasElement, kind: string, attrs?: unknown) {
      if (kind === "webgl2" || kind === "webgl") {
        capturedAttrs.push({canvas: this, kind, attrs});
        createdCount += 1;
        return (createdCount === 1 ? emuGl : proxyGl) as unknown as RenderingContext;
      }
      return null;
    }) as unknown as typeof origGetContext;

    const cleanupFrame = retainEmulatorJsDisplayedFrame(win);
    try {
      const source = win.document.createElement("canvas");
      source.width = 1280;
      source.height = 720;
      const gl = source.getContext("webgl2") as unknown as typeof emuGl;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(170, 0, 940, 720);
      gl.drawArrays(5, 0, 4);

      const origCreateElement = win.document.createElement.bind(win.document);
      vi.spyOn(win.document, "createElement").mockImplementation(((tag: string) => {
        const el = origCreateElement(tag);
        if (tag === "canvas") {
          (el as HTMLCanvasElement & {captureStream?: () => MediaStream}).captureStream = vi.fn(() => ({}) as MediaStream);
        }
        return el;
      }) as typeof win.document.createElement);

      let frameNum = 10;
      let mode: "pixel" | "smooth" = "pixel";
      const proxy = createEmulatorJsStreamProxy(source, 60, {
        core: "fceumm",
        getInstance: () => ({
          gameManager: {
            getFrameNum: () => frameNum,
            getVideoDimensions: (d) => (d === "width" ? 256 : d === "height" ? 224 : 4 / 3),
          },
        }),
        getVideoMode: () => mode,
      });
      expect(proxy).not.toBeNull();
      expect(proxy!.canvas.dataset.retromStreamProxy).toBe("true");
      expect(capturedAttrs[1].attrs).toMatchObject({preserveDrawingBuffer: false});
      expect(getEmulatorJsDrawViewport(proxy!.canvas)).toBeNull();
      expect(proxy!.canvas.width).toBe(512);
      expect(proxy!.canvas.height).toBe(448);
      expect(proxy!.getVideoMetadata()).toEqual({displayAspect: 940 / 720, chromaAligned2x: true});
      expect(proxyGl.drawArrays).toHaveBeenCalledTimes(1);
      expect(proxyGl.texImage2D).toHaveBeenCalledTimes(1);
      expect(proxyGl.texSubImage2D).toHaveBeenCalledTimes(0);

      // Tick 1: frameNum=10 triggers first tracked paint using texSubImage2D (source dims unchanged);
      // Tick 2 with same frameNum=10 skips redraw!
      rafQueue.shift()!(16.67);
      expect(proxyGl.drawArrays).toHaveBeenCalledTimes(2);
      expect(proxyGl.texImage2D).toHaveBeenCalledTimes(1);
      expect(proxyGl.texSubImage2D).toHaveBeenCalledTimes(1);
      expect(proxyGl.texSubImage2D).toHaveBeenLastCalledWith(
        proxyGl.TEXTURE_2D, 0, 0, 0, proxyGl.RGBA, proxyGl.UNSIGNED_BYTE, source,
      );
      rafQueue.shift()!(23.61); // 144Hz duplicate tick with unchanged frameNum
      expect(proxyGl.drawArrays).toHaveBeenCalledTimes(2);

      // Frame advances -> redraws once via texSubImage2D.
      frameNum = 11;
      rafQueue.shift()!(33.34);
      expect(proxyGl.drawArrays).toHaveBeenCalledTimes(3);
      expect(proxyGl.texImage2D).toHaveBeenCalledTimes(1);
      expect(proxyGl.texSubImage2D).toHaveBeenCalledTimes(2);

      // Switching videoMode to smooth immediately switches proxy to passthrough 1280x720 even without frame advance;
      // source canvas dimensions are still 1280x720 so texture storage is reused via texSubImage2D.
      mode = "smooth";
      rafQueue.shift()!(40.0);
      expect(proxyGl.drawArrays).toHaveBeenCalledTimes(4);
      expect(proxyGl.texImage2D).toHaveBeenCalledTimes(1);
      expect(proxyGl.texSubImage2D).toHaveBeenCalledTimes(3);
      expect(proxy!.canvas.width).toBe(1280);
      expect(proxy!.canvas.height).toBe(720);
      expect(proxy!.getVideoMetadata()).toEqual({displayAspect: null, chromaAligned2x: false});

      // Resizing the source canvas reallocates texture storage via texImage2D once, then returns to texSubImage2D.
      source.width = 960;
      source.height = 540;
      frameNum = 12;
      rafQueue.shift()!(56.67);
      expect(proxyGl.texImage2D).toHaveBeenCalledTimes(2);
      expect(proxyGl.texSubImage2D).toHaveBeenCalledTimes(3);
      frameNum = 13;
      rafQueue.shift()!(73.34);
      expect(proxyGl.texImage2D).toHaveBeenCalledTimes(2);
      expect(proxyGl.texSubImage2D).toHaveBeenCalledTimes(4);

      // Context loss + restore invalidates texture storage and reallocates once via texImage2D,
      // even when a tick fires while lost and the game stays paused (frameNum unchanged) after restore.
      proxy!.canvas.dispatchEvent(new Event("webglcontextlost"));
      frameNum = 14;
      rafQueue.shift()!(82.0); // tick while context lost must not poison lastFrameNum/lastPlanSig
      expect(proxyGl.texImage2D).toHaveBeenCalledTimes(2);
      proxy!.canvas.dispatchEvent(new Event("webglcontextrestored"));
      rafQueue.shift()!(90.0); // same frameNum=14 still repaints and reallocates via texImage2D
      expect(proxyGl.texImage2D).toHaveBeenCalledTimes(3);
      expect(proxyGl.texSubImage2D).toHaveBeenCalledTimes(4);
      frameNum = 15;
      rafQueue.shift()!(106.67);
      expect(proxyGl.texImage2D).toHaveBeenCalledTimes(3);
      expect(proxyGl.texSubImage2D).toHaveBeenCalledTimes(5);

      // Transient texSubImage2D error resets cached texture dims AND does not advance lastFrameNum,
      // so the very next tick retries cleanly via texImage2D even when frameNum stays unchanged (paused).
      proxyGl.texSubImage2D.mockImplementationOnce(() => {
        throw new Error("transient upload failure");
      });
      frameNum = 16;
      rafQueue.shift()!(123.34);
      expect(proxyGl.texImage2D).toHaveBeenCalledTimes(3);
      expect(proxyGl.texSubImage2D).toHaveBeenCalledTimes(6);
      rafQueue.shift()!(140.0); // frameNum still 16 -> must retry immediately via texImage2D
      expect(proxyGl.texImage2D).toHaveBeenCalledTimes(4);
      expect(proxyGl.texSubImage2D).toHaveBeenCalledTimes(6);
      frameNum = 17;
      rafQueue.shift()!(156.67);
      expect(proxyGl.texImage2D).toHaveBeenCalledTimes(4);
      expect(proxyGl.texSubImage2D).toHaveBeenCalledTimes(7);

      proxy!.stop();
      expect(proxyGl.deleteProgram).toHaveBeenCalledTimes(1);
    } finally {
      cleanupFrame();
      win.HTMLCanvasElement.prototype.getContext = origGetContext;
      frame.remove();
    }
  });
});
