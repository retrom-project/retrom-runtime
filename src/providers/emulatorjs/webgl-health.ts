import {RuntimeFailureError} from "../../provider/failure.js";

const webglContextKinds = new Set(["webgl", "webgl2", "experimental-webgl"]);
const fatalWebGLNativeLog =
  /\[EMSCRIPTEN\/WebGL\]\s*Failed to initialize webgl\b|\[Video\]\s*Cannot open video driver\b|Fatal error received in:\s*"video_driver_init_internal\(\)"|\bGlad failed to load\b/iu;

type CanvasWindow = Window & typeof globalThis;
type WebGLCreationErrorEvent = Event & {statusMessage?: string};

export type WebGLHealthObserver = {
  observeNativeLine(line: string): void;
  disarm(): void;
  cleanup(): void;
};

/** Detect WebGL context initialization failure and runtime context loss without waiting for startup timeout. */
export function installEmulatorJsWebGLHealth(
  runtimeWindow: Window,
  onFailure: (error: RuntimeFailureError) => void,
): WebGLHealthObserver {
  const target = runtimeWindow as CanvasWindow;
  const prototype = target.HTMLCanvasElement.prototype;
  const previous = Object.getOwnPropertyDescriptor(prototype, "getContext")!;
  const getContext = prototype.getContext;
  const creationErrors = new WeakMap<HTMLCanvasElement, string>();
  const pendingFailures = new Map<HTMLCanvasElement, string>();
  let active = true;
  let restored = false;
  let lastCreationError = "";

  const emitFailure = (code: string, diagnostics: string[]) => {
    if (!active) {return;}
    active = false;
    pendingFailures.clear();
    onFailure(new RuntimeFailureError(code, "CORE", diagnostics));
  };

  const onCreationError = (event: Event) => {
    if (!active) {return;}
    const message = ((event as WebGLCreationErrorEvent).statusMessage ?? "").trim();
    if (!message) {return;}
    lastCreationError = message;
    if (event.target instanceof target.HTMLCanvasElement) {creationErrors.set(event.target, message);}
  };

  const onContextLost = (event: Event) => {
    if (!active) {return;}
    if (!(event.target instanceof target.HTMLCanvasElement) || !event.target.isConnected) {return;}
    emitFailure("PLAYER_WEBGL_CONTEXT_LOST", ["WebGL context lost."]);
  };

  const flushPendingFailure = (canvas: HTMLCanvasElement) => {
    if (!active) {return;}
    const kind = pendingFailures.get(canvas);
    if (!kind) {return;}
    pendingFailures.delete(canvas);
    const detail = creationErrors.get(canvas) || lastCreationError;
    const message = detail
      ? `${kind === "webgl2" ? "WebGL2" : "WebGL"} context unavailable: ${detail}`
      : `${kind === "webgl2" ? "WebGL2" : "WebGL"} context unavailable (blocked or unsupported by browser GPU).`;
    emitFailure("PLAYER_WEBGL_UNAVAILABLE", [message]);
  };

  target.document.addEventListener("webglcontextcreationerror", onCreationError, true);
  target.document.addEventListener("webglcontextlost", onContextLost, true);

  Object.defineProperty(prototype, "getContext", {
    ...previous,
    value(this: HTMLCanvasElement, kind: string, options?: unknown) {
      const result = Reflect.apply(getContext, this, [kind, options]);
      if (!active || !webglContextKinds.has(kind) || !this.isConnected) {return result;}
      if (result) {
        pendingFailures.delete(this);
        return result;
      }
      if (!pendingFailures.has(this)) {
        pendingFailures.set(this, kind);
        queueMicrotask(() => flushPendingFailure(this));
      }
      return result;
    },
  });

  return {
    observeNativeLine(line: string) {
      if (!active) {return;}
      for (const part of line.split(/\r?\n/u)) {
        const trimmed = part.trim();
        if (!fatalWebGLNativeLog.test(trimmed)) {continue;}
        const diagnostics = [trimmed];
        if (lastCreationError && !trimmed.includes(lastCreationError)) {
          diagnostics.push(`WebGL context creation error: ${lastCreationError}`);
        }
        emitFailure("PLAYER_WEBGL_UNAVAILABLE", diagnostics);
        return;
      }
    },
    disarm() {
      active = false;
      pendingFailures.clear();
    },
    cleanup() {
      active = false;
      pendingFailures.clear();
      target.document.removeEventListener("webglcontextcreationerror", onCreationError, true);
      target.document.removeEventListener("webglcontextlost", onContextLost, true);
      if (!restored) {
        restored = true;
        Object.defineProperty(prototype, "getContext", previous);
      }
    },
  };
}
