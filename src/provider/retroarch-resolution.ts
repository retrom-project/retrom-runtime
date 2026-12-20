import type {RuntimeRenderResolutionV1} from "./module-api.js";
import {computeCappedCanvasSize, virtualizeDevicePixelRatio} from "./render-resolution.js";

export type RetroArchResolutionCap = {
  setResolution(next: RuntimeRenderResolutionV1): void;
  setPaused(paused: boolean): void;
  cleanup(): void;
};

type ResizeObserverWindow = Window & typeof globalThis & {
  ResizeObserver?: typeof ResizeObserver;
  HTMLCanvasElement?: typeof HTMLCanvasElement;
};

type ObservedRecord = {
  observer: ResizeObserver;
  callback: ResizeObserverCallback;
  targets: Map<Element, DOMRectReadOnly | null>;
};

function isTargetCanvas(
  element: Element,
  canvas: HTMLCanvasElement | undefined,
  canvasCtor: typeof HTMLCanvasElement | undefined,
): boolean {
  if (canvas) {return element === canvas;}
  return (typeof canvasCtor === "function" && element instanceof canvasCtor) ||
    element.tagName?.toUpperCase() === "CANVAS";
}

function resolveCanvasRect(element: Element, fallback: DOMRectReadOnly | null): DOMRectReadOnly | null {
  if (typeof element.getBoundingClientRect === "function") {
    const rect = element.getBoundingClientRect();
    if (Number.isFinite(rect.width) && Number.isFinite(rect.height) && rect.width >= 1 && rect.height >= 1) {
      return rect;
    }
  }
  return fallback;
}

function computeRetroArchMetrics(
  cssWidth: number,
  cssHeight: number,
  realDpr: number,
  mode: RuntimeRenderResolutionV1,
): {width: number; height: number; dpr: number} | null {
  if (!Number.isFinite(cssWidth) || !Number.isFinite(cssHeight) || cssWidth < 1 || cssHeight < 1) {return null;}
  const safeDpr = Number.isFinite(realDpr) && realDpr > 0 ? realDpr : 1;
  const capped = computeCappedCanvasSize(cssWidth, cssHeight, safeDpr, mode);
  // Keep RetroArch's rwebinput CSS-to-canvas pointer scaling exact for the capped drawing buffer.
  const dpr = Math.min(safeDpr, capped.width / cssWidth, capped.height / cssHeight);
  return {width: capped.width, height: capped.height, dpr: Number.isFinite(dpr) && dpr > 0 ? dpr : safeDpr};
}

function wrapEntryWithDevicePixels(entry: ResizeObserverEntry, width: number, height: number): ResizeObserverEntry {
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

function createSyntheticEntry(
  target: Element,
  rect: DOMRectReadOnly,
  width: number,
  height: number,
): ResizeObserverEntry {
  const cssBox = Object.freeze([Object.freeze({inlineSize: rect.width, blockSize: rect.height})]);
  const pixelBox = Object.freeze([Object.freeze({inlineSize: width, blockSize: height})]);
  return {
    target,
    contentRect: rect,
    borderBoxSize: cssBox,
    contentBoxSize: cssBox,
    devicePixelContentBoxSize: pixelBox,
  };
}

/**
 * Cap RetroArch Emscripten's ResizeObserver drawing-buffer size according to the active
 * render-resolution preset while matching window.devicePixelRatio during delivery so
 * rwebinput pointer coordinates remain aligned.
 */
export function installRetroArchResolutionCap(
  runtimeWindow: Window,
  canvas?: HTMLCanvasElement,
  initialResolution: RuntimeRenderResolutionV1 = "auto",
): RetroArchResolutionCap {
  const target = runtimeWindow as ResizeObserverWindow;
  const NativeResizeObserver = target.ResizeObserver;
  const roDescriptor = Object.getOwnPropertyDescriptor(target, "ResizeObserver");
  if (typeof NativeResizeObserver !== "function" || (roDescriptor && !roDescriptor.configurable)) {
    return {setResolution: () => undefined, setPaused: () => undefined, cleanup: () => undefined};
  }

  let resolution: RuntimeRenderResolutionV1 = initialResolution;
  let paused = false;
  let pendingApply = false;
  let overrideDpr: number | null = null;
  const activeObservers = new Set<ObservedRecord>();

  const dprBridge = virtualizeDevicePixelRatio(runtimeWindow, () => overrideDpr ?? dprBridge.readReal());
  const runWithDpr = <T>(dpr: number | null, fn: () => T): T => {
    const previous = overrideDpr;
    overrideDpr = dpr;
    try {return fn();}
    finally {overrideDpr = previous;}
  };

  const mapEntries = (record: ObservedRecord, entries: ResizeObserverEntry[]) => {
    let nextDpr: number | null = null;
    let changed = false;
    const mapped = entries.map((entry) => {
      if (!isTargetCanvas(entry.target, canvas, target.HTMLCanvasElement)) {return entry;}
      record.targets.set(entry.target, entry.contentRect);
      const metrics = computeRetroArchMetrics(entry.contentRect.width, entry.contentRect.height, dprBridge.readReal(), resolution);
      if (!metrics) {return entry;}
      nextDpr = metrics.dpr;
      changed = true;
      return wrapEntryWithDevicePixels(entry, metrics.width, metrics.height);
    });
    return {entries: changed ? mapped : entries, dpr: nextDpr};
  };

  class CappedResizeObserver implements ResizeObserver {
    private readonly inner: ResizeObserver;
    private readonly record: ObservedRecord;
    constructor(callback: ResizeObserverCallback) {
      this.record = {observer: this, callback, targets: new Map()};
      this.inner = new NativeResizeObserver((entries) => {
        const result = mapEntries(this.record, entries);
        runWithDpr(result.dpr, () => callback.call(this, result.entries, this));
      });
    }
    observe(element: Element, options?: ResizeObserverOptions) {
      if (isTargetCanvas(element, canvas, target.HTMLCanvasElement)) {
        if (!this.record.targets.has(element)) {this.record.targets.set(element, null);}
        activeObservers.add(this.record);
      }
      this.inner.observe(element, options);
    }
    unobserve(element: Element) {
      this.record.targets.delete(element);
      if (this.record.targets.size === 0) {activeObservers.delete(this.record);}
      this.inner.unobserve(element);
    }
    disconnect() {
      this.record.targets.clear();
      activeObservers.delete(this.record);
      this.inner.disconnect();
    }
  }

  Object.defineProperty(target, "ResizeObserver", {
    configurable: true,
    enumerable: roDescriptor?.enumerable ?? false,
    writable: true,
    value: CappedResizeObserver,
  });

  const replayObserved = () => {
    const realDpr = dprBridge.readReal();
    for (const record of activeObservers) {
      for (const [element, lastRect] of record.targets) {
        const rect = resolveCanvasRect(element, lastRect);
        if (!rect) {continue;}
        const metrics = computeRetroArchMetrics(rect.width, rect.height, realDpr, resolution);
        if (!metrics) {continue;}
        const synthetic = createSyntheticEntry(element, rect, metrics.width, metrics.height);
        runWithDpr(metrics.dpr, () => record.callback.call(record.observer, [synthetic], record.observer));
      }
    }
  };

  return {
    setResolution(next: RuntimeRenderResolutionV1) {
      resolution = next;
      if (paused) {
        pendingApply = true;
        return;
      }
      replayObserved();
    },
    setPaused(nextPaused: boolean) {
      paused = nextPaused;
      if (!paused && pendingApply) {
        pendingApply = false;
        replayObserved();
      }
    },
    cleanup() {
      activeObservers.clear();
      if (roDescriptor) {Object.defineProperty(target, "ResizeObserver", roDescriptor);}
      else {Reflect.deleteProperty(target, "ResizeObserver");}
      dprBridge.restore();
    },
  };
}
