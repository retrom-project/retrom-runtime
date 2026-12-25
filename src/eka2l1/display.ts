import type {RuntimeRenderResolutionV1, RuntimeVideoModeV1} from "../provider/module-api.js";
import {isRenderResolution} from "../provider/render-resolution.js";

export const eka2l1VideoModes: readonly RuntimeVideoModeV1[] = [
  "adaptive-sharpen",
  "original",
  "pixel",
  "sharp-bilinear",
  "smooth",
];

export const eka2l1VideoModeCodes: Readonly<Record<RuntimeVideoModeV1, number>> = {
  original: 0,
  pixel: 1,
  smooth: 2,
  "sharp-bilinear": 3,
  "adaptive-sharpen": 4,
};

type ResolutionTier = {longEdge: number; shortEdge: number; maxPixels: number};

const resolutionTiers: Readonly<Record<Exclude<RuntimeRenderResolutionV1, "auto">, ResolutionTier>> = {
  "720p": {longEdge: 1280, shortEdge: 720, maxPixels: 1280 * 720},
  "1080p": {longEdge: 1920, shortEdge: 1080, maxPixels: 1920 * 1080},
  "1440p": {longEdge: 2560, shortEdge: 1440, maxPixels: 2560 * 1440},
  native: {longEdge: 3840, shortEdge: 2160, maxPixels: 3840 * 2160},
};

const maxSurfaceEdge = 4096;

export function isEka2l1VideoMode(value: unknown): value is RuntimeVideoModeV1 {
  return typeof value === "string" && Object.hasOwn(eka2l1VideoModeCodes, value);
}

export function eka2l1VideoImageRendering(mode: RuntimeVideoModeV1): "pixelated" | "auto" {
  return mode === "pixel" ? "pixelated" : "auto";
}

export type Eka2l1SurfaceSizeInput = {
  logicalWidth: number;
  logicalHeight: number;
  containerWidth: number;
  containerHeight: number;
  devicePixelRatio: number;
  mode: RuntimeRenderResolutionV1;
};

function clampScaleToBounds(lw: number, lh: number, maxW: number, maxH: number, maxPixels: number): number {
  const safeMaxW = Math.min(maxSurfaceEdge, Math.max(lw, maxW));
  const safeMaxH = Math.min(maxSurfaceEdge, Math.max(lh, maxH));
  const scaleW = safeMaxW / lw;
  const scaleH = safeMaxH / lh;
  const scalePixels = Math.sqrt(Math.max(lw * lh, maxPixels) / (lw * lh));
  return Math.max(1, Math.min(scaleW, scaleH, scalePixels));
}

function positiveOr(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function fitBounds(lw: number, lh: number, tier: ResolutionTier, portrait: boolean): number {
  const maxW = portrait ? tier.shortEdge : tier.longEdge;
  const maxH = portrait ? tier.longEdge : tier.shortEdge;
  return clampScaleToBounds(lw, lh, maxW, maxH, tier.maxPixels);
}

export function computeEka2l1RenderSurfaceSize(input: Eka2l1SurfaceSizeInput): {width: number; height: number} {
  const lw = Math.round(positiveOr(input.logicalWidth, 240));
  const lh = Math.round(positiveOr(input.logicalHeight, 320));
  const portrait = lh > lw;

  if (input.mode !== "auto") {
    const scale = fitBounds(lw, lh, resolutionTiers[input.mode], portrait);
    return {width: Math.max(lw, Math.round(lw * scale)), height: Math.max(lh, Math.round(lh * scale))};
  }

  const cw = positiveOr(input.containerWidth, 1280);
  const ch = positiveOr(input.containerHeight, 720);
  const dpr = positiveOr(input.devicePixelRatio, 1);
  const contentRatio = lw / lh;
  const fittedCssW = contentRatio >= cw / ch ? cw : ch * contentRatio;
  const fittedCssH = contentRatio >= cw / ch ? cw / contentRatio : ch;
  const desiredScale = Math.min((fittedCssW * dpr) / lw, (fittedCssH * dpr) / lh);
  const capScale = fitBounds(lw, lh, resolutionTiers["1080p"], portrait);
  const scale = Math.max(1, Math.min(capScale, Math.max(2, desiredScale)));
  return {width: Math.max(lw, Math.round(lw * scale)), height: Math.max(lh, Math.round(lh * scale))};
}

export function computeFittedCanvasCssSize(
  logicalWidth: number,
  logicalHeight: number,
  containerWidth: number,
  containerHeight: number,
): {width: number; height: number} | null {
  if (![logicalWidth, logicalHeight, containerWidth, containerHeight]
    .every(v => Number.isFinite(v) && v > 0)) {
    return null;
  }
  const contentRatio = logicalWidth / logicalHeight;
  const containerRatio = containerWidth / containerHeight;
  const width = contentRatio >= containerRatio ? containerWidth : containerHeight * contentRatio;
  const height = contentRatio >= containerRatio ? containerWidth / contentRatio : containerHeight;
  return {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
  };
}

export type Eka2l1DisplayControllerOptions = {
  frameWindow: Window;
  container: HTMLElement;
  canvas: HTMLCanvasElement;
  initialLogicalWidth: number;
  initialLogicalHeight: number;
  initialVideoMode?: RuntimeVideoModeV1;
  initialRenderResolution?: RuntimeRenderResolutionV1;
  fitToContainer?: boolean;
  onVideoMode: (modeCode: number) => void;
  onSurfaceSize: (width: number, height: number) => void;
};

export function installEka2l1DisplayController(options: Eka2l1DisplayControllerOptions) {
  const {frameWindow, container, canvas, onVideoMode, onSurfaceSize, fitToContainer = false} = options;
  let logicalWidth = Math.max(1, Math.round(options.initialLogicalWidth));
  let logicalHeight = Math.max(1, Math.round(options.initialLogicalHeight));
  let resolution: RuntimeRenderResolutionV1 = options.initialRenderResolution ?? "auto";
  let lastSentWidth = 0;
  let lastSentHeight = 0;
  let disposed = false;

  if (fitToContainer) {
    container.style.display = "flex";
    container.style.alignItems = "center";
    container.style.justifyContent = "center";
  }

  const readContainerSize = () => ({
    width: container.clientWidth || frameWindow.innerWidth || 1280,
    height: container.clientHeight || frameWindow.innerHeight || 720,
    dpr: typeof frameWindow.devicePixelRatio === "number" && frameWindow.devicePixelRatio > 0
      ? frameWindow.devicePixelRatio
      : 1,
  });

  const syncCanvasFit = () => {
    if (disposed || !fitToContainer) {return;}
    const fitted = computeFittedCanvasCssSize(
      logicalWidth,
      logicalHeight,
      container.clientWidth || frameWindow.innerWidth,
      container.clientHeight || frameWindow.innerHeight,
    );
    if (!fitted) {return;}
    canvas.style.setProperty("width", `${fitted.width}px`, "important");
    canvas.style.setProperty("height", `${fitted.height}px`, "important");
  };

  const syncSurfaceSize = (force = false) => {
    if (disposed) {return;}
    const box = readContainerSize();
    const {width, height} = computeEka2l1RenderSurfaceSize({
      logicalWidth,
      logicalHeight,
      containerWidth: box.width,
      containerHeight: box.height,
      devicePixelRatio: box.dpr,
      mode: resolution,
    });
    if (!force && width === lastSentWidth && height === lastSentHeight) {return;}
    lastSentWidth = width;
    lastSentHeight = height;
    onSurfaceSize(width, height);
  };

  const applyVideoMode = (mode: RuntimeVideoModeV1) => {
    if (disposed) {return;}
    if (!isEka2l1VideoMode(mode)) {throw new Error("EKA2L1_VIDEO_MODE_UNSUPPORTED");}
    canvas.style.setProperty("image-rendering", eka2l1VideoImageRendering(mode), "important");
    onVideoMode(eka2l1VideoModeCodes[mode]);
  };

  const applyRenderResolution = (mode: RuntimeRenderResolutionV1) => {
    if (disposed) {return;}
    if (!isRenderResolution(mode)) {throw new Error("EKA2L1_RENDER_RESOLUTION_UNSUPPORTED");}
    resolution = mode;
    syncSurfaceSize(false);
  };

  const setLogicalScreenSize = (width: number, height: number) => {
    if (disposed) {return;}
    if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {return;}
    logicalWidth = Math.round(width);
    logicalHeight = Math.round(height);
    canvas.dataset.retromDisplaySize = `${logicalWidth}x${logicalHeight}`;
    syncCanvasFit();
    syncSurfaceSize(false);
  };

  const onViewportChange = () => {
    syncCanvasFit();
    if (resolution === "auto") {syncSurfaceSize(false);}
  };

  const ResizeObserverCtor = (frameWindow as Window & typeof globalThis).ResizeObserver;
  const observer = ResizeObserverCtor ? new ResizeObserverCtor(onViewportChange) : undefined;
  observer?.observe(container);
  frameWindow.addEventListener("resize", onViewportChange);

  let densityQuery: MediaQueryList | undefined;
  const watchDensity = () => {
    densityQuery?.removeEventListener("change", onDensityChange);
    densityQuery = frameWindow.matchMedia?.(`(resolution: ${readContainerSize().dpr}dppx)`);
    densityQuery?.addEventListener("change", onDensityChange, {once: true});
  };
  const onDensityChange = () => {
    onViewportChange();
    watchDensity();
  };
  watchDensity();

  canvas.dataset.retromDisplaySize = `${logicalWidth}x${logicalHeight}`;
  syncCanvasFit();
  applyVideoMode(options.initialVideoMode ?? "pixel");
  syncSurfaceSize(true);

  return {
    setVideoMode: applyVideoMode,
    setRenderResolution: applyRenderResolution,
    setLogicalScreenSize,
    dispose() {
      if (disposed) {return;}
      disposed = true;
      observer?.disconnect();
      frameWindow.removeEventListener("resize", onViewportChange);
      densityQuery?.removeEventListener("change", onDensityChange);
    },
  };
}
