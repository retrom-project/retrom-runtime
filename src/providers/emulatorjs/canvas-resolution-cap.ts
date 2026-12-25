export type CanvasResolutionCap = {
  longSide: number;
  shortSide: number;
};

/** Cap high-resolution 3D EmulatorJS WebGL drawing buffers at 1080p (exact 2x2 integer scale on 4K). */
export const emulatorJsHighResCanvasCap: Readonly<CanvasResolutionCap> = Object.freeze({
  longSide: 1920,
  shortSide: 1080,
});

/** Cap 2D / retro EmulatorJS WebGL drawing buffers at 720p (exact 3x3 integer scale on 4K) while keeping CSS layout and UI native. */
export const emulatorJsRetroCanvasCap: Readonly<CanvasResolutionCap> = Object.freeze({
  longSide: 1280,
  shortSide: 720,
});

const highRes3DCores = new Set([
  "azahar",
  "flycast",
  "supermodel",
  "mednafen_psx_hw",
  "mupen64plus_next",
  "parallel_n64",
  "ppsspp",
]);

export function isEmulatorJsHighRes3DCore(core?: string): boolean {
  if (!core) {return false;}
  const normalized = core.replaceAll("-", "_");
  return normalized.startsWith("flycast_") || highRes3DCores.has(normalized);
}

export function emulatorJsCanvasResolutionCap(core?: string): Readonly<CanvasResolutionCap> {
  return isEmulatorJsHighRes3DCore(core) ? emulatorJsHighResCanvasCap : emulatorJsRetroCanvasCap;
}

export type CappedCanvasMetrics = {
  width: number;
  height: number;
  dpr: number;
  capped: boolean;
};

type ResizeObserverWindow = Window & typeof globalThis & {
  ResizeObserver?: typeof ResizeObserver;
  HTMLCanvasElement?: typeof HTMLCanvasElement;
};

function alignEvenFloor(value: number): number {
  return value >= 2 ? value - (value % 2) : value;
}

function alignNearestEven(value: number, max: number): number {
  const evenMax = alignEvenFloor(max);
  const rounded = Math.round(value / 2) * 2;
  return Math.min(evenMax, Math.max(2, rounded));
}

function resolveRawDimension(cssSize: number, safeDpr: number, devicePixels?: number): number {
  return devicePixels !== undefined && Number.isFinite(devicePixels) && devicePixels >= 1
    ? Math.round(devicePixels)
    : Math.max(1, Math.round(cssSize * safeDpr));
}

export function capCanvasDrawingBuffer(
  cssWidth: number,
  cssHeight: number,
  rawDpr: number,
  devicePixelWidth?: number,
  devicePixelHeight?: number,
  limit: CanvasResolutionCap = emulatorJsRetroCanvasCap,
): CappedCanvasMetrics | null {
  if (!Number.isFinite(cssWidth) || !Number.isFinite(cssHeight) || cssWidth < 1 || cssHeight < 1) {return null;}
  const safeDpr = Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1;
  const rawWidth = resolveRawDimension(cssWidth, safeDpr, devicePixelWidth);
  const rawHeight = resolveRawDimension(cssHeight, safeDpr, devicePixelHeight);
  const maxWidth = rawWidth >= rawHeight ? limit.longSide : limit.shortSide;
  const maxHeight = rawWidth >= rawHeight ? limit.shortSide : limit.longSide;
  const reduction = Math.max(1, rawWidth / maxWidth, rawHeight / maxHeight);
  // Keep drawing-buffer dimensions even so NV12/YUV420 hardware encoders (e.g.
  // Windows MediaFoundation H.265/H.264) never fail with "Unsupported frame size".
  if (reduction <= 1) {
    const evenWidth = alignEvenFloor(rawWidth);
    const evenHeight = alignEvenFloor(rawHeight);
    if (evenWidth === rawWidth && evenHeight === rawHeight) {
      return {width: rawWidth, height: rawHeight, dpr: safeDpr, capped: false};
    }
    const dpr = Math.min(evenWidth / cssWidth, evenHeight / cssHeight);
    return {width: evenWidth, height: evenHeight, dpr, capped: true};
  }
  const width = alignNearestEven(rawWidth / reduction, maxWidth);
  const height = alignNearestEven(rawHeight / reduction, maxHeight);
  // Keep RetroArch's rwebinput CSS-to-canvas pointer scaling (targetX * dpr) exact.
  const dpr = Math.min(width / cssWidth, height / cssHeight);
  return {width, height, dpr, capped: true};
}

function isCanvasElement(target: Element, canvasCtor: typeof HTMLCanvasElement | undefined): boolean {
  return (typeof canvasCtor === "function" && target instanceof canvasCtor) ||
    target.tagName?.toUpperCase() === "CANVAS";
}

function wrapCanvasEntry(entry: ResizeObserverEntry, width: number, height: number): ResizeObserverEntry {
  const devicePixels = entry.devicePixelContentBoxSize?.length
    ? Object.freeze([Object.freeze({inlineSize: width, blockSize: height})])
    : undefined;
  return new Proxy(entry, {
    get(target, prop) {
      if (prop === "devicePixelContentBoxSize") {return devicePixels;}
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function createDprController(target: ResizeObserverWindow) {
  const ownDescriptor = Object.getOwnPropertyDescriptor(target, "devicePixelRatio");
  if (ownDescriptor && !ownDescriptor.configurable) {return null;}
  const prototype = Object.getPrototypeOf(target);
  const protoDescriptor = prototype ? Object.getOwnPropertyDescriptor(prototype, "devicePixelRatio") : undefined;
  const readRealDpr = () => {
    const value = ownDescriptor
      ? (ownDescriptor.get ? ownDescriptor.get.call(target) : ownDescriptor.value)
      : protoDescriptor?.get
        ? protoDescriptor.get.call(target)
        : protoDescriptor?.value ?? 1;
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 1;
  };
  let overrideDpr: number | null = null;
  Object.defineProperty(target, "devicePixelRatio", {
    configurable: true,
    enumerable: ownDescriptor?.enumerable ?? true,
    get: () => overrideDpr ?? readRealDpr(),
  });
  return {
    readRealDpr,
    runWithDpr<T>(dpr: number | null, fn: () => T): T {
      const previous = overrideDpr;
      overrideDpr = dpr;
      try {return fn();}
      finally {overrideDpr = previous;}
    },
    restore() {
      if (ownDescriptor) {Object.defineProperty(target, "devicePixelRatio", ownDescriptor);}
      else {Reflect.deleteProperty(target, "devicePixelRatio");}
    },
  };
}

/**
 * Bound RetroArch's Emscripten canvas ResizeObserver drawing-buffer size while matching
 * the effective DPR reported to RetroArch so mouse/touch/stylus coordinates stay exact.
 */
export function installEmulatorJsCanvasResolutionCap(
  runtimeWindow: Window,
  limit: CanvasResolutionCap = emulatorJsRetroCanvasCap,
): () => void {
  const target = runtimeWindow as ResizeObserverWindow;
  const NativeResizeObserver = target.ResizeObserver;
  if (typeof NativeResizeObserver !== "function") {return () => undefined;}
  const roDescriptor = Object.getOwnPropertyDescriptor(target, "ResizeObserver");
  if (roDescriptor && !roDescriptor.configurable) {return () => undefined;}
  const created = createDprController(target);
  if (!created) {return () => undefined;}
  const dprController = created;

  const mapEntries = (entries: ResizeObserverEntry[]) => {
    let nextDpr: number | null = null;
    let changed = false;
    const mapped = entries.map((entry) => {
      if (!isCanvasElement(entry.target, target.HTMLCanvasElement)) {return entry;}
      const pixelBox = entry.devicePixelContentBoxSize?.[0];
      const metrics = capCanvasDrawingBuffer(
        entry.contentRect.width,
        entry.contentRect.height,
        dprController.readRealDpr(),
        pixelBox?.inlineSize,
        pixelBox?.blockSize,
        limit,
      );
      if (!metrics?.capped) {return entry;}
      nextDpr = metrics.dpr;
      changed = true;
      return wrapCanvasEntry(entry, metrics.width, metrics.height);
    });
    return {entries: changed ? mapped : entries, dpr: nextDpr};
  };

  class CappedResizeObserver implements ResizeObserver {
    private readonly inner: ResizeObserver;
    constructor(callback: ResizeObserverCallback) {
      this.inner = new NativeResizeObserver((entries) => {
        const result = mapEntries(entries);
        if (result.dpr === null) {
          callback.call(this, result.entries, this);
          return;
        }
        dprController.runWithDpr(result.dpr, () => callback.call(this, result.entries, this));
      });
    }
    observe(element: Element, options?: ResizeObserverOptions) {this.inner.observe(element, options);}
    unobserve(element: Element) {this.inner.unobserve(element);}
    disconnect() {this.inner.disconnect();}
  }

  Object.defineProperty(target, "ResizeObserver", {
    configurable: true,
    enumerable: roDescriptor?.enumerable ?? false,
    writable: true,
    value: CappedResizeObserver,
  });

  return () => {
    if (roDescriptor) {Object.defineProperty(target, "ResizeObserver", roDescriptor);}
    else {Reflect.deleteProperty(target, "ResizeObserver");}
    dprController.restore();
  };
}
