import {
  createProxyFrameGate,
  resolveStreamProxyDimensions,
  type RuntimeStreamProxy,
} from "../../provider/media-stream-capture.js";
import type {RuntimeMediaVideoMetadataV1, RuntimeVideoModeV1} from "../../provider/module-api.js";
import {isEmulatorJsHighRes3DCore} from "./canvas-resolution-cap.js";
import {getEmulatorJsDrawViewport, type EmulatorJsDrawViewport} from "./displayed-frame.js";
import type {EjsInstance} from "./emulator-instance.js";

/** Non-pixel-art EmulatorJS cores (FMV laserdisc / vector) that must stay on direct capture. */
const EXCLUDED_NATIVE_PIXEL_CORES = new Set(["daphne", "vecx"]);

export type EmulatorJsStreamPlanInput = {
  core: string;
  videoMode: RuntimeVideoModeV1;
  srcW: number;
  srcH: number;
  nativeW?: number;
  nativeH?: number;
  viewport: EmulatorJsDrawViewport | null;
};

export type EmulatorJsStreamPlan =
  | {
    mode: "extract";
    rectX: number;
    rectY: number;
    rectW: number;
    rectH: number;
    dispW: number;
    dispH: number;
    scale: number;
    dstW: number;
    dstH: number;
    displayAspect: number;
    chromaAligned2x: true;
  }
  | {
    mode: "passthrough";
    dstW: number;
    dstH: number;
    displayAspect: null;
    chromaAligned2x: false;
  };

function isPositiveDim(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 2;
}

function alignEven(value: number): number {
  const floored = Math.floor(value);
  return Math.max(2, floored - (floored % 2));
}

function orientNativeDimensions(nativeW: number, nativeH: number, activeAspect: number): [number, number] {
  const w = Math.round(nativeW);
  const h = Math.round(nativeH);
  const directErr = Math.abs(Math.log((w / h) / activeAspect));
  const swappedErr = Math.abs(Math.log((h / w) / activeAspect));
  return swappedErr + 0.05 < directErr ? [h, w] : [w, h];
}

export function shouldUseEmulatorJsPixelStreamProxy(core: string): boolean {
  const normalized = core.replaceAll("-", "_");
  return !isEmulatorJsHighRes3DCore(normalized) && !EXCLUDED_NATIVE_PIXEL_CORES.has(normalized);
}

function resolveActiveViewportRect(
  vp: EmulatorJsDrawViewport | null,
  srcW: number,
  srcH: number,
): {rectX: number; rectY: number; rectW: number; rectH: number} | null {
  if (!vp || vp.width < 2 || vp.height < 2 || vp.canvasWidth !== srcW || vp.canvasHeight !== srcH) {
    return null;
  }
  // Convert WebGL bottom-left viewport origin to top-left texture coordinates.
  const rectX = vp.x;
  const rectY = srcH - (vp.y + vp.height);
  const rectW = vp.width;
  const rectH = vp.height;
  if (rectX < 0 || rectY < 0 || rectX + rectW > srcW || rectY + rectH > srcH) {
    return null;
  }
  return {rectX, rectY, rectW, rectH};
}

function canExtractNativePixelMode(core: string, videoMode: RuntimeVideoModeV1): boolean {
  return shouldUseEmulatorJsPixelStreamProxy(core) && (videoMode === "pixel" || videoMode === "sharp-bilinear");
}

/**
 * Decides whether an EmulatorJS frame can be safely reduced to an exact
 * even-integer upscale of its native 2D pixel grid (e.g. NES 256x224 -> 512x448)
 * or should pass through as even-aligned source pixels.
 */
export function resolveEmulatorJsStreamPlan(input: EmulatorJsStreamPlanInput): EmulatorJsStreamPlan | null {
  if (!isPositiveDim(input.srcW) || !isPositiveDim(input.srcH)) {
    return null;
  }
  const srcW = Math.floor(input.srcW);
  const srcH = Math.floor(input.srcH);
  const passthrough: EmulatorJsStreamPlan = {
    mode: "passthrough",
    dstW: alignEven(srcW),
    dstH: alignEven(srcH),
    displayAspect: null,
    chromaAligned2x: false,
  };
  if (!canExtractNativePixelMode(input.core, input.videoMode) || !isPositiveDim(input.nativeW) || !isPositiveDim(input.nativeH)) {
    return passthrough;
  }
  const rect = resolveActiveViewportRect(input.viewport, srcW, srcH);
  if (!rect) {
    return passthrough;
  }
  const activeAspect = rect.rectW / rect.rectH;
  const [dispW, dispH] = orientNativeDimensions(input.nativeW, input.nativeH, activeAspect);
  const upscaled = resolveStreamProxyDimensions(dispW, dispH);
  const minScale = input.videoMode === "sharp-bilinear" ? 2 : 1;
  if (!upscaled?.chromaAligned2x || rect.rectW < dispW * minScale || rect.rectH < dispH * minScale) {
    return passthrough;
  }
  return {
    mode: "extract",
    ...rect,
    dispW,
    dispH,
    scale: upscaled.scale,
    dstW: upscaled.dstW,
    dstH: upscaled.dstH,
    displayAspect: activeAspect,
    chromaAligned2x: true,
  };
}

const VERTEX_SHADER_SRC = `
attribute vec2 a_pos;
attribute vec2 a_uv;
varying vec2 v_uv;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
  v_uv = a_uv;
}
`;

const FRAGMENT_SHADER_SRC = `
precision highp float;
uniform sampler2D u_src;
uniform vec2 u_srcSize;
uniform vec2 u_dstSize;
uniform vec4 u_rect;
uniform vec2 u_natSize;
uniform float u_scale;
uniform int u_extract;
varying vec2 v_uv;
void main() {
  vec2 px = floor(v_uv * u_dstSize);
  vec2 uv;
  if (u_extract == 1) {
    vec2 nat = floor(px / u_scale);
    vec2 srcPx = u_rect.xy + (nat + 0.5) * (u_rect.zw / u_natSize);
    uv = (floor(srcPx) + 0.5) / u_srcSize;
  } else {
    uv = (px + 0.5) / u_srcSize;
  }
  gl_FragColor = vec4(texture2D(u_src, uv).rgb, 1.0);
}
`;

type ProxyGlResources = {
  program: WebGLProgram;
  buffer: WebGLBuffer;
  texture: WebGLTexture;
  texSrcW: number;
  texSrcH: number;
  uSrcSize: WebGLUniformLocation | null;
  uDstSize: WebGLUniformLocation | null;
  uRect: WebGLUniformLocation | null;
  uNatSize: WebGLUniformLocation | null;
  uScale: WebGLUniformLocation | null;
  uExtract: WebGLUniformLocation | null;
};

function compileGlShader(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) {return null;}
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function initProxyGlResources(gl: WebGLRenderingContext | WebGL2RenderingContext): ProxyGlResources | null {
  const vs = compileGlShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
  const fs = compileGlShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
  if (!vs || !fs) {
    if (vs) {gl.deleteShader(vs);}
    if (fs) {gl.deleteShader(fs);}
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  const buffer = gl.createBuffer();
  const texture = gl.createTexture();
  if (!buffer || !texture) {
    if (buffer) {gl.deleteBuffer(buffer);}
    if (texture) {gl.deleteTexture(texture);}
    gl.deleteProgram(program);
    return null;
  }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, 1, 0, 0, 1, 1, 1, 0, -1, -1, 0, 1, 1, -1, 1, 1]),
    gl.STATIC_DRAW,
  );
  const posLoc = gl.getAttribLocation(program, "a_pos");
  const uvLoc = gl.getAttribLocation(program, "a_uv");
  gl.enableVertexAttribArray(posLoc);
  gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 16, 0);
  gl.enableVertexAttribArray(uvLoc);
  gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 16, 8);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.uniform1i(gl.getUniformLocation(program, "u_src"), 0);
  return {
    program,
    buffer,
    texture,
    texSrcW: 0,
    texSrcH: 0,
    uSrcSize: gl.getUniformLocation(program, "u_srcSize"),
    uDstSize: gl.getUniformLocation(program, "u_dstSize"),
    uRect: gl.getUniformLocation(program, "u_rect"),
    uNatSize: gl.getUniformLocation(program, "u_natSize"),
    uScale: gl.getUniformLocation(program, "u_scale"),
    uExtract: gl.getUniformLocation(program, "u_extract"),
  };
}

function isRealGl(ctx: unknown): ctx is WebGLRenderingContext | WebGL2RenderingContext {
  return Boolean(
    ctx &&
    typeof (ctx as WebGLRenderingContext).createShader === "function" &&
    typeof (ctx as WebGLRenderingContext).texImage2D === "function" &&
    typeof (ctx as WebGLRenderingContext).texSubImage2D === "function",
  );
}

function planSignature(plan: EmulatorJsStreamPlan): string {
  return plan.mode === "extract"
    ? `e:${plan.rectX},${plan.rectY},${plan.rectW},${plan.rectH}:${plan.dispW}x${plan.dispH}:${plan.dstW}x${plan.dstH}`
    : `p:${plan.dstW}x${plan.dstH}`;
}

export function createEmulatorJsStreamProxy(
  source: HTMLCanvasElement,
  maxFps: number,
  options: {
    core: string;
    getInstance: () => EjsInstance | null;
    getVideoMode: () => RuntimeVideoModeV1;
  },
): RuntimeStreamProxy | null {
  if (!shouldUseEmulatorJsPixelStreamProxy(options.core)) {
    return null;
  }
  const doc = source.ownerDocument;
  const win = doc?.defaultView;
  if (!doc || !win || typeof win.requestAnimationFrame !== "function") {
    return null;
  }
  const proxy = doc.createElement("canvas");
  if (typeof (proxy as HTMLCanvasElement & {captureStream?: unknown}).captureStream !== "function") {
    return null;
  }
  proxy.dataset.retromStreamProxy = "true";
  const attrs: WebGLContextAttributes = {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: "high-performance",
  };
  const gl = proxy.getContext("webgl2", attrs) ?? proxy.getContext("webgl", attrs);
  if (!isRealGl(gl)) {
    return null;
  }
  let resources = initProxyGlResources(gl);
  if (!resources) {
    return null;
  }

  let metadata: RuntimeMediaVideoMetadataV1 = {displayAspect: null, chromaAligned2x: false};
  let lastFrameNum: number | null = null;
  let lastPlanSig = "";
  let active = true;
  let rafId = 0;
  const fallbackGate = createProxyFrameGate(maxFps);

  const computePlan = (): EmulatorJsStreamPlan | null => {
    const manager = options.getInstance()?.gameManager;
    return resolveEmulatorJsStreamPlan({
      core: options.core,
      videoMode: options.getVideoMode(),
      srcW: source.width,
      srcH: source.height,
      nativeW: manager?.getVideoDimensions?.("width"),
      nativeH: manager?.getVideoDimensions?.("height"),
      viewport: getEmulatorJsDrawViewport(source),
    });
  };

  const paintPlan = (plan: EmulatorJsStreamPlan): boolean => {
    if (!resources || gl.isContextLost()) {return false;}
    const srcW = source.width;
    const srcH = source.height;
    if (srcW < 2 || srcH < 2) {return false;}
    if (proxy.width !== plan.dstW) {proxy.width = plan.dstW;}
    if (proxy.height !== plan.dstH) {proxy.height = plan.dstH;}
    metadata = {displayAspect: plan.displayAspect, chromaAligned2x: plan.chromaAligned2x};
    gl.viewport(0, 0, plan.dstW, plan.dstH);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, resources.texture);
    try {
      if (resources.texSrcW === srcW && resources.texSrcH === srcH) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
        resources.texSrcW = srcW;
        resources.texSrcH = srcH;
      }
    } catch (error) {
      resources.texSrcW = 0;
      resources.texSrcH = 0;
      throw error;
    }
    gl.useProgram(resources.program);
    gl.uniform2f(resources.uSrcSize, srcW, srcH);
    gl.uniform2f(resources.uDstSize, plan.dstW, plan.dstH);
    if (plan.mode === "extract") {
      gl.uniform4f(resources.uRect, plan.rectX, plan.rectY, plan.rectW, plan.rectH);
      gl.uniform2f(resources.uNatSize, plan.dispW, plan.dispH);
      gl.uniform1f(resources.uScale, plan.scale);
      gl.uniform1i(resources.uExtract, 1);
    } else {
      gl.uniform1i(resources.uExtract, 0);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return true;
  };

  const onContextLost = (event: Event) => {
    event.preventDefault();
    resources = null;
  };
  const onContextRestored = () => {
    if (active) {
      resources = initProxyGlResources(gl);
      lastPlanSig = "";
    }
  };
  proxy.addEventListener("webglcontextlost", onContextLost);
  proxy.addEventListener("webglcontextrestored", onContextRestored);

  const initialPlan = computePlan();
  if (initialPlan) {
    try {
      if (paintPlan(initialPlan)) {
        lastPlanSig = planSignature(initialPlan);
      }
    } catch { /* Initial frame may wait for first core render. */ }
  }

  const pump = (timestamp: number) => {
    if (!active) {return;}
    rafId = win.requestAnimationFrame(pump);
    const plan = computePlan();
    if (!plan) {return;}
    const sig = planSignature(plan);
    const frameNum = options.getInstance()?.gameManager?.getFrameNum?.();
    const hasFrameNum = typeof frameNum === "number" && Number.isFinite(frameNum);
    if (sig === lastPlanSig) {
      if (hasFrameNum) {
        if (frameNum === lastFrameNum) {return;}
      } else if (!fallbackGate(timestamp)) {
        return;
      }
    }
    try {
      if (paintPlan(plan)) {
        lastPlanSig = sig;
        if (hasFrameNum) {lastFrameNum = frameNum;}
      }
    } catch { /* Transient canvas resize must not stop the proxy pump. */ }
  };
  rafId = win.requestAnimationFrame(pump);

  return {
    canvas: proxy,
    getVideoMetadata: () => metadata,
    stop() {
      active = false;
      if (rafId && typeof win.cancelAnimationFrame === "function") {
        win.cancelAnimationFrame(rafId);
      }
      proxy.removeEventListener("webglcontextlost", onContextLost);
      proxy.removeEventListener("webglcontextrestored", onContextRestored);
      const res = resources;
      resources = null;
      if (res && !gl.isContextLost()) {
        gl.deleteTexture(res.texture);
        gl.deleteBuffer(res.buffer);
        gl.deleteProgram(res.program);
      }
    },
  };
}
