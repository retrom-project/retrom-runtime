import type {RuntimeRenderResolutionV1} from "./module-api.js";

export type CanvasPixelSize = {width: number; height: number};
export type RenderResolutionBudget = {maxPixels: number; maxEdge: number};

export const standardRenderResolutions: readonly RuntimeRenderResolutionV1[] = [
  "auto", "720p", "1080p", "1440p", "native",
];

const defaultBudgets: Readonly<Record<RuntimeRenderResolutionV1, RenderResolutionBudget>> = {
  auto: {maxPixels: 1920 * 1080, maxEdge: 4096},
  "720p": {maxPixels: 1280 * 720, maxEdge: 4096},
  "1080p": {maxPixels: 1920 * 1080, maxEdge: 4096},
  "1440p": {maxPixels: 2560 * 1440, maxEdge: 4096},
  native: {maxPixels: 3840 * 2160, maxEdge: 4096},
};

export function isRenderResolution(value: unknown): value is RuntimeRenderResolutionV1 {
  return value === "auto" || value === "720p" || value === "1080p" || value === "1440p" || value === "native";
}

export function resolveRenderResolutionMode(
  supported: readonly RuntimeRenderResolutionV1[] | undefined,
  preferred: RuntimeRenderResolutionV1 | undefined,
  fallback: RuntimeRenderResolutionV1 = "auto",
): RuntimeRenderResolutionV1 {
  if (preferred && (!supported || supported.includes(preferred))) {return preferred;}
  if (!supported || supported.includes(fallback)) {return fallback;}
  return supported[0] ?? fallback;
}

export function computeEffectiveDevicePixelRatio(
  cssWidth: number,
  cssHeight: number,
  devicePixelRatio: number,
  mode: RuntimeRenderResolutionV1 = "auto",
  budgets: Readonly<Record<RuntimeRenderResolutionV1, RenderResolutionBudget>> = defaultBudgets,
): number {
  const safeWidth = Number.isFinite(cssWidth) && cssWidth > 0 ? cssWidth : 1;
  const safeHeight = Number.isFinite(cssHeight) && cssHeight > 0 ? cssHeight : 1;
  const safeRatio = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const rawWidth = safeWidth * safeRatio;
  const rawHeight = safeHeight * safeRatio;
  const budget = budgets[mode] ?? defaultBudgets.auto;
  const pixels = rawWidth * rawHeight;
  const maxDimension = Math.max(rawWidth, rawHeight);
  const pixelScale = pixels > budget.maxPixels ? Math.sqrt(budget.maxPixels / pixels) : 1;
  const edgeScale = maxDimension > budget.maxEdge ? budget.maxEdge / maxDimension : 1;
  const scale = Math.min(1, pixelScale, edgeScale);
  if (scale >= 1) {return safeRatio;}
  const effectiveRatio = safeRatio * scale;
  const nudged = Math.min(safeRatio, effectiveRatio * (1 + 1e-12));
  const nudgedWidth = Math.floor(safeWidth * nudged);
  const nudgedHeight = Math.floor(safeHeight * nudged);
  if (
    nudgedWidth * nudgedHeight <= budget.maxPixels &&
    nudgedWidth <= budget.maxEdge &&
    nudgedHeight <= budget.maxEdge &&
    (nudgedWidth > Math.floor(safeWidth * effectiveRatio) || nudgedHeight > Math.floor(safeHeight * effectiveRatio))
  ) {
    return nudged;
  }
  return effectiveRatio;
}

export function computeCappedCanvasSize(
  cssWidth: number,
  cssHeight: number,
  devicePixelRatio: number,
  mode: RuntimeRenderResolutionV1 = "auto",
  budgets: Readonly<Record<RuntimeRenderResolutionV1, RenderResolutionBudget>> = defaultBudgets,
): CanvasPixelSize {
  const safeWidth = Number.isFinite(cssWidth) && cssWidth > 0 ? cssWidth : 1;
  const safeHeight = Number.isFinite(cssHeight) && cssHeight > 0 ? cssHeight : 1;
  const budget = budgets[mode] ?? defaultBudgets.auto;
  const effectiveRatio = computeEffectiveDevicePixelRatio(safeWidth, safeHeight, devicePixelRatio, mode, budgets);
  return {
    width: Math.min(budget.maxEdge, Math.max(1, Math.floor(safeWidth * effectiveRatio))),
    height: Math.min(budget.maxEdge, Math.max(1, Math.floor(safeHeight * effectiveRatio))),
  };
}

export function installCappedCanvasSizer(
  frameWindow: Window,
  surface: HTMLElement,
  canvas: HTMLCanvasElement,
  initialResolution: RuntimeRenderResolutionV1 = "auto",
  fallbackSize: CanvasPixelSize = {width: 1280, height: 720},
) {
  let resolution: RuntimeRenderResolutionV1 = initialResolution;
  let paused = false;
  let pendingApply = false;
  let dispatchingResize = false;
  const readCssSize = () => ({
    width: surface.clientWidth || frameWindow.innerWidth || fallbackSize.width,
    height: surface.clientHeight || frameWindow.innerHeight || fallbackSize.height,
  });
  const dprBridge = virtualizeDevicePixelRatio(frameWindow, () => {
    const css = readCssSize();
    return computeEffectiveDevicePixelRatio(css.width, css.height, dprBridge.readReal(), resolution);
  });
  const notifyCoreResize = () => {
    dispatchingResize = true;
    try {
      const EventConstructor = (frameWindow as Window & typeof globalThis).Event ?? Event;
      frameWindow.dispatchEvent(new EventConstructor("resize"));
    } finally {dispatchingResize = false;}
  };
  const applySize = (notifyCore: boolean) => {
    if (dispatchingResize) {return;}
    if (paused) {
      pendingApply = true;
      return;
    }
    const css = readCssSize();
    const {width, height} = computeCappedCanvasSize(css.width, css.height, dprBridge.readReal(), resolution);
    const changed = canvas.width !== width || canvas.height !== height;
    // Assigning an unchanged dimension clears the WebGL drawing buffer.
    if (canvas.width !== width) {canvas.width = width;}
    if (canvas.height !== height) {canvas.height = height;}
    if (notifyCore && changed) {notifyCoreResize();}
  };
  const onWindowResize = () => {applySize(false);};
  const onContainerResize = () => {applySize(true);};
  const observerType = (frameWindow as Window & typeof globalThis).ResizeObserver;
  const observer = observerType ? new observerType(onContainerResize) : undefined;
  observer?.observe(surface);
  frameWindow.addEventListener("resize", onWindowResize);
  let density: MediaQueryList | undefined;
  const watchDensity = () => {
    density?.removeEventListener("change", densityChanged);
    density = frameWindow.matchMedia?.(`(resolution: ${dprBridge.readReal()}dppx)`);
    density?.addEventListener("change", densityChanged, {once: true});
  };
  const densityChanged = () => {applySize(true); watchDensity();};
  watchDensity();
  applySize(false);
  return {
    setResolution(next: RuntimeRenderResolutionV1) {
      resolution = next;
      applySize(true);
    },
    setPaused(nextPaused: boolean) {
      paused = nextPaused;
      if (!paused && pendingApply) {
        pendingApply = false;
        applySize(true);
      }
    },
    cleanup() {
      observer?.disconnect();
      frameWindow.removeEventListener("resize", onWindowResize);
      density?.removeEventListener("change", densityChanged);
      dprBridge.restore();
    },
  };
}

export function virtualizeDevicePixelRatio(frameWindow: Window, readEffective: () => number) {
  const hadOwn = Object.prototype.hasOwnProperty.call(frameWindow, "devicePixelRatio");
  const ownDescriptor = hadOwn ? Object.getOwnPropertyDescriptor(frameWindow, "devicePixelRatio") : undefined;
  const sourceDescriptor = ownDescriptor ?? findInheritedDescriptor(frameWindow, "devicePixelRatio");
  const readReal = () => {
    const value = sourceDescriptor?.get ? sourceDescriptor.get.call(frameWindow) : sourceDescriptor?.value;
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 1;
  };
  let installed = false;
  if (!ownDescriptor || ownDescriptor.configurable !== false) {
    try {
      Object.defineProperty(frameWindow, "devicePixelRatio", {
        configurable: true, enumerable: ownDescriptor?.enumerable ?? true, get: readEffective,
      });
      installed = true;
    } catch { /* Non-configurable host window keeps native DPR. */ }
  }
  return {
    readReal,
    restore() {
      if (!installed) {return;}
      if (hadOwn && ownDescriptor) {Object.defineProperty(frameWindow, "devicePixelRatio", ownDescriptor);}
      else {delete (frameWindow as unknown as Record<string, unknown>).devicePixelRatio;}
    },
  };
}

function findInheritedDescriptor(target: object, property: PropertyKey) {
  let cursor = Object.getPrototypeOf(target) as object | null;
  while (cursor) {
    const descriptor = Object.getOwnPropertyDescriptor(cursor, property);
    if (descriptor) {return descriptor;}
    cursor = Object.getPrototypeOf(cursor) as object | null;
  }
  return undefined;
}
