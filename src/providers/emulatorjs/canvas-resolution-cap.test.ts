import {afterEach, describe, expect, it} from "vitest";
import {
  capCanvasDrawingBuffer,
  emulatorJsCanvasResolutionCap,
  emulatorJsHighResCanvasCap,
  emulatorJsRetroCanvasCap,
  installEmulatorJsCanvasResolutionCap,
} from "./canvas-resolution-cap.js";

type CapturedCallback = (entries: ResizeObserverEntry[], observer: ResizeObserver) => void;

function createMockRealm(initialDpr: number) {
  let currentDpr = initialDpr;
  const callbacks: CapturedCallback[] = [];
  class MockResizeObserver implements ResizeObserver {
    constructor(callback: ResizeObserverCallback) {callbacks.push(callback);}
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  const realm = {
    HTMLCanvasElement,
    ResizeObserver: MockResizeObserver,
  } as unknown as Window & typeof globalThis;
  Object.defineProperty(realm, "devicePixelRatio", {
    configurable: true,
    enumerable: true,
    get: () => currentDpr,
  });
  return {
    realm,
    setDpr(next: number) {currentDpr = next;},
    fire(entries: ResizeObserverEntry[]) {
      const callback = callbacks.at(-1);
      if (!callback) {throw new Error("missing ResizeObserver callback");}
      callback(entries, {} as ResizeObserver);
    },
  };
}

function makeEntry(
  target: Element,
  cssWidth: number,
  cssHeight: number,
  devicePixels?: {inlineSize: number; blockSize: number},
): ResizeObserverEntry {
  return {
    target,
    contentRect: {width: cssWidth, height: cssHeight} as DOMRectReadOnly,
    borderBoxSize: [],
    contentBoxSize: [],
    devicePixelContentBoxSize: devicePixels ? [devicePixels] : (undefined as unknown as readonly ResizeObserverSize[]),
  };
}

afterEach(() => {document.body.replaceChildren();});

describe("EmulatorJS two-tier canvas drawing-buffer resolution cap", () => {
  it("selects 1920x1080 for high-res 3D cores and 1280x720 for 2D/retro cores", () => {
    for (const core of [
      "azahar", "flycast", "flycast-naomi", "flycast-naomi2", "flycast-atomiswave",
      "supermodel", "mednafen_psx_hw", "mednafen-psx-hw",
      "mupen64plus_next", "mupen64plus-next", "parallel_n64", "parallel-n64", "ppsspp",
    ]) {
      expect(emulatorJsCanvasResolutionCap(core), core).toEqual(emulatorJsHighResCanvasCap);
    }
    for (const core of [
      "puae", "yabause", "pcsx_rearmed", "desmume", "desmume2015", "fbneo",
      "snes9x", "mgba", "opera", "same_cdi", "mednafen_pce", "mednafen_pcfx",
      "neocd", "genesis_plus_gx", "genesis_plus_gx_cd", "daphne", "dosbox_pure", undefined,
    ]) {
      expect(emulatorJsCanvasResolutionCap(core), String(core)).toEqual(emulatorJsRetroCanvasCap);
    }
  });

  it("caps retro cores at 1280x720 (portrait 720x1280), aligns odd sizes to even, and leaves even <=720p untouched", () => {
    const k4Dpr1 = capCanvasDrawingBuffer(3840, 1916, 1, 3840, 1916, emulatorJsRetroCanvasCap)!;
    expect(k4Dpr1).toEqual({width: 1280, height: 638, dpr: 638 / 1916, capped: true});
    expect(Math.abs(Math.round(3840 * k4Dpr1.dpr) - 1280)).toBeLessThanOrEqual(2);
    expect(Math.round(1916 * k4Dpr1.dpr)).toBe(638);

    const k4Dpr2 = capCanvasDrawingBuffer(1920, 958, 2, 3840, 1916, emulatorJsRetroCanvasCap)!;
    expect(k4Dpr2).toEqual({width: 1280, height: 638, dpr: 638 / 958, capped: true});

    expect(capCanvasDrawingBuffer(2560, 1440, 1.5, 3840, 2160, emulatorJsRetroCanvasCap))
      .toEqual({width: 1280, height: 720, dpr: 0.5, capped: true});
    expect(capCanvasDrawingBuffer(3840, 2160, 1, 3840, 2160, emulatorJsRetroCanvasCap))
      .toEqual({width: 1280, height: 720, dpr: 1280 / 3840, capped: true});
    expect(capCanvasDrawingBuffer(1920, 1080, 1, 1920, 1080, emulatorJsRetroCanvasCap))
      .toEqual({width: 1280, height: 720, dpr: 1280 / 1920, capped: true});
    expect(capCanvasDrawingBuffer(1280, 720, 1, 1280, 720, emulatorJsRetroCanvasCap))
      .toEqual({width: 1280, height: 720, dpr: 1, capped: false});
    expect(capCanvasDrawingBuffer(800, 600, 1, 800, 600, emulatorJsRetroCanvasCap))
      .toEqual({width: 800, height: 600, dpr: 1, capped: false});
    expect(capCanvasDrawingBuffer(759, 720, 1, 759, 720, emulatorJsRetroCanvasCap))
      .toEqual({width: 758, height: 720, dpr: 758 / 759, capped: true});

    const portrait = capCanvasDrawingBuffer(390, 844, 3, 1170, 2532, emulatorJsRetroCanvasCap)!;
    expect(portrait.capped).toBe(true);
    expect(portrait.width).toBe(592);
    expect(portrait.height).toBe(1280);
    expect(Math.abs(Math.round(390 * portrait.dpr) - portrait.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(Math.round(844 * portrait.dpr) - portrait.height)).toBeLessThanOrEqual(1);

    expect(capCanvasDrawingBuffer(0, 0, 1, 0, 0)).toBeNull();
  });

  it("caps high-res 3D cores at 1920x1080 (portrait 1080x1920) while keeping <=1080p untouched", () => {
    expect(capCanvasDrawingBuffer(3840, 1916, 1, 3840, 1916, emulatorJsHighResCanvasCap))
      .toEqual({width: 1920, height: 958, dpr: 0.5, capped: true});
    expect(capCanvasDrawingBuffer(1920, 958, 2, 3840, 1916, emulatorJsHighResCanvasCap))
      .toEqual({width: 1920, height: 958, dpr: 1, capped: true});
    expect(capCanvasDrawingBuffer(2560, 1440, 1.5, 3840, 2160, emulatorJsHighResCanvasCap))
      .toEqual({width: 1920, height: 1080, dpr: 0.75, capped: true});
    expect(capCanvasDrawingBuffer(1280, 720, 2, 2560, 1440, emulatorJsHighResCanvasCap))
      .toEqual({width: 1920, height: 1080, dpr: 1.5, capped: true});
    expect(capCanvasDrawingBuffer(1920, 1080, 1, 1920, 1080, emulatorJsHighResCanvasCap))
      .toEqual({width: 1920, height: 1080, dpr: 1, capped: false});

    const portrait = capCanvasDrawingBuffer(390, 844, 3, 1170, 2532, emulatorJsHighResCanvasCap)!;
    expect(portrait.capped).toBe(true);
    expect(portrait.width).toBe(888);
    expect(portrait.height).toBe(1920);
  });

  it("caps RetroArch RPE.observer canvas size & effective DPR across 4K DPR=1, DPR=2, DPR=1.5, resize, and fallback", () => {
    const mock = createMockRealm(1);
    const cleanup = installEmulatorJsCanvasResolutionCap(mock.realm, emulatorJsCanvasResolutionCap("puae"));
    const canvas = document.createElement("canvas");
    const observed: Array<{width: number; height: number; dpr: number}> = [];

    // Mirrors RetroArch library_platform_emscripten.js RPE.observer logic.
    const observer = new mock.realm.ResizeObserver((entries) => {
      const entry = entries.find((item) => item.target === canvas);
      if (!entry) {return;}
      const width = entry.devicePixelContentBoxSize
        ? entry.devicePixelContentBoxSize[0]!.inlineSize
        : Math.round(entry.contentRect.width * mock.realm.devicePixelRatio);
      const height = entry.devicePixelContentBoxSize
        ? entry.devicePixelContentBoxSize[0]!.blockSize
        : Math.round(entry.contentRect.height * mock.realm.devicePixelRatio);
      observed.push({width, height, dpr: mock.realm.devicePixelRatio});
    });
    observer.observe(canvas);

    // 1. 4K DPR=1 (3840x1916 -> 1280x638 even-aligned, effective DPR=638/1916)
    mock.fire([makeEntry(canvas, 3840, 1916, {inlineSize: 3840, blockSize: 1916})]);
    expect(observed.at(-1)).toEqual({width: 1280, height: 638, dpr: 638 / 1916});
    // Pointer roundtrip: center CSS (1920, 958) -> within 1px of canvas center (640, 319)
    expect(Math.abs(Math.trunc(1920 * observed.at(-1)!.dpr) - 640)).toBeLessThanOrEqual(1);
    expect(Math.trunc(958 * observed.at(-1)!.dpr)).toBe(319);
    // Real window.devicePixelRatio is restored outside callback.
    expect(mock.realm.devicePixelRatio).toBe(1);

    // 2. 4K DPR=2 (1920x958 CSS, 3840x1916 physical -> 1280x638, effective DPR=638/958)
    mock.setDpr(2);
    mock.fire([makeEntry(canvas, 1920, 958, {inlineSize: 3840, blockSize: 1916})]);
    expect(observed.at(-1)).toEqual({width: 1280, height: 638, dpr: 638 / 958});
    expect(mock.realm.devicePixelRatio).toBe(2);

    // 3. Fallback when devicePixelContentBoxSize is absent (Safari/Firefox fallback)
    mock.fire([makeEntry(canvas, 1920, 958)]);
    expect(observed.at(-1)).toEqual({width: 1279, height: 638, dpr: 638 / 958});
    expect(mock.realm.devicePixelRatio).toBe(2);

    // 4. Shrink viewport below cap (800x600 @ DPR=1) -> exact uncapped size & DPR=1
    mock.setDpr(1);
    mock.fire([makeEntry(canvas, 800, 600, {inlineSize: 800, blockSize: 600})]);
    expect(observed.at(-1)).toEqual({width: 800, height: 600, dpr: 1});

    // 5. Restore to 4K DPR=1.5 (2560x1440 CSS -> 1280x720, effective DPR=0.5)
    mock.setDpr(1.5);
    mock.fire([makeEntry(canvas, 2560, 1440, {inlineSize: 3840, blockSize: 2160})]);
    expect(observed.at(-1)).toEqual({width: 1280, height: 720, dpr: 0.5});

    cleanup();
    expect(mock.realm.devicePixelRatio).toBe(1.5);
  });

  it("leaves non-canvas ResizeObservers untouched and restores DPR if a callback throws", () => {
    const mock = createMockRealm(2);
    const cleanup = installEmulatorJsCanvasResolutionCap(mock.realm, emulatorJsCanvasResolutionCap("azahar"));
    const button = document.createElement("button");
    const canvas = document.createElement("canvas");
    let buttonDpr = 0;

    const buttonObserver = new mock.realm.ResizeObserver((entries) => {
      expect(entries[0]?.target).toBe(button);
      buttonDpr = mock.realm.devicePixelRatio;
    });
    buttonObserver.observe(button);
    mock.fire([makeEntry(button, 3000, 2000, {inlineSize: 6000, blockSize: 4000})]);
    expect(buttonDpr).toBe(2);

    const throwingObserver = new mock.realm.ResizeObserver(() => {
      expect(mock.realm.devicePixelRatio).toBe(1);
      throw new Error("boom");
    });
    throwingObserver.observe(canvas);
    expect(() => mock.fire([makeEntry(canvas, 1920, 958, {inlineSize: 3840, blockSize: 1916})])).toThrow("boom");
    expect(mock.realm.devicePixelRatio).toBe(2);

    cleanup();
  });

  it("restores native ResizeObserver and devicePixelRatio descriptors cleanly on cleanup", () => {
    const mock = createMockRealm(2);
    const nativeObserver = mock.realm.ResizeObserver;
    const cleanup = installEmulatorJsCanvasResolutionCap(mock.realm);
    expect(mock.realm.ResizeObserver).not.toBe(nativeObserver);
    cleanup();
    expect(mock.realm.ResizeObserver).toBe(nativeObserver);
    expect(mock.realm.devicePixelRatio).toBe(2);
  });
});
