import {RuntimeFailureError} from "../../provider/failure.js";

const webglContextKinds = new Set(["webgl", "webgl2", "experimental-webgl"]);
const fatalWebGLNativeLog =
  /\[EMSCRIPTEN\/WebGL\]\s*Failed to initialize webgl\b|\[Video\]\s*Cannot open video driver\b|Fatal error received in:\s*"video_driver_init_internal\(\)"|\bGlad failed to load\b/iu;

type FrontendInstance = {
  supportsWebgl2?: boolean;
  getCore?: () => string;
  requiresWebGL2?: (core: string) => boolean;
  localization?: (key: string) => string;
  startGameError?: (message: string) => void;
};
type FrontendClass = {prototype?: FrontendInstance};
type CanvasWindow = Window & typeof globalThis & {EmulatorJS?: FrontendClass};
type WebGLCreationErrorEvent = Event & {statusMessage?: string};

export type WebGLHealthObserver = {
  observeNativeLine(line: string): void;
  disarm(): void;
  cleanup(): void;
};

function isWebGLUnavailableStartError(instance: FrontendInstance, message: string): boolean {
  if (instance.supportsWebgl2 !== false) {return false;}
  const core = instance.getCore?.() ?? "";
  if (instance.requiresWebGL2?.(core)) {return true;}
  const localized = instance.localization?.("Outdated graphics driver");
  return (typeof localized === "string" && message === localized) || /outdated graphics driver/iu.test(message);
}

function formatWebGLUnavailable(kind: string, detail: string): string {
  const label = kind === "webgl2" ? "WebGL2" : "WebGL";
  return detail
    ? `${label} context unavailable: ${detail}`
    : `${label} context unavailable (blocked or unsupported by browser GPU).`;
}

function observeEmulatorJsStartError(
  target: CanvasWindow,
  onStartError: (instance: FrontendInstance, message: string) => void,
) {
  const previous = Object.getOwnPropertyDescriptor(target, "EmulatorJS");
  const restorations: Array<() => void> = [];
  const wrapped = new WeakSet<FrontendClass>();
  let localValue = previous?.get ? undefined : target.EmulatorJS;

  const wrap = (frontend: FrontendClass | undefined) => {
    const prototype = frontend?.prototype;
    const original = prototype?.startGameError;
    if (!frontend || !prototype || typeof original !== "function" || wrapped.has(frontend)) {return;}
    wrapped.add(frontend);
    prototype.startGameError = function (this: FrontendInstance, message: string) {
      const result = original.call(this, message);
      onStartError(this, typeof message === "string" ? message : String(message ?? ""));
      return result;
    };
    restorations.push(() => {prototype.startGameError = original;});
  };

  wrap(target.EmulatorJS);
  Object.defineProperty(target, "EmulatorJS", {
    configurable: true, enumerable: true,
    get: () => (previous?.get ? previous.get.call(target) : localValue),
    set: (value: FrontendClass | undefined) => {
      if (previous?.set) {previous.set.call(target, value);} else {localValue = value;}
      wrap(previous?.get ? previous.get.call(target) : value);
    },
  });

  return () => {
    for (const restore of restorations.reverse()) {restore();}
    if (previous) {Object.defineProperty(target, "EmulatorJS", previous);}
    else if (localValue !== undefined) {
      Object.defineProperty(target, "EmulatorJS", {configurable: true, writable: true, value: localValue});
    } else {Reflect.deleteProperty(target, "EmulatorJS");}
  };
}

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
    emitFailure("PLAYER_WEBGL_UNAVAILABLE", [formatWebGLUnavailable(kind, detail)]);
  };

  const restoreStartError = observeEmulatorJsStartError(target, (instance, message) => {
    if (!active) {return;}
    if (isWebGLUnavailableStartError(instance, message)) {
      emitFailure("PLAYER_WEBGL_UNAVAILABLE", [formatWebGLUnavailable("webgl2", lastCreationError)]);
      return;
    }
    const trimmed = message.trim();
    emitFailure("PLAYER_RUNTIME_FAILED", trimmed ? [trimmed] : ["EmulatorJS failed to start."]);
  });

  target.document.addEventListener("webglcontextcreationerror", onCreationError, true);
  target.document.addEventListener("webglcontextlost", onContextLost, true);

  Object.defineProperty(prototype, "getContext", {
    ...previous,
    value(this: HTMLCanvasElement, kind: string, options?: unknown) {
      const watchDetachedProbe = active && webglContextKinds.has(kind) && !this.isConnected;
      if (watchDetachedProbe) {this.addEventListener("webglcontextcreationerror", onCreationError, {once: true});}
      let result: RenderingContext | null;
      try {result = Reflect.apply(getContext, this, [kind, options]);}
      finally {if (watchDetachedProbe) {this.removeEventListener("webglcontextcreationerror", onCreationError);}}
      if (!active || !webglContextKinds.has(kind) || !this.isConnected) {return result;}
      if (result) {pendingFailures.delete(this); return result;}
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
        restoreStartError();
        Object.defineProperty(prototype, "getContext", previous);
      }
    },
  };
}
