import type {RuntimeAudioDiagnosticsController} from "./audio-diagnostics.js";
import type {RuntimeMediaStreamHandleV1} from "./module-api.js";

const MIN_CAPTURE_FPS = 15;
const MAX_CAPTURE_FPS = 120;

type CaptureCanvas = HTMLCanvasElement & {
  captureStream?: (frameRequestRate?: number) => MediaStream;
};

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
  options?: { fps?: number },
): RuntimeMediaStreamHandleV1 | null {
  const canvas = getCanvas() as CaptureCanvas | null;
  if (!canvas || typeof canvas.captureStream !== "function") {
    return null;
  }
  const hasExplicitFps = typeof options?.fps === "number" && Number.isFinite(options.fps);
  const captureFrom = (target: CaptureCanvas): MediaStream =>
    hasExplicitFps
      ? target.captureStream!(Math.max(MIN_CAPTURE_FPS, Math.min(MAX_CAPTURE_FPS, Math.round(options.fps!))))
      : target.captureStream!();

  const evenProxy = maybeCreateEvenProxyCanvas(canvas);
  const videoStream = captureFrom(evenProxy ? evenProxy.canvas : canvas);
  const videoTracks = videoStream.getVideoTracks();
  if (videoTracks.length === 0) {
    evenProxy?.stop();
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
    stop() {
      if (stopped) {return;}
      stopped = true;
      evenProxy?.stop();
      audioTap.stop();
      for (const track of videoTracks) {
        try {track.stop();} catch { /* Best-effort track teardown. */ }
      }
    },
  };
}

/**
 * Hardware NV12/YUV420 encoders (notably Windows MediaFoundation HEVC/H.264)
 * reject odd resolutions (e.g. 759x720) at initialization. When the source
 * canvas is already even-aligned we capture zero-copy directly; only when an
 * odd-sized canvas is encountered do we blit 1:1 into an even-aligned proxy.
 */
function maybeCreateEvenProxyCanvas(source: CaptureCanvas): {canvas: CaptureCanvas; stop: () => void} | null {
  const width = source.width;
  const height = source.height;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 2 || height < 2) {
    return null;
  }
  if ((width & 1) === 0 && (height & 1) === 0) {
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
  const syncSize = () => {
    const evenW = Math.max(2, source.width - (source.width % 2));
    const evenH = Math.max(2, source.height - (source.height % 2));
    if (proxy.width !== evenW) {proxy.width = evenW;}
    if (proxy.height !== evenH) {proxy.height = evenH;}
  };
  syncSize();
  ctx.drawImage(source, 0, 0, proxy.width, proxy.height, 0, 0, proxy.width, proxy.height);

  let rafId = 0;
  let active = true;
  const pump = () => {
    if (!active) {return;}
    syncSize();
    ctx.drawImage(source, 0, 0, proxy.width, proxy.height, 0, 0, proxy.width, proxy.height);
    rafId = win.requestAnimationFrame(pump);
  };
  rafId = win.requestAnimationFrame(pump);
  return {
    canvas: proxy,
    stop() {
      active = false;
      if (rafId && typeof win.cancelAnimationFrame === "function") {
        win.cancelAnimationFrame(rafId);
      }
    },
  };
}
