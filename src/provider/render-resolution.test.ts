import {afterEach, describe, expect, it, vi} from "vitest";
import {
  computeCappedCanvasSize,
  computeEffectiveDevicePixelRatio,
  installCappedCanvasSizer,
  isRenderResolution,
  resolveRenderResolutionMode,
  standardRenderResolutions,
} from "./render-resolution.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("render resolution policy", () => {
  it("caps 4K 16:9 displays to exact preset dimensions without upscaling smaller viewports", () => {
    expect(computeCappedCanvasSize(1920, 1080, 2, "auto")).toEqual({width: 1920, height: 1080});
    expect(computeCappedCanvasSize(1920, 1080, 2, "720p")).toEqual({width: 1280, height: 720});
    expect(computeCappedCanvasSize(1920, 1080, 2, "1080p")).toEqual({width: 1920, height: 1080});
    expect(computeCappedCanvasSize(1920, 1080, 2, "1440p")).toEqual({width: 2560, height: 1440});
    expect(computeCappedCanvasSize(1920, 1080, 2, "native")).toEqual({width: 3840, height: 2160});
    expect(computeCappedCanvasSize(1920, 1080, 1.5, "auto")).toEqual({width: 1920, height: 1080});
    expect(computeCappedCanvasSize(1280, 720, 1, "1080p")).toEqual({width: 1280, height: 720});
    expect(computeCappedCanvasSize(1280, 720, 1, "native")).toEqual({width: 1280, height: 720});
    expect(computeCappedCanvasSize(1920, 1080, 1, "720p")).toEqual({width: 1280, height: 720});

    expect(computeEffectiveDevicePixelRatio(1920, 1080, 2, "auto")).toBe(1);
    expect(computeEffectiveDevicePixelRatio(1920, 1080, 2, "720p")).toBeCloseTo(2 / 3, 6);
    expect(computeEffectiveDevicePixelRatio(1920, 1080, 2, "1440p")).toBeCloseTo(4 / 3, 6);
    expect(computeEffectiveDevicePixelRatio(1920, 1080, 2, "native")).toBe(2);
    expect(computeEffectiveDevicePixelRatio(1280, 720, 1, "1080p")).toBe(1);
  });

  it("caps 5K native mode to 4K and guards extreme aspect ratios with the max edge ceiling", () => {
    expect(computeCappedCanvasSize(2560, 1440, 2, "native")).toEqual({width: 3840, height: 2160});
    expect(computeCappedCanvasSize(10000, 100, 1, "auto")).toEqual({width: 4096, height: 40});
  });

  it("matches truncated css*effectiveDpr across 16:10, 4:3, portrait, and near-integer DPR boundaries", () => {
    const cases: Array<[number, number, number, "auto" | "720p" | "1080p" | "1440p" | "native"]> = [
      [1440, 900, 2, "auto"],
      [1440, 900, 2, "720p"],
      [1280, 720, 1.1, "720p"],
      [800, 450, 1.75, "720p"],
      [1080, 2340, 1, "auto"],
      [800, 600, 2, "auto"],
    ];
    for (const [cssWidth, cssHeight, dpr, mode] of cases) {
      const size = computeCappedCanvasSize(cssWidth, cssHeight, dpr, mode);
      const effectiveDpr = computeEffectiveDevicePixelRatio(cssWidth, cssHeight, dpr, mode);
      expect(Math.floor(cssWidth * effectiveDpr)).toBe(size.width);
      expect(Math.floor(cssHeight * effectiveDpr)).toBe(size.height);
    }

    const macbookAuto = computeCappedCanvasSize(1440, 900, 2, "auto");
    expect(macbookAuto).toEqual({width: 1821, height: 1138});
    expect(macbookAuto.width / macbookAuto.height).toBeCloseTo(1440 / 900, 2);
    expect(computeCappedCanvasSize(1280, 720, 1.1, "720p")).toEqual({width: 1280, height: 720});
    expect(computeCappedCanvasSize(800, 450, 1.75, "720p")).toEqual({width: 1280, height: 720});
    expect(computeCappedCanvasSize(800, 600, 2, "auto")).toEqual({width: 1600, height: 1200});
  });

  it("sanitizes invalid viewport dimensions and DPR values", () => {
    expect(computeCappedCanvasSize(0, -10, Number.NaN, "auto")).toEqual({width: 1, height: 1});
    expect(computeCappedCanvasSize(1280, 720, 0, "auto")).toEqual({width: 1280, height: 720});
  });

  it("resolves preferred modes against declared capabilities with safe fallbacks", () => {
    expect(isRenderResolution("auto")).toBe(true);
    expect(isRenderResolution("4k")).toBe(false);
    expect(resolveRenderResolutionMode(standardRenderResolutions, "720p")).toBe("720p");
    expect(resolveRenderResolutionMode(["720p", "1080p"], "native")).toBe("720p");
    expect(resolveRenderResolutionMode(["720p", "auto"], undefined)).toBe("auto");
  });

  it("skips redundant resize events on unchanged backing sizes and defers destructive resizes while paused", () => {
    let width = 1920;
    let height = 1080;
    let dpr = 1;
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => width);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => height);
    vi.spyOn(window, "devicePixelRatio", "get").mockImplementation(() => dpr);

    const surface = document.createElement("div");
    const canvas = document.createElement("canvas");
    const resizeEvents: number[] = [];
    const onResize = () => {resizeEvents.push(window.devicePixelRatio);};
    window.addEventListener("resize", onResize);
    const sizer = installCappedCanvasSizer(window, surface, canvas, "auto");
    try {
      expect([canvas.width, canvas.height]).toEqual([1920, 1080]);
      // On 1080p DPR=1, switching auto -> 1080p -> native keeps 1920x1080 and must not notify core.
      sizer.setResolution("1080p");
      sizer.setResolution("native");
      expect(resizeEvents).toEqual([]);

      // While paused, switching resolution preserves the canvas buffer until resume.
      dpr = 2;
      sizer.setPaused(true);
      sizer.setResolution("720p");
      expect([canvas.width, canvas.height]).toEqual([1920, 1080]);
      expect(resizeEvents).toEqual([]);

      // Resuming applies the pending 720p cap and notifies the core once.
      sizer.setPaused(false);
      expect([canvas.width, canvas.height]).toEqual([1280, 720]);
      expect(resizeEvents).toHaveLength(1);
      expect(resizeEvents[0]).toBeCloseTo(2 / 3, 6);

      // Switching away and back while paused results in no-op on resume.
      sizer.setPaused(true);
      sizer.setResolution("native");
      sizer.setResolution("720p");
      sizer.setPaused(false);
      expect([canvas.width, canvas.height]).toEqual([1280, 720]);
      expect(resizeEvents).toHaveLength(1);
    } finally {
      sizer.cleanup();
      window.removeEventListener("resize", onResize);
    }
    expect(window.devicePixelRatio).toBe(2);
    width = 0; height = 0;
  });
});
