import type {EmscriptenFS} from "./native-saves.js";

export type FramePacer = {
  getFrameCount(): number;
  getPendingFetches(): number;
  setPendingFetches(delta: number): void;
  needsStartupYield(): boolean;
  scheduleStartupYield(cb: () => void): void;
  close(): void;
};

type WasmWithJspi = typeof WebAssembly & {
  Suspending?: new <T extends (...args: never[]) => unknown>(fn: T) => T;
  promising?: <T extends (...args: never[]) => unknown>(fn: T) => (...args: Parameters<T>) => Promise<ReturnType<T>>;
};

export function requireJspi(frameWindow: Window): {
  Suspending: NonNullable<WasmWithJspi["Suspending"]>;
  promising: NonNullable<WasmWithJspi["promising"]>;
} {
  const wasm = ((frameWindow as Window & {WebAssembly?: WasmWithJspi}).WebAssembly ??
    (globalThis as typeof globalThis & {WebAssembly?: WasmWithJspi}).WebAssembly);
  if (!wasm || typeof wasm.Suspending !== "function" || typeof wasm.promising !== "function") {
    throw new Error("RENPY_JSPI_UNSUPPORTED");
  }
  return {Suspending: wasm.Suspending, promising: wasm.promising};
}

/**
 * Forces preserveDrawingBuffer on the target canvas WebGL context (so both Ren'Py's
 * save thumbnail glReadPixels and Retrom's canvas.toBlob never capture black frames)
 * and paces Ren'Py's zero-delay sleep yields to requestAnimationFrame once drawing begins.
 */
export function installRenpyWebGLAndPacing(
  frameWindow: Window,
  canvas: HTMLCanvasElement,
  isStopped: () => boolean,
): FramePacer {
  const win = frameWindow as Window & typeof globalThis & {
    WebGLRenderingContext?: typeof WebGLRenderingContext;
    WebGL2RenderingContext?: typeof WebGL2RenderingContext;
    HTMLCanvasElement: typeof HTMLCanvasElement;
    MessageChannel: typeof MessageChannel;
  };

  const origGetContext = win.HTMLCanvasElement.prototype.getContext;
  win.HTMLCanvasElement.prototype.getContext = function (
    this: HTMLCanvasElement,
    type: string,
    attrs?: Record<string, unknown>,
  ) {
    if (this === canvas && (type === "webgl" || type === "webgl2" || type === "experimental-webgl")) {
      return origGetContext.call(this, type, {...(attrs ?? {}), preserveDrawingBuffer: true});
    }
    return origGetContext.call(this, type, attrs);
  } as typeof origGetContext;

  const realSetTimeout = win.setTimeout.bind(win);
  const realClearTimeout = win.clearTimeout.bind(win);
  const startupYieldBudgetMs = 32;
  const nowMs = () => (typeof win.performance?.now === "function" ? win.performance.now() : Date.now());
  let frameCount = 0;
  let drawn = false;
  let started = false;
  let pendingFetches = 0;
  let raf = 0;
  let fallback = 0;
  let startupRaf = 0;
  let startupFallback = 0;
  let lastBrowserYieldAt = nowMs();
  let nextId = 0x40000000;
  type Entry = {id: number; fn: (...args: unknown[]) => void; args: unknown[]; cancelled: boolean};
  let waiting: Entry[] = [];
  let startupWaiting: Entry[] = [];
  let immediate: Entry[] = [];
  const byId = new Map<number, Entry>();
  const channel = new win.MessageChannel();

  const runList = (list: Entry[]) => {
    for (const entry of list) {
      byId.delete(entry.id);
      if (entry.cancelled || isStopped()) {continue;}
      entry.fn.apply(win, entry.args);
    }
  };
  channel.port1.onmessage = () => {
    const list = immediate;
    immediate = [];
    runList(list);
  };

  const runFrame = (fromRaf: boolean) => {
    if (fromRaf) {if (fallback) {realClearTimeout(fallback);}}
    else if (raf) {win.cancelAnimationFrame(raf);}
    raf = 0;
    fallback = 0;
    drawn = false;
    const list = waiting;
    waiting = [];
    runList(list);
  };

  const runStartupYield = (fromRaf: boolean) => {
    if (fromRaf) {if (startupFallback) {realClearTimeout(startupFallback);}}
    else if (startupRaf) {win.cancelAnimationFrame(startupRaf);}
    startupRaf = 0;
    startupFallback = 0;
    lastBrowserYieldAt = nowMs();
    const list = startupWaiting;
    startupWaiting = [];
    runList(list);
  };

  const enqueueStartupYield = (fn: (...args: unknown[]) => void, args: unknown[] = []): number => {
    const entry: Entry = {id: nextId++, fn, args, cancelled: false};
    startupWaiting.push(entry);
    byId.set(entry.id, entry);
    if (!startupRaf && !startupFallback) {
      if (!win.document.hidden && typeof win.requestAnimationFrame === "function") {
        startupRaf = win.requestAnimationFrame(() => runStartupYield(true));
        startupFallback = realSetTimeout(() => runStartupYield(false), 50);
      } else {
        startupFallback = realSetTimeout(() => runStartupYield(false), 0);
      }
    }
    return entry.id;
  };

  const restoredClears: Array<() => void> = [];
  for (const Ctor of [win.WebGLRenderingContext, win.WebGL2RenderingContext]) {
    if (!Ctor?.prototype?.clear) {continue;}
    const origClear = Ctor.prototype.clear;
    Ctor.prototype.clear = function (this: WebGLRenderingContext | WebGL2RenderingContext, mask: number) {
      if (this.canvas === canvas) {
        drawn = true;
        started = true;
        frameCount += 1;
      }
      return origClear.call(this, mask);
    };
    restoredClears.push(() => {Ctor.prototype.clear = origClear;});
  }

  const origWindowSetTimeout = win.setTimeout;
  const origWindowClearTimeout = win.clearTimeout;
  win.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
    if (typeof fn === "function") {
      const callback = fn as (...cbArgs: unknown[]) => void;
      if (drawn && !(Number(ms) > 4) && !win.document.hidden && pendingFetches === 0) {
        const entry: Entry = {id: nextId++, fn: callback, args, cancelled: false};
        waiting.push(entry);
        byId.set(entry.id, entry);
        if (!raf) {
          raf = win.requestAnimationFrame(() => runFrame(true));
          fallback = realSetTimeout(() => runFrame(false), 250);
        }
        return entry.id;
      }
      if (!started && pendingFetches === 0 && !(Number(ms) > 1)) {
        if (nowMs() - lastBrowserYieldAt >= startupYieldBudgetMs) {
          return enqueueStartupYield(callback, args);
        }
        const entry: Entry = {id: nextId++, fn: callback, args, cancelled: false};
        byId.set(entry.id, entry);
        if (immediate.push(entry) === 1) {channel.port2.postMessage(null);}
        return entry.id;
      }
    }
    return realSetTimeout(fn, ms, ...args);
  }) as typeof win.setTimeout;

  win.clearTimeout = ((id?: number) => {
    if (id !== undefined) {
      const entry = byId.get(id);
      if (entry) {
        entry.cancelled = true;
        byId.delete(id);
        return;
      }
    }
    realClearTimeout(id);
  }) as typeof win.clearTimeout;

  return {
    getFrameCount: () => frameCount,
    getPendingFetches: () => pendingFetches,
    setPendingFetches: (delta: number) => {pendingFetches = Math.max(0, pendingFetches + delta);},
    needsStartupYield: () => !started && nowMs() - lastBrowserYieldAt >= startupYieldBudgetMs,
    scheduleStartupYield: (cb: () => void) => {enqueueStartupYield(cb);},
    close() {
      if (raf) {win.cancelAnimationFrame(raf); raf = 0;}
      if (fallback) {realClearTimeout(fallback); fallback = 0;}
      if (startupRaf) {win.cancelAnimationFrame(startupRaf); startupRaf = 0;}
      if (startupFallback) {realClearTimeout(startupFallback); startupFallback = 0;}
      for (const entry of byId.values()) {entry.cancelled = true;}
      byId.clear();
      waiting = [];
      startupWaiting = [];
      immediate = [];
      channel.port1.close();
      channel.port2.close();
      win.setTimeout = origWindowSetTimeout;
      win.clearTimeout = origWindowClearTimeout;
      win.HTMLCanvasElement.prototype.getContext = origGetContext;
      for (const restore of restoredClears) {restore();}
    },
  };
}

export function createRenpyTextInputOverlay(doc: Document, surface: HTMLElement) {
  const wrap = doc.createElement("div");
  Object.assign(wrap.style, {
    position: "absolute", top: "16px", left: "50%", transform: "translateX(-50%)",
    width: "min(520px, 85%)", padding: "12px 16px", borderRadius: "8px",
    background: "rgba(12, 12, 16, 0.9)", color: "#f3f4f6", display: "none", zIndex: "20",
    fontFamily: "sans-serif", boxShadow: "0 8px 24px rgba(0,0,0,0.45)",
  });
  const form = doc.createElement("form");
  const promptEl = doc.createElement("div");
  Object.assign(promptEl.style, {marginBottom: "8px", fontSize: "15px"});
  const inputEl = doc.createElement("input");
  Object.assign(inputEl.style, {
    width: "100%", padding: "8px 10px", fontSize: "16px", boxSizing: "border-box",
    background: "#1f2937", color: "#fff", border: "1px solid #4b5563", borderRadius: "4px",
  });
  form.append(promptEl, inputEl);
  wrap.append(form);
  surface.append(wrap);

  let allow: string | null = null;
  let exclude: string | null = null;
  const host = doc.defaultView as Window & {inputResult?: string | null};
  host.inputResult = null;

  for (const ev of ["keydown", "keyup", "keypress", "mousedown", "mouseup", "pointerdown", "pointerup"]) {
    wrap.addEventListener(ev, e => e.stopPropagation());
  }
  inputEl.addEventListener("input", () => {
    let filtered = "";
    for (const ch of inputEl.value) {
      if (allow && !allow.includes(ch)) {continue;}
      if (exclude && exclude.includes(ch)) {continue;}
      filtered += ch;
    }
    if (filtered !== inputEl.value) {inputEl.value = filtered;}
  });
  form.addEventListener("submit", e => {
    e.preventDefault();
    host.inputResult = inputEl.value;
  });

  return {
    startInput(prompt: string, value: string, allowChars: string | null, excludeChars: string | null, mask: boolean) {
      host.inputResult = null;
      promptEl.textContent = prompt ?? "";
      inputEl.value = value ?? "";
      inputEl.type = mask ? "password" : "text";
      allow = allowChars || null;
      exclude = excludeChars || null;
      wrap.style.display = "block";
      inputEl.focus();
    },
    endInput() {
      wrap.style.display = "none";
      inputEl.blur();
    },
    remove() {wrap.remove();},
  };
}

export function loadScript(doc: Document, src: string, signal?: AbortSignal): Promise<HTMLScriptElement> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {reject(signal.reason ?? new Error("ABORTED")); return;}
    const script = doc.createElement("script");
    script.src = src;
    script.async = true;
    const onAbort = () => {script.remove(); reject(signal?.reason ?? new Error("ABORTED"));};
    signal?.addEventListener("abort", onAbort, {once: true});
    script.onload = () => {signal?.removeEventListener("abort", onAbort); resolve(script);};
    script.onerror = () => {signal?.removeEventListener("abort", onAbort); reject(new Error(`RENPY_SCRIPT_LOAD_FAILED:${src}`));};
    doc.head.append(script);
  });
}

export function captureCanvasPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob && blob.size > 0) {resolve(blob);}
      else {reject(new Error("PLAYER_SCREENSHOT_UNAVAILABLE"));}
    }, "image/png");
  });
}

export function readRootInitialHashes(fs: EmscriptenFS, paths: readonly string[], hash: (b: Uint8Array) => string) {
  const map = new Map<string, string>();
  for (const rel of paths) {
    const full = `/${rel}`;
    if (!fs.analyzePath(full).exists) {continue;}
    try {
      const bytes = fs.readFile(full);
      map.set(rel, hash(bytes));
    } catch { /* ignore */ }
  }
  return map;
}
