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
  const videoStream = hasExplicitFps
    ? canvas.captureStream(Math.max(MIN_CAPTURE_FPS, Math.min(MAX_CAPTURE_FPS, Math.round(options.fps!))))
    : canvas.captureStream();
  const videoTracks = videoStream.getVideoTracks();
  if (videoTracks.length === 0) {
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
      audioTap.stop();
      for (const track of videoTracks) {
        try {track.stop();} catch { /* Best-effort track teardown. */ }
      }
    },
  };
}
