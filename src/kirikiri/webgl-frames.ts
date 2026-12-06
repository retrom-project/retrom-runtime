const webglDrawFramebufferTargets = new Set([0x8d40, 0x8ca9]);
const webglPresentMethods = [
  "clear", "drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced", "blitFramebuffer",
] as const;

export function retainDisplayedWebGLFrame(frameWindow: Window, canvas: HTMLCanvasElement) {
  let frameCount = 0;
  let committedThisTurn = false;
  const wrapped = new WeakSet<object>();
  const original = canvas.getContext.bind(canvas);
  canvas.getContext = ((kind: string, attributes?: unknown) => {
    if (["webgl", "webgl2", "experimental-webgl"].includes(kind)) {
      const gl = original(kind as "webgl", { ...(attributes as object ?? {}), preserveDrawingBuffer: true });
      if (gl && typeof gl === "object" && !wrapped.has(gl)) {
        wrapped.add(gl);
        observeWebGLPresents(gl as unknown as Record<string, unknown>, () => {
          if (committedThisTurn) {return;}
          committedThisTurn = true;
          frameCount += 1;
          frameWindow.queueMicrotask(() => {committedThisTurn = false;});
        });
      }
      return gl;
    }
    return original(kind as "2d", attributes as CanvasRenderingContext2DSettings);
  }) as typeof canvas.getContext;
  return {getFrameCount: () => frameCount};
}

function observeWebGLPresents(gl: Record<string, unknown>, onPresent: () => void) {
  let drawFramebuffer: unknown = null;
  const originalBind = gl.bindFramebuffer;
  if (typeof originalBind === "function") {
    gl.bindFramebuffer = function (this: unknown, target: number, framebuffer: unknown, ...rest: unknown[]) {
      if (webglDrawFramebufferTargets.has(target)) {drawFramebuffer = framebuffer ?? null;}
      return (originalBind as (...args: unknown[]) => unknown).call(this, target, framebuffer, ...rest);
    };
  }
  for (const method of webglPresentMethods) {
    const originalMethod = gl[method];
    if (typeof originalMethod !== "function") {continue;}
    gl[method] = function (this: unknown, ...args: unknown[]) {
      if (drawFramebuffer === null) {onPresent();}
      return (originalMethod as (...callArgs: unknown[]) => unknown).apply(this, args);
    };
  }
}
