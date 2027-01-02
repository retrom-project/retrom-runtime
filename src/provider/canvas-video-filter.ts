import type {RuntimeVideoModeV1} from "./module-api.js";
import {linkWebGlProgram} from "./webgl-program.js";

export const filterVideoModes = ["original", "pixel", "smooth", "sharp-bilinear", "adaptive-sharpen"] as const;

type ShaderVideoMode = "smooth" | "sharp-bilinear" | "adaptive-sharpen";

type CompiledProgram = {
  program: WebGLProgram;
  uTexture: WebGLUniformLocation | null;
  uInputSize: WebGLUniformLocation | null;
  uOutputSize: WebGLUniformLocation | null;
};

const VERTEX_SHADER = `#version 300 es
out vec2 vUv;
void main() {
  const vec2 pos[3] = vec2[](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
  vec2 p = pos[gl_VertexID];
  gl_Position = vec4(p, 0.0, 1.0);
  vUv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
}
`;

const FRAGMENT_SHADERS: Readonly<Record<ShaderVideoMode, string>> = {
  "sharp-bilinear": `#version 300 es
precision highp float;
uniform sampler2D uTexture;
uniform vec2 uInputSize;
uniform vec2 uOutputSize;
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec2 sourceSize = max(uInputSize, vec2(1.0));
  vec2 outputScale = max(floor(uOutputSize / sourceSize), vec2(1.0));
  vec2 texel = vUv * sourceSize;
  vec2 center = floor(texel) + vec2(0.5);
  vec2 centerDistance = texel - center;
  vec2 linearRegion = vec2(0.5) - vec2(0.5) / outputScale;
  vec2 offset = (centerDistance - clamp(centerDistance, -linearRegion, linearRegion)) * outputScale;
  vec2 coordinate = (center + offset) / sourceSize;
  fragColor = vec4(texture(uTexture, coordinate).rgb, 1.0);
}
`,
  "adaptive-sharpen": `#version 300 es
precision highp float;
uniform sampler2D uTexture;
uniform vec2 uInputSize;
uniform vec2 uOutputSize;
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec2 texel = vec2(1.0) / max(uInputSize, vec2(1.0));
  vec4 center = texture(uTexture, vUv);
  vec3 north = texture(uTexture, vUv + vec2(0.0, -texel.y)).rgb;
  vec3 south = texture(uTexture, vUv + vec2(0.0, texel.y)).rgb;
  vec3 west = texture(uTexture, vUv + vec2(-texel.x, 0.0)).rgb;
  vec3 east = texture(uTexture, vUv + vec2(texel.x, 0.0)).rgb;
  vec3 detail = center.rgb * 4.0 - north - south - west - east;
  float contrast = max(max(abs(detail.r), abs(detail.g)), abs(detail.b));
  float strength = mix(0.24, 0.12, smoothstep(0.20, 0.75, contrast));
  fragColor = vec4(clamp(center.rgb + detail * strength, 0.0, 1.0), 1.0);
}
`,
  smooth: `#version 300 es
precision highp float;
uniform sampler2D uTexture;
uniform vec2 uInputSize;
uniform vec2 uOutputSize;
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec2 texSize = max(uInputSize, vec2(1.0));
  vec2 invTexSize = 1.0 / texSize;
  vec2 samplePos = vUv * texSize;
  vec2 texPos1 = floor(samplePos - 0.5) + 0.5;
  vec2 f = samplePos - texPos1;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2;
  vec2 offset12 = w2 / max(w12, vec2(1e-5));
  vec2 minUv = 0.5 * invTexSize;
  vec2 maxUv = 1.0 - minUv;
  vec2 texPos0 = clamp((texPos1 - 1.0) * invTexSize, minUv, maxUv);
  vec2 texPos3 = clamp((texPos1 + 2.0) * invTexSize, minUv, maxUv);
  vec2 texPos12 = clamp((texPos1 + offset12) * invTexSize, minUv, maxUv);
  vec4 acc = vec4(0.0);
  acc += texture(uTexture, vec2(texPos12.x, texPos0.y)) * (w12.x * w0.y);
  acc += texture(uTexture, vec2(texPos0.x, texPos12.y)) * (w0.x * w12.y);
  acc += texture(uTexture, vec2(texPos12.x, texPos12.y)) * (w12.x * w12.y);
  acc += texture(uTexture, vec2(texPos3.x, texPos12.y)) * (w3.x * w12.y);
  acc += texture(uTexture, vec2(texPos12.x, texPos3.y)) * (w12.x * w3.y);
  float weight = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
  fragColor = vec4(clamp(acc.rgb / max(weight, 1e-5), 0.0, 1.0), 1.0);
}
`,
};

/** WebGL/WebGPU cores without preserveDrawingBuffer cannot be safely re-sampled asynchronously. */
const UNSAFE_OVERLAY_TARGETS = new Set<string>([
  "butterscotch-gamemaker",
  "flash-ruffle",
  "love2d",
  "majiro",
  "n2system",
  "play-ps2",
  "ppsspp",
  "qlie",
]);

export function supportsCanvasVideoFilter(targetId: string, frameMode: string): boolean {
  return frameMode !== "ISOLATED_ORIGIN_RESOURCE" && !UNSAFE_OVERLAY_TARGETS.has(targetId);
}

/**
 * Lightweight WebGL2 display post-processing overlay shared across retrom-runtime cores.
 * Zero overhead in `original` and `pixel` modes; falls back cleanly to CSS image-rendering
 * whenever WebGL2 is unavailable or context is lost.
 */
export class CanvasVideoFilterController {
  private source: HTMLCanvasElement | null = null;
  private overlay: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private texture: WebGLTexture | null = null;
  private programs = new Map<ShaderVideoMode, CompiledProgram>();
  private mode: RuntimeVideoModeV1 = "original";
  private rafId: number | null = null;
  private rafWindow: Window | null = null;
  private contextLostHandler: ((event: Event) => void) | null = null;
  private restoredParentPosition: {element: HTMLElement; previous: string} | null = null;

  get activeMode(): RuntimeVideoModeV1 {return this.mode;}
  get isWebGlActive(): boolean {return this.gl !== null && this.overlay !== null;}

  apply(canvas: HTMLCanvasElement, mode: RuntimeVideoModeV1, allowWebGl = true): void {
    this.mode = mode;
    if (!isShaderMode(mode) || !allowWebGl) {
      this.teardownOverlay();
      applyCssImageRendering(canvas, mode);
      return;
    }
    applyCssImageRendering(canvas, mode);
    if (this.source !== canvas || !this.gl || !this.overlay) {
      this.teardownOverlay();
      if (!this.mountOverlay(canvas)) {return;}
    }
    if (!this.ensureProgram(mode)) {
      this.teardownOverlay();
      return;
    }
    this.overlay!.dataset.retromVideoFilter = mode;
    this.renderFrame();
    this.scheduleNextFrame();
  }

  dispose(): void {
    this.teardownOverlay();
    this.mode = "original";
  }

  private mountOverlay(source: HTMLCanvasElement): boolean {
    const parent = source.parentElement;
    const doc = source.ownerDocument;
    const win = doc.defaultView;
    if (!parent || !win) {return false;}
    const overlay = doc.createElement("canvas");
    overlay.dataset.retromVideoFilter = this.mode;
    overlay.setAttribute("aria-hidden", "true");
    styleOverlayBase(overlay);
    const gl = overlay.getContext("webgl2", {
      alpha: false, antialias: false, depth: false, stencil: false,
      preserveDrawingBuffer: false, powerPreference: "high-performance",
    });
    if (!gl) {return false;}
    const texture = gl.createTexture();
    if (!texture) {loseContext(gl); return false;}
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    const computedPosition = win.getComputedStyle?.(parent)?.position;
    if (computedPosition === "static") {
      this.restoredParentPosition = {element: parent, previous: parent.style.position};
      parent.style.position = "relative";
    }
    source.insertAdjacentElement("afterend", overlay);

    const onContextLost = (event: Event) => {
      event.preventDefault();
      this.teardownOverlay();
    };
    overlay.addEventListener("webglcontextlost", onContextLost);
    this.source = source;
    this.overlay = overlay;
    this.gl = gl;
    this.texture = texture;
    this.rafWindow = win;
    this.contextLostHandler = onContextLost;
    return true;
  }

  private ensureProgram(mode: ShaderVideoMode): CompiledProgram | null {
    const existing = this.programs.get(mode);
    if (existing) {return existing;}
    const gl = this.gl;
    if (!gl) {return null;}
    const compiled = compileProgram(gl, VERTEX_SHADER, FRAGMENT_SHADERS[mode]);
    if (!compiled) {return null;}
    this.programs.set(mode, compiled);
    return compiled;
  }

  private scheduleNextFrame(): void {
    if (this.rafId !== null || !this.rafWindow || !this.gl) {return;}
    const win = this.rafWindow;
    this.rafId = win.requestAnimationFrame(() => {
      this.rafId = null;
      if (!this.gl || !this.overlay || !this.source) {return;}
      this.renderFrame();
      this.scheduleNextFrame();
    });
  }

  private renderFrame(): void {
    const gl = this.gl, source = this.source, overlay = this.overlay, win = this.rafWindow;
    if (!gl || !source || !overlay || !win || !isShaderMode(this.mode)) {return;}
    if (!source.isConnected || !overlay.isConnected) {this.teardownOverlay(); return;}
    if (source.ownerDocument.hidden || source.width <= 0 || source.height <= 0) {return;}
    const program = this.programs.get(this.mode);
    const size = program ? syncOverlayBounds(source, overlay, win) : null;
    if (!program || !size) {return;}
    try {
      gl.viewport(0, 0, size.outW, size.outH);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.useProgram(program.program);
      gl.uniform1i(program.uTexture, 0);
      gl.uniform2f(program.uInputSize, source.width, source.height);
      gl.uniform2f(program.uOutputSize, size.outW, size.outH);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    } catch {
      this.teardownOverlay();
    }
  }

  private teardownOverlay(): void {
    if (this.rafId !== null && this.rafWindow) {
      try {this.rafWindow.cancelAnimationFrame(this.rafId);} catch { /* ignore */ }
    }
    this.rafId = null;
    if (this.overlay && this.contextLostHandler) {
      this.overlay.removeEventListener("webglcontextlost", this.contextLostHandler);
    }
    this.contextLostHandler = null;
    if (this.gl) {
      for (const item of this.programs.values()) {
        try {this.gl.deleteProgram(item.program);} catch { /* ignore */ }
      }
      if (this.texture) {try {this.gl.deleteTexture(this.texture);} catch { /* ignore */ }}
      loseContext(this.gl);
    }
    this.programs.clear();
    this.texture = null;
    this.gl = null;
    this.overlay?.remove();
    this.overlay = null;
    this.source = null;
    this.rafWindow = null;
    if (this.restoredParentPosition) {
      this.restoredParentPosition.element.style.position = this.restoredParentPosition.previous;
      this.restoredParentPosition = null;
    }
  }
}

function syncOverlayBounds(
  source: HTMLCanvasElement,
  overlay: HTMLCanvasElement,
  win: Window,
): {outW: number; outH: number} | null {
  const parent = overlay.parentElement;
  if (!parent) {return null;}
  const sourceRect = source.getBoundingClientRect();
  const parentRect = parent.getBoundingClientRect();
  if (sourceRect.width <= 0 || sourceRect.height <= 0) {return null;}
  const dpr = Math.min(Math.max(win.devicePixelRatio || 1, 1), 3);
  const outW = Math.max(1, Math.round(sourceRect.width * dpr));
  const outH = Math.max(1, Math.round(sourceRect.height * dpr));
  overlay.style.setProperty("left", `${sourceRect.left - parentRect.left}px`, "important");
  overlay.style.setProperty("top", `${sourceRect.top - parentRect.top}px`, "important");
  overlay.style.setProperty("width", `${sourceRect.width}px`, "important");
  overlay.style.setProperty("height", `${sourceRect.height}px`, "important");
  if (overlay.width !== outW) {overlay.width = outW;}
  if (overlay.height !== outH) {overlay.height = outH;}
  return {outW, outH};
}

function isShaderMode(mode: RuntimeVideoModeV1): mode is ShaderVideoMode {
  return mode === "smooth" || mode === "sharp-bilinear" || mode === "adaptive-sharpen";
}

function applyCssImageRendering(canvas: HTMLCanvasElement, mode: RuntimeVideoModeV1): void {
  canvas.style.setProperty("image-rendering", mode === "pixel" ? "pixelated" : "auto", "important");
}

function styleOverlayBase(overlay: HTMLCanvasElement): void {
  overlay.style.setProperty("position", "absolute", "important");
  overlay.style.setProperty("margin", "0", "important");
  overlay.style.setProperty("max-width", "none", "important");
  overlay.style.setProperty("max-height", "none", "important");
  overlay.style.setProperty("pointer-events", "none", "important");
  overlay.style.setProperty("image-rendering", "auto", "important");
  overlay.style.setProperty("z-index", "1", "important");
}

function compileProgram(gl: WebGL2RenderingContext, vertexSrc: string, fragmentSrc: string): CompiledProgram | null {
  const program = linkWebGlProgram(gl, vertexSrc, fragmentSrc);
  if (!program) {return null;}
  return {
    program,
    uTexture: gl.getUniformLocation(program, "uTexture"),
    uInputSize: gl.getUniformLocation(program, "uInputSize"),
    uOutputSize: gl.getUniformLocation(program, "uOutputSize"),
  };
}

function loseContext(gl: WebGL2RenderingContext): void {
  try {gl.getExtension("WEBGL_lose_context")?.loseContext();} catch { /* ignore */ }
}
