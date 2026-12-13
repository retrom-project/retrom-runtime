type TyranoConfig = Record<string, unknown> & {
  scWidth?: string | number;
  scHeight?: string | number;
  ScreenRatio?: string;
  ScreenCentering?: string;
  vchat?: string | boolean;
};

type TyranoScreenInfo = Record<string, unknown>;

type TyranoKag = {
  config?: TyranoConfig;
  tmp?: Record<string, unknown> & {
    base_scale?: number;
    screen_info?: TyranoScreenInfo;
  };
};

type TyranoBase = {
  fitBaseSize?: (width: number, height: number) => unknown;
  _fitBaseSize?: (width: number, height: number, timeout?: number) => unknown;
  updateScreenInfo?: (data: TyranoScreenInfo) => unknown;
};

type TyranoWindow = Window & {
  tyrano?: {base?: TyranoBase};
  TYRANO?: {kag?: TyranoKag};
};

export interface TyranoViewportController {
  attach(kag: TyranoKag | null | undefined): void;
  dispose(): void;
}

const RESIZE_FOLLOWUP_DELAYS_MS = [140, 450] as const;
const CENTER_TOLERANCE_PX = 2;

/**
 * Ensures TyranoScript games stay aspect-ratio fitted and centered inside the full-viewport
 * player iframe across v3 (no ScreenCentering), v4 (ScreenCentering=false), and v5 builds,
 * without touching #tyrano_base during in-game animations such as [quake].
 */
export function createTyranoViewportController(global: Window): TyranoViewportController {
  const win = global as TyranoWindow;
  let attachedKag: TyranoKag | null = null;
  let disposed = false;
  const cleanups: Array<() => void> = [];
  const timers = new Set<number>();

  function clearTimers() {
    for (const timer of timers) {win.clearTimeout(timer);}
    timers.clear();
  }

  function scheduleFollowups(kag: TyranoKag) {
    clearTimers();
    for (const delay of RESIZE_FOLLOWUP_DELAYS_MS) {
      const timer = win.setTimeout(() => {
        timers.delete(timer);
        if (!disposed && attachedKag === kag) {applyViewportFit(win, kag);}
      }, delay);
      timers.add(timer);
    }
  }

  function sync(kag: TyranoKag) {
    if (disposed || attachedKag !== kag) {return;}
    applyViewportFit(win, kag);
    scheduleFollowups(kag);
  }

  function attach(kag: TyranoKag | null | undefined) {
    if (disposed || !kag || attachedKag === kag) {return;}
    if (!shouldNormalizeViewport(kag.config)) {return;}
    attachedKag = kag;

    const configRestore = enableNativeCentering(kag.config);
    if (configRestore) {cleanups.push(configRestore);}

    const base = win.tyrano?.base;
    if (base) {
      const fitRestore = wrapBaseMethod(base, "fitBaseSize", () => sync(kag));
      if (fitRestore) {cleanups.push(fitRestore);}
      const internalRestore = wrapBaseMethod(base, "_fitBaseSize", () => sync(kag));
      if (internalRestore) {cleanups.push(internalRestore);}
    }

    const onResize = () => sync(kag);
    win.addEventListener("resize", onResize);
    cleanups.push(() => win.removeEventListener("resize", onResize));

    sync(kag);
  }

  function dispose() {
    if (disposed) {return;}
    disposed = true;
    attachedKag = null;
    clearTimers();
    for (const cleanup of cleanups.splice(0).reverse()) {
      try {cleanup();} catch { /* Keep teardown resilient if engine globals were frozen. */ }
    }
  }

  return {attach, dispose};
}

function shouldNormalizeViewport(config: TyranoConfig | undefined): boolean {
  if (!config) {return false;}
  const width = positiveNumber(config.scWidth);
  const height = positiveNumber(config.scHeight);
  if (!width || !height) {return false;}
  if (String(config.vchat ?? "").toLowerCase() === "true") {return false;}
  if (String(config.ScreenRatio ?? "").toLowerCase() === "fit") {return false;}
  return true;
}

function enableNativeCentering(config: TyranoConfig | undefined): (() => void) | null {
  if (!config || config.ScreenCentering === "true") {return null;}
  const hadOwn = Object.prototype.hasOwnProperty.call(config, "ScreenCentering");
  const previous = config.ScreenCentering;
  try {
    config.ScreenCentering = "true";
  } catch {
    return null;
  }
  return () => {
    try {
      if (hadOwn) {config.ScreenCentering = previous;}
      else {delete config.ScreenCentering;}
    } catch { /* Ignore non-configurable config during teardown. */ }
  };
}

function wrapBaseMethod(
  base: TyranoBase,
  methodName: "fitBaseSize" | "_fitBaseSize",
  afterCall: () => void,
): (() => void) | null {
  const original = base[methodName];
  if (typeof original !== "function") {return null;}
  const wrapped = function (this: TyranoBase, ...args: [number, number, number?]) {
    const result = Reflect.apply(original, this, args);
    afterCall();
    return result;
  };
  try {
    base[methodName] = wrapped;
  } catch {
    return null;
  }
  return () => {
    if (base[methodName] === wrapped) {
      base[methodName] = original;
    }
  };
}

function applyViewportFit(win: TyranoWindow, kag: TyranoKag) {
  if (!shouldNormalizeViewport(kag.config)) {return;}
  const baseEl = win.document?.getElementById("tyrano_base");
  if (!baseEl) {return;}

  const scWidth = positiveNumber(kag.config?.scWidth);
  const scHeight = positiveNumber(kag.config?.scHeight);
  if (!scWidth || !scHeight) {return;}

  const viewWidth = positiveNumber(win.innerWidth) ?? positiveNumber(win.document.documentElement?.clientWidth);
  const viewHeight = positiveNumber(win.innerHeight) ?? positiveNumber(win.document.documentElement?.clientHeight);
  if (!viewWidth || !viewHeight) {return;}

  const scale = Math.min(viewWidth / scWidth, viewHeight / scHeight);
  const scaledWidth = scWidth * scale;
  const scaledHeight = scHeight * scale;
  const offsetLeft = Math.max(0, Math.round((viewWidth - scaledWidth) / 2));
  const offsetTop = Math.max(0, Math.round((viewHeight - scaledHeight) / 2));

  const useMarginCentering = typeof win.tyrano?.base?.updateScreenInfo === "function";
  if (!isAlreadyCentered(baseEl, offsetLeft, offsetTop, scaledWidth, scaledHeight)) {
    baseEl.style.margin = "0px";
    baseEl.style.transformOrigin = "0 0";
    if (useMarginCentering) {
      baseEl.style.left = "0px";
      baseEl.style.top = "0px";
      baseEl.style.marginLeft = `${offsetLeft}px`;
      baseEl.style.marginTop = `${offsetTop}px`;
    } else {
      baseEl.style.position = "absolute";
      baseEl.style.left = `${offsetLeft}px`;
      baseEl.style.top = `${offsetTop}px`;
    }
    baseEl.style.transform = `scale(${scale})`;
  }

  syncEngineScreenState(win, kag, {
    scale,
    offsetLeft,
    offsetTop,
    scWidth,
    scHeight,
    viewWidth,
    viewHeight,
    scaledWidth,
    scaledHeight,
  });
}

function isAlreadyCentered(
  element: HTMLElement,
  expectedLeft: number,
  expectedTop: number,
  expectedWidth: number,
  expectedHeight: number,
): boolean {
  if (typeof element.getBoundingClientRect !== "function") {return false;}
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {return false;}
  return Math.abs(rect.left - expectedLeft) <= CENTER_TOLERANCE_PX &&
    Math.abs(rect.top - expectedTop) <= CENTER_TOLERANCE_PX &&
    Math.abs(rect.width - expectedWidth) <= CENTER_TOLERANCE_PX &&
    Math.abs(rect.height - expectedHeight) <= CENTER_TOLERANCE_PX;
}

function syncEngineScreenState(
  win: TyranoWindow,
  kag: TyranoKag,
  metrics: {
    scale: number;
    offsetLeft: number;
    offsetTop: number;
    scWidth: number;
    scHeight: number;
    viewWidth: number;
    viewHeight: number;
    scaledWidth: number;
    scaledHeight: number;
  },
) {
  if (!kag.tmp || typeof kag.tmp !== "object") {return;}
  kag.tmp.base_scale = metrics.scale;
  const screenInfo = kag.tmp.screen_info;
  if (!screenInfo || typeof screenInfo !== "object") {return;}
  const updated: TyranoScreenInfo = {
    scale_x: metrics.scale,
    scale_y: metrics.scale,
    top: metrics.offsetTop,
    left: metrics.offsetLeft,
    original_width: Math.round(metrics.scWidth),
    original_height: Math.round(metrics.scHeight),
    viewport_width: Math.round(metrics.viewWidth),
    viewport_height: Math.round(metrics.viewHeight),
    width: metrics.scaledWidth,
    height: metrics.scaledHeight,
    right: metrics.offsetLeft + metrics.scaledWidth,
    bottom: metrics.offsetTop + metrics.scaledHeight,
  };
  if (typeof win.tyrano?.base?.updateScreenInfo === "function") {
    try {
      win.tyrano.base.updateScreenInfo(updated);
      return;
    } catch { /* Fall back to direct assignment. */ }
  }
  Object.assign(screenInfo, updated);
}

function positiveNumber(value: unknown): number | null {
  const num = typeof value === "string" ? Number.parseFloat(value) : value;
  return typeof num === "number" && Number.isFinite(num) && num > 0 ? num : null;
}
