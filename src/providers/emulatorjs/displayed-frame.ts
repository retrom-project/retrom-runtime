export type EmulatorJsDrawViewport = {
  x: number;
  y: number;
  width: number;
  height: number;
  canvasWidth: number;
  canvasHeight: number;
};

type TrackableWebGlContext = {
  FRAMEBUFFER?: number;
  DRAW_FRAMEBUFFER?: number;
  bindFramebuffer?: (target: number, framebuffer: unknown) => void;
  viewport?: (x: number, y: number, width: number, height: number) => void;
  drawArrays?: (...args: unknown[]) => void;
  drawElements?: (...args: unknown[]) => void;
};

const MIN_TRACKED_VIEWPORT_SIDE = 64;
const drawViewports = new WeakMap<HTMLCanvasElement, EmulatorJsDrawViewport>();
const trackedContexts = new WeakSet<object>();

export function getEmulatorJsDrawViewport(canvas: HTMLCanvasElement): EmulatorJsDrawViewport | null {
  return drawViewports.get(canvas) ?? null;
}

function attachViewportTracker(canvas: HTMLCanvasElement, ctx: unknown) {
  if (!ctx || typeof ctx !== "object" || trackedContexts.has(ctx)) {return;}
  const gl = ctx as TrackableWebGlContext;
  if (typeof gl.viewport !== "function" || typeof gl.bindFramebuffer !== "function") {return;}
  trackedContexts.add(ctx);

  let boundFbo: unknown = null;
  let currentVp = {x: 0, y: 0, width: canvas.width, height: canvas.height};
  const origBindFramebuffer = gl.bindFramebuffer.bind(gl);
  const origViewport = gl.viewport.bind(gl);

  gl.bindFramebuffer = (target: number, framebuffer: unknown) => {
    if (target === gl.FRAMEBUFFER || (gl.DRAW_FRAMEBUFFER !== undefined && target === gl.DRAW_FRAMEBUFFER)) {
      boundFbo = framebuffer ?? null;
    }
    return origBindFramebuffer(target, framebuffer);
  };
  gl.viewport = (x: number, y: number, width: number, height: number) => {
    currentVp = {x, y, width, height};
    return origViewport(x, y, width, height);
  };

  const recordDraw = () => {
    if (
      boundFbo === null &&
      currentVp.width >= MIN_TRACKED_VIEWPORT_SIDE &&
      currentVp.height >= MIN_TRACKED_VIEWPORT_SIDE &&
      canvas.width > 0 &&
      canvas.height > 0
    ) {
      drawViewports.set(canvas, {
        ...currentVp,
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
      });
    }
  };
  if (typeof gl.drawArrays === "function") {
    const origDrawArrays = gl.drawArrays.bind(gl);
    gl.drawArrays = (...args: unknown[]) => {
      recordDraw();
      return origDrawArrays(...args);
    };
  }
  if (typeof gl.drawElements === "function") {
    const origDrawElements = gl.drawElements.bind(gl);
    gl.drawElements = (...args: unknown[]) => {
      recordDraw();
      return origDrawElements(...args);
    };
  }
}

/**
 * Keep the presented frame readable when screenshot capture runs after pause,
 * and record each default-FBO draw viewport so the multiplayer stream proxy can
 * extract exact native 2D pixel grids without end-of-frame viewport resets.
 */
export function retainEmulatorJsDisplayedFrame(runtimeWindow: Window) {
  const prototype = (runtimeWindow as Window & typeof globalThis).HTMLCanvasElement.prototype;
  const previous = Object.getOwnPropertyDescriptor(prototype, "getContext")!;
  const getContext = prototype.getContext;
  Object.defineProperty(prototype, "getContext", {
    ...previous,
    value(this: HTMLCanvasElement, kind: string, options?: unknown) {
      if (this?.dataset?.retromStreamProxy === "true") {
        return Reflect.apply(getContext, this, [kind, options]);
      }
      const webgl = kind === "webgl" || kind === "webgl2" || kind === "experimental-webgl";
      const attributes = options && typeof options === "object" ? options : {};
      const ctx = Reflect.apply(getContext, this, [kind, webgl ? {...attributes, preserveDrawingBuffer: true} : options]);
      if (webgl && ctx) {attachViewportTracker(this, ctx);}
      return ctx;
    },
  });
  return () => Object.defineProperty(prototype, "getContext", previous);
}
