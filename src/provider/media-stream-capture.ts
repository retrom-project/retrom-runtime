import type {RuntimeAudioDiagnosticsController} from "./audio-diagnostics.js";
import type {RuntimeMediaStreamHandleV1, RuntimeMediaVideoMetadataV1} from "./module-api.js";

const MIN_CAPTURE_FPS = 15;
const MAX_CAPTURE_FPS = 120;
const DEFAULT_PROXY_MAX_FPS = 60;
const HIGH_REFRESH_ENTER_RATIO = 82 / 60;
const HIGH_REFRESH_EXIT_RATIO = 78 / 60;
const MIN_VALID_RAF_DELTA_MS = 0.5;
const MAX_VALID_RAF_DELTA_MS = 100;
const REFRESH_WARMUP_SAMPLES = 4;
const REFRESH_EMA_ALPHA = 0.25;
const ACCUMULATOR_LEAD_MS = 1.0;
const LOW_RES_WIDTH_THRESHOLD = 640;
const LOW_RES_HEIGHT_THRESHOLD = 480;
const MIN_UPSCALED_LONG_EDGE = 480;
const MAX_UPSCALED_WIDTH = 1280;
const MAX_UPSCALED_HEIGHT = 960;

type CaptureCanvas = HTMLCanvasElement & {
  captureStream?: (frameRequestRate?: number) => MediaStream;
};

export type ProxyDimensions = {
  srcW: number;
  srcH: number;
  dstW: number;
  dstH: number;
  scale: number;
  chromaAligned2x: boolean;
};

export type RuntimeStreamProxy = {
  canvas: HTMLCanvasElement;
  getVideoMetadata(): RuntimeMediaVideoMetadataV1;
  stop(): void;
};

/**
 * Computes proxy canvas dimensions for WebRTC streaming:
 * - Low-resolution pixel-art canvases (< 640x480) are upscaled by the smallest
 *   even integer factor so every source pixel aligns cleanly to full 2x2 YUV
 *   4:2:0 chroma blocks (zero cross-pixel color bleed at minimal bitrate).
 * - Larger odd-sized canvases (e.g. 759x720) are cropped 1px to even dimensions
 *   for hardware NV12/HEVC encoders.
 * - Already even-aligned >= 640x480 canvases return null (zero-copy capture).
 */
export function resolveStreamProxyDimensions(width: number, height: number): ProxyDimensions | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 2 || height < 2) {
    return null;
  }
  const w = Math.floor(width);
  const h = Math.floor(height);
  if (w < LOW_RES_WIDTH_THRESHOLD && h < LOW_RES_HEIGHT_THRESHOLD) {
    let scale = 2;
    while (
      Math.max(w * scale, h * scale) < MIN_UPSCALED_LONG_EDGE &&
      w * (scale + 2) <= MAX_UPSCALED_WIDTH &&
      h * (scale + 2) <= MAX_UPSCALED_HEIGHT
    ) {
      scale += 2;
    }
    return {srcW: w, srcH: h, dstW: w * scale, dstH: h * scale, scale, chromaAligned2x: true};
  }
  if ((w & 1) === 0 && (h & 1) === 0) {
    return null;
  }
  const evenW = Math.max(2, w - (w % 2));
  const evenH = Math.max(2, h - (h % 2));
  return {srcW: evenW, srcH: evenH, dstW: evenW, dstH: evenH, scale: 1, chromaAligned2x: false};
}

/**
 * Captures a live MediaStream composed of the runtime canvas video track and
 * passively tapped Web Audio tracks from the runtime's observed AudioContexts.
 *
 * When `options.fps` is omitted, calls event-driven `canvas.captureStream()` so
 * Chromium captures every rendered canvas frame 1:1 without the 16.67ms timer
 * beat-aliasing that drops ~15-20% of jittered 60fps emulator frames.
 */
export function captureRuntimeMediaStream(
  getCanvas: () => HTMLCanvasElement | null,
  audioDiagnostics: RuntimeAudioDiagnosticsController,
  options?: {
    fps?: number;
    createProxy?: (source: HTMLCanvasElement, maxFps: number) => RuntimeStreamProxy | null;
  },
): RuntimeMediaStreamHandleV1 | null {
  const canvas = getCanvas() as CaptureCanvas | null;
  if (!canvas || typeof canvas.captureStream !== "function") {
    return null;
  }
  const explicitFps = typeof options?.fps === "number" && Number.isFinite(options.fps)
    ? Math.max(MIN_CAPTURE_FPS, Math.min(MAX_CAPTURE_FPS, Math.round(options.fps)))
    : null;
  const maxFps = explicitFps ?? DEFAULT_PROXY_MAX_FPS;
  const captureFrom = (target: CaptureCanvas): MediaStream =>
    explicitFps !== null
      ? target.captureStream!(explicitFps)
      : target.captureStream!();

  const streamProxy = options?.createProxy?.(canvas, maxFps) ?? maybeCreateStreamProxyCanvas(canvas, maxFps);
  const captureTarget = (streamProxy ? streamProxy.canvas : canvas) as CaptureCanvas;
  const videoStream = captureFrom(captureTarget);
  const videoTracks = videoStream.getVideoTracks();
  if (videoTracks.length === 0) {
    streamProxy?.stop();
    return null;
  }
  const stream = typeof MediaStream === "function" ? new MediaStream(videoTracks) : videoStream;

  const audioTap = audioDiagnostics.attachMediaStreamTap((track) => {
    try {
      if (typeof stream.addTrack === "function" && !stream.getTracks().includes(track)) {
        stream.addTrack(track);
      }
    } catch { /* Late audio track attach must not disrupt active stream. */ }
  });
  for (const track of audioTap.tracks) {
    if (typeof stream.addTrack === "function" && !stream.getTracks().includes(track)) {
      stream.addTrack(track);
    }
  }

  let stopped = false;
  return {
    stream,
    getVideoMetadata(): RuntimeMediaVideoMetadataV1 {
      return streamProxy ? streamProxy.getVideoMetadata() : {displayAspect: null, chromaAligned2x: false};
    },
    stop() {
      if (stopped) {return;}
      stopped = true;
      streamProxy?.stop();
      audioTap.stop();
      for (const track of videoTracks) {
        try {track.stop();} catch { /* Best-effort track teardown. */ }
      }
    },
  };
}

export function createProxyFrameGate(targetFps: number): (timestamp?: number) => boolean {
  const targetIntervalMs = 1000 / targetFps;
  const enterIntervalMs = 1000 / (targetFps * HIGH_REFRESH_ENTER_RATIO);
  const exitIntervalMs = 1000 / (targetFps * HIGH_REFRESH_EXIT_RATIO);
  const leadMs = Math.min(ACCUMULATOR_LEAD_MS, targetIntervalMs * 0.1);
  let lastTs: number | null = null;
  let smoothedRafMs = targetIntervalMs;
  let sampleCount = 0;
  let highRefresh = false;
  let accumulatorMs = 0;

  return (timestamp?: number) => {
    if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) {
      return true;
    }
    if (lastTs === null) {
      lastTs = timestamp;
      return true;
    }
    const dt = timestamp - lastTs;
    if (dt <= 0) {
      return false;
    }
    lastTs = timestamp;
    if (dt >= MIN_VALID_RAF_DELTA_MS && dt <= MAX_VALID_RAF_DELTA_MS) {
      smoothedRafMs = sampleCount === 0
        ? dt
        : smoothedRafMs * (1 - REFRESH_EMA_ALPHA) + dt * REFRESH_EMA_ALPHA;
      sampleCount += 1;
      if (sampleCount >= REFRESH_WARMUP_SAMPLES) {
        if (!highRefresh && smoothedRafMs <= enterIntervalMs) {
          highRefresh = true;
          accumulatorMs = 0;
        } else if (highRefresh && smoothedRafMs >= exitIntervalMs) {
          highRefresh = false;
          accumulatorMs = 0;
        }
      }
    }
    if (!highRefresh) {
      return true;
    }
    if (dt > MAX_VALID_RAF_DELTA_MS) {
      accumulatorMs = 0;
      return true;
    }
    accumulatorMs += Math.min(dt, targetIntervalMs);
    if (accumulatorMs + leadMs < targetIntervalMs) {
      return false;
    }
    accumulatorMs = Math.max(-leadMs, Math.min(accumulatorMs - targetIntervalMs, targetIntervalMs));
    return true;
  };
}

function maybeCreateStreamProxyCanvas(
  source: CaptureCanvas,
  maxFps: number,
): RuntimeStreamProxy | null {
  const initial = resolveStreamProxyDimensions(source.width, source.height);
  if (!initial) {
    return null;
  }
  const doc = source.ownerDocument;
  const win = doc?.defaultView;
  if (!doc || !win || typeof win.requestAnimationFrame !== "function") {
    return null;
  }
  const proxy = doc.createElement("canvas") as CaptureCanvas;
  if (typeof proxy.captureStream !== "function") {
    return null;
  }
  const ctx = proxy.getContext("2d", {alpha: false, desynchronized: true});
  if (!ctx) {
    return null;
  }
  let chromaAligned2x = initial.chromaAligned2x;
  const paintFrame = () => {
    if (
      !Number.isFinite(source.width) ||
      !Number.isFinite(source.height) ||
      source.width < 2 ||
      source.height < 2
    ) {
      return;
    }
    const resolved = resolveStreamProxyDimensions(source.width, source.height) ?? {
      srcW: Math.max(2, Math.floor(source.width) - (Math.floor(source.width) % 2)),
      srcH: Math.max(2, Math.floor(source.height) - (Math.floor(source.height) % 2)),
      dstW: Math.max(2, Math.floor(source.width) - (Math.floor(source.width) % 2)),
      dstH: Math.max(2, Math.floor(source.height) - (Math.floor(source.height) % 2)),
      scale: 1,
      chromaAligned2x: false,
    };
    chromaAligned2x = resolved.chromaAligned2x;
    if (proxy.width !== resolved.dstW) {proxy.width = resolved.dstW;}
    if (proxy.height !== resolved.dstH) {proxy.height = resolved.dstH;}
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(source, 0, 0, resolved.srcW, resolved.srcH, 0, 0, resolved.dstW, resolved.dstH);
  };
  paintFrame();

  const shouldPaint = createProxyFrameGate(maxFps);
  let rafId = 0;
  let active = true;
  const pump = (timestamp: number) => {
    if (!active) {return;}
    rafId = win.requestAnimationFrame(pump);
    if (shouldPaint(timestamp)) {
      try {
        paintFrame();
      } catch { /* Transient canvas resize/reset must not stop the proxy pump. */ }
    }
  };
  rafId = win.requestAnimationFrame(pump);
  return {
    canvas: proxy,
    getVideoMetadata: () => ({displayAspect: null, chromaAligned2x}),
    stop() {
      active = false;
      if (rafId && typeof win.cancelAnimationFrame === "function") {
        win.cancelAnimationFrame(rafId);
      }
    },
  };
}
