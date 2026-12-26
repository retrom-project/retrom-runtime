// @vitest-environment jsdom
import {createHash} from "node:crypto";
import {afterEach, describe, expect, it, vi} from "vitest";
import {mountEka2l1} from "./adapter.js";
import type {Eka2l1Core, Eka2l1CoreEvent, Eka2l1ModuleLoader} from "./core.js";
import {
  computeEka2l1RenderSurfaceSize,
  computeFittedCanvasCssSize,
  eka2l1VideoImageRendering,
  eka2l1VideoModeCodes,
  installEka2l1DisplayController,
} from "./display.js";
import type {AdapterContentSession} from "../provider/content-inputs.js";
import type {RuntimeRenderResolutionV1, RuntimeVideoModeV1} from "../provider/module-api.js";

function sha(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("eka2l1 display sizing and video modes", () => {
  it("computes orientation-invariant explicit resolution tiers for S60v3 and S60v5", () => {
    expect(computeEka2l1RenderSurfaceSize({logicalWidth: 240, logicalHeight: 320, containerWidth: 1280, containerHeight: 720, devicePixelRatio: 1, mode: "720p"}))
      .toEqual({width: 720, height: 960});
    expect(computeEka2l1RenderSurfaceSize({logicalWidth: 320, logicalHeight: 240, containerWidth: 1280, containerHeight: 720, devicePixelRatio: 1, mode: "720p"}))
      .toEqual({width: 960, height: 720});
    expect(computeEka2l1RenderSurfaceSize({logicalWidth: 240, logicalHeight: 320, containerWidth: 1280, containerHeight: 720, devicePixelRatio: 1, mode: "1080p"}))
      .toEqual({width: 1080, height: 1440});
    expect(computeEka2l1RenderSurfaceSize({logicalWidth: 240, logicalHeight: 320, containerWidth: 1280, containerHeight: 720, devicePixelRatio: 1, mode: "1440p"}))
      .toEqual({width: 1440, height: 1920});
    expect(computeEka2l1RenderSurfaceSize({logicalWidth: 240, logicalHeight: 320, containerWidth: 1280, containerHeight: 720, devicePixelRatio: 1, mode: "native"}))
      .toEqual({width: 2160, height: 2880});

    expect(computeEka2l1RenderSurfaceSize({logicalWidth: 360, logicalHeight: 640, containerWidth: 1280, containerHeight: 720, devicePixelRatio: 1, mode: "720p"}))
      .toEqual({width: 720, height: 1280});
    expect(computeEka2l1RenderSurfaceSize({logicalWidth: 360, logicalHeight: 640, containerWidth: 1280, containerHeight: 720, devicePixelRatio: 1, mode: "1080p"}))
      .toEqual({width: 1080, height: 1920});
    expect(computeEka2l1RenderSurfaceSize({logicalWidth: 360, logicalHeight: 640, containerWidth: 1280, containerHeight: 720, devicePixelRatio: 1, mode: "1440p"}))
      .toEqual({width: 1440, height: 2560});
    expect(computeEka2l1RenderSurfaceSize({logicalWidth: 360, logicalHeight: 640, containerWidth: 1280, containerHeight: 720, devicePixelRatio: 1, mode: "native"}))
      .toEqual({width: 2160, height: 3840});
    expect(computeEka2l1RenderSurfaceSize({logicalWidth: 640, logicalHeight: 360, containerWidth: 1280, containerHeight: 720, devicePixelRatio: 1, mode: "native"}))
      .toEqual({width: 3840, height: 2160});
  });

  it("fits auto mode to physical display size with 2x floor and 1080p cap", () => {
    // 1280x720 DPR=1 S60v3 portrait fits to 540x720 (2.25x >= 2x)
    expect(computeEka2l1RenderSurfaceSize({logicalWidth: 240, logicalHeight: 320, containerWidth: 1280, containerHeight: 720, devicePixelRatio: 1, mode: "auto"}))
      .toEqual({width: 540, height: 720});
    // 1280x720 DPR=1 S60v5 portrait would be 405x720 (1.125x), floored to 2x = 720x1280
    expect(computeEka2l1RenderSurfaceSize({logicalWidth: 360, logicalHeight: 640, containerWidth: 1280, containerHeight: 720, devicePixelRatio: 1, mode: "auto"}))
      .toEqual({width: 720, height: 1280});
    // 4K HiDPI (1920x1080 DPR=2) caps cleanly at 1080p tier
    expect(computeEka2l1RenderSurfaceSize({logicalWidth: 240, logicalHeight: 320, containerWidth: 1920, containerHeight: 1080, devicePixelRatio: 2, mode: "auto"}))
      .toEqual({width: 1080, height: 1440});
    expect(computeEka2l1RenderSurfaceSize({logicalWidth: 360, logicalHeight: 640, containerWidth: 1920, containerHeight: 1080, devicePixelRatio: 2, mode: "auto"}))
      .toEqual({width: 1080, height: 1920});
    // Invalid/zero inputs fall back safely without NaN or zero dimensions
    expect(computeEka2l1RenderSurfaceSize({logicalWidth: 0, logicalHeight: -5, containerWidth: 0, containerHeight: Number.NaN, devicePixelRatio: 0, mode: "auto"}))
      .toEqual({width: 540, height: 720});
  });

  it("maps CSS image-rendering and rejects invalid modes in display controller", () => {
    expect(eka2l1VideoImageRendering("pixel")).toBe("pixelated");
    expect(eka2l1VideoImageRendering("original")).toBe("auto");
    expect(eka2l1VideoImageRendering("smooth")).toBe("auto");
    expect(eka2l1VideoImageRendering("sharp-bilinear")).toBe("auto");
    expect(eka2l1VideoImageRendering("adaptive-sharpen")).toBe("auto");

    const container = document.createElement("div");
    const canvas = document.createElement("canvas");
    container.append(canvas);
    document.body.append(container);
    const modes: number[] = [];
    const sizes: [number, number][] = [];
    const ctrl = installEka2l1DisplayController({
      frameWindow: window,
      container,
      canvas,
      initialLogicalWidth: 240,
      initialLogicalHeight: 320,
      onVideoMode: code => modes.push(code),
      onSurfaceSize: (w, h) => sizes.push([w, h]),
    });
    expect(modes).toEqual([eka2l1VideoModeCodes.pixel]);
    expect(canvas.dataset.retromDisplaySize).toBe("240x320");
    expect(sizes.length).toBe(1);

    expect(() => ctrl.setVideoMode("crt" as RuntimeVideoModeV1)).toThrow("EKA2L1_VIDEO_MODE_UNSUPPORTED");
    expect(() => ctrl.setRenderResolution("8k" as RuntimeRenderResolutionV1)).toThrow("EKA2L1_RENDER_RESOLUTION_UNSUPPORTED");

    ctrl.setLogicalScreenSize(320, 240);
    expect(canvas.dataset.retromDisplaySize).toBe("320x240");
    ctrl.dispose();

    // Post-dispose calls are safe no-ops and do not invoke core callbacks.
    const modesAfterDispose = modes.length;
    const sizesAfterDispose = sizes.length;
    ctrl.setVideoMode("smooth");
    ctrl.setRenderResolution("1080p");
    ctrl.setLogicalScreenSize(240, 320);
    expect(modes.length).toBe(modesAfterDispose);
    expect(sizes.length).toBe(sizesAfterDispose);
  });

  it("fits canvas CSS dimensions inside touch-control slot when fitToContainer is enabled", () => {
    expect(computeFittedCanvasCssSize(240, 320, 484, 358)).toEqual({width: 269, height: 358});
    expect(computeFittedCanvasCssSize(320, 240, 484, 358)).toEqual({width: 477, height: 358});
    expect(computeFittedCanvasCssSize(240, 320, 0, 358)).toBeNull();

    const container = document.createElement("div");
    let containerW = 484;
    let containerH = 358;
    Object.defineProperty(container, "clientWidth", {configurable: true, get: () => containerW});
    Object.defineProperty(container, "clientHeight", {configurable: true, get: () => containerH});
    const canvas = document.createElement("canvas");
    canvas.width = 1080;
    canvas.height = 1440;
    container.append(canvas);
    document.body.append(container);

    const sizes: [number, number][] = [];
    const ctrl = installEka2l1DisplayController({
      frameWindow: window,
      container,
      canvas,
      initialLogicalWidth: 240,
      initialLogicalHeight: 320,
      initialRenderResolution: "1080p",
      fitToContainer: true,
      onVideoMode: () => undefined,
      onSurfaceSize: (w, h) => sizes.push([w, h]),
    });

    // High-res WebGL2 surface is 1080x1440, while CSS box fits strictly inside 484x358 slot.
    expect(sizes).toEqual([[1080, 1440]]);
    expect(container.style.display).toBe("flex");
    expect(canvas.style.getPropertyValue("width")).toBe("269px");
    expect(canvas.style.getPropertyValue("height")).toBe("358px");

    // Switching to landscape logical mode refits inside the slot and updates surface to 1440x1080.
    ctrl.setLogicalScreenSize(320, 240);
    expect(canvas.style.getPropertyValue("width")).toBe("477px");
    expect(canvas.style.getPropertyValue("height")).toBe("358px");
    expect(sizes.at(-1)).toEqual([1440, 1080]);

    // Container resize (e.g. mobile portrait) refits CSS even under fixed 1080p preset.
    containerW = 374;
    containerH = 520;
    window.dispatchEvent(new Event("resize"));
    expect(canvas.style.getPropertyValue("width")).toBe("374px");
    expect(canvas.style.getPropertyValue("height")).toBe("281px");

    ctrl.dispose();
  });

  it("wires all 5 videoModes and renderResolutions through mountEka2l1 while keeping S60v5 touch in logical space", async () => {
    const gameBytes = Uint8Array.of(1, 2, 3, 4);
    const romBytes = Uint8Array.of(5, 6, 7);
    const mjsBytes = new TextEncoder().encode("export default () => {};");
    const wasmBytes = Uint8Array.of(0, 97, 115, 109);
    const dataBytes = Uint8Array.of(42);
    const byUrl = new Map<string, Uint8Array>([
      ["https://game.test/bejeweled.sisx", gameBytes],
      ["https://bios.test/symbian_s60v5.rom", romBytes],
      ["https://rt.test/assets/eka2l1/eka2l1.mjs", mjsBytes],
      ["https://rt.test/assets/eka2l1/eka2l1.wasm", wasmBytes],
      ["https://rt.test/assets/eka2l1/eka2l1.data", dataBytes],
    ]);

    const files = new Map<string, Uint8Array>();
    const dirs = new Set<string>(["/", "/data", "/data/drives", "/data/drives/c", "/data/drives/e", "/inbox"]);
    const fs = {
      mkdirTree: (p: string) => {dirs.add(p);},
      writeFile: (p: string, b: Uint8Array) => {files.set(p, Uint8Array.from(b));},
      readFile: (p: string) => files.get(p) ?? new Uint8Array(0),
      readdir: () => [".", ".."],
      stat: (p: string) => files.has(p) ? {size: files.get(p)!.byteLength, mode: 0o100644} : {size: 0, mode: 0o040755},
      isDir: (m: number) => (m & 0o170000) === 0o040000,
      isFile: (m: number) => (m & 0o170000) === 0o100000,
    };

    const videoModes: number[] = [];
    const surfaceSizes: [number, number][] = [];
    const touches: [number, number, number, number][] = [];
    let emitEvent: ((e: Eka2l1CoreEvent) => void) | undefined;
    let emitResult: ((id: number, ok: boolean, p: Record<string, unknown>) => void) | undefined;
    let nextId = 1;
    let logicalW = 360;
    let logicalH = 640;

    const fakeCore: Eka2l1Core = {
      HEAPU8: new Uint8Array(4096),
      HEAPF32: new Float32Array(1024),
      FS: fs,
      ccall: () => {const id = nextId++; queueMicrotask(() => emitResult?.(id, true, {})); return id;},
      _malloc: () => 64,
      _free: () => undefined,
      _eka2l1_web_abi_version: () => 1,
      _eka2l1_web_init: () => {queueMicrotask(() => emitEvent?.({type: "ready", payload: {}, at: 0})); return 1;},
      _eka2l1_web_shutdown: () => {queueMicrotask(() => emitEvent?.({type: "shutdown", payload: {}, at: 1}));},
      _eka2l1_web_key: () => undefined,
      _eka2l1_web_touch: (id, x, y, a) => {touches.push([id, x, y, a]);},
      _eka2l1_web_set_paused: () => undefined,
      _eka2l1_web_set_rotation: () => undefined,
      _eka2l1_web_set_video_mode: mode => {videoModes.push(mode);},
      _eka2l1_web_set_render_surface_size: (w, h) => {surfaceSizes.push([w, h]);},
      _eka2l1_web_audio_read: () => 0,
      _eka2l1_web_set_master_volume: () => undefined,
      _eka2l1_web_frame_count: () => 5,
      _eka2l1_web_screen_width: () => logicalW,
      _eka2l1_web_screen_height: () => logicalH,
    };

    const loader: Eka2l1ModuleLoader = async () => ({
      default: async (opts: Record<string, unknown>) => {
        emitEvent = opts.onCoreEvent as typeof emitEvent;
        emitResult = opts.onCommandResult as typeof emitResult;
        return fakeCore;
      },
    });
    const opened = new Map<number, Uint8Array>();
    let nextReaderId = 1;
    const contentSession = {
      inputPolicy: () => ({mode: "EAGER", bridge: "NONE", result: "BYTES", maxFileBytes: 256 * 1024 * 1024, workspace: "NONE", writes: "DENY", contentLengthPolicy: "EXACT_IF_PRESENT"}),
      open: async (source: {url: string}) => {
        const bytes = byUrl.get(source.url)!;
        const id = nextReaderId++;
        opened.set(id, bytes);
        return {id, sizeBytes: bytes.byteLength, close: async () => {opened.delete(id);}};
      },
      materialize: async (id: number) => ({kind: "BYTES", bytes: opened.get(id)!}),
      closeFile: async (id: number) => {opened.delete(id);},
    } as unknown as AdapterContentSession;
    const assetIndex = {
      "assets/eka2l1/eka2l1.mjs": {sha256: sha(mjsBytes), sizeBytes: mjsBytes.byteLength},
      "assets/eka2l1/eka2l1.wasm": {sha256: sha(wasmBytes), sizeBytes: wasmBytes.byteLength},
      "assets/eka2l1/eka2l1.data": {sha256: sha(dataBytes), sizeBytes: dataBytes.byteLength},
    };

    const target = document.createElement("div");
    document.body.append(target);
    const adapter = await mountEka2l1(
      {
        game: {url: "https://game.test/bejeweled.sisx", sha256: sha(gameBytes), sizeBytes: gameBytes.byteLength},
        bios: [{logicalName: "symbian_s60v5.rom", url: "https://bios.test/symbian_s60v5.rom", sha256: sha(romBytes), sizeBytes: romBytes.byteLength}],
        runtimeBaseUrl: "https://rt.test/assets/eka2l1/",
        assetIndex,
        deviceProfile: "s60v5",
        rotation: 0,
      },
      target, window, null, () => undefined, () => undefined, () => undefined, undefined, loader,
      {contentSession, assetIndex, renderResolution: "1080p"},
    );

    const canvas = adapter.getCanvas()!;
    expect(surfaceSizes).toEqual([[1080, 1920]]);
    expect(videoModes).toEqual([eka2l1VideoModeCodes.pixel]);

    for (const mode of ["sharp-bilinear", "pixel", "adaptive-sharpen", "smooth", "original"] as const) {
      await adapter.setVideoMode?.(mode);
      expect(canvas.style.getPropertyValue("image-rendering")).toBe(mode === "pixel" ? "pixelated" : "auto");
    }
    expect(videoModes).toEqual([
      eka2l1VideoModeCodes.pixel,
      eka2l1VideoModeCodes["sharp-bilinear"],
      eka2l1VideoModeCodes.pixel,
      eka2l1VideoModeCodes["adaptive-sharpen"],
      eka2l1VideoModeCodes.smooth,
      eka2l1VideoModeCodes.original,
    ]);

    await adapter.setRenderResolution?.("720p");
    await adapter.setRenderResolution?.("1440p");
    await adapter.setRenderResolution?.("native");
    expect(surfaceSizes).toEqual([[1080, 1920], [720, 1280], [1440, 2560], [2160, 3840]]);

    // Hot-switching video mode & resolution while paused still reaches core immediately (re-presents without black screen).
    await adapter.pause();
    await adapter.setVideoMode?.("smooth");
    await adapter.setRenderResolution?.("1080p");
    expect(videoModes.at(-1)).toBe(eka2l1VideoModeCodes.smooth);
    expect(surfaceSizes.at(-1)).toEqual([1080, 1920]);
    await adapter.resume();

    // Touch coordinates on S60v5 remain mapped strictly to logical 360x640 screen coordinates even at 1080x1920 WebGL2 surface.
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
      left: 100, top: 50, width: 360, height: 640, right: 460, bottom: 690, x: 100, y: 50, toJSON: () => ({}),
    } as DOMRect);
    const PointerCtor = window.PointerEvent ?? window.MouseEvent;
    canvas.dispatchEvent(new PointerCtor("pointerdown", {clientX: 280, clientY: 370}));
    canvas.dispatchEvent(new PointerCtor("pointerup", {clientX: 280, clientY: 370}));
    expect(touches).toEqual([[0, 180, 320, 0], [0, 180, 320, 2]]);

    // Dynamic rotation/screen-mode event updates display size dataset and recomputes landscape surface bounds.
    logicalW = 640;
    logicalH = 360;
    emitEvent?.({type: "screen-mode", payload: {width: 640, height: 360, rotation: 90}, at: 5});
    expect(canvas.dataset.retromDisplaySize).toBe("640x360");
    expect(surfaceSizes.at(-1)).toEqual([1920, 1080]);

    await adapter.exit();
    target.remove();
  });

  it("fits S60v3 canvas inside phone touch-control slot under coarse-pointer mobile layout", async () => {
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn((query: string) => ({
      matches: query.includes("any-pointer: coarse"),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }) as unknown as MediaQueryList);

    const gameBytes = Uint8Array.of(1, 2, 3, 4);
    const romBytes = Uint8Array.of(5, 6, 7);
    const mjsBytes = new TextEncoder().encode("export default () => {};");
    const wasmBytes = Uint8Array.of(0, 97, 115, 109);
    const dataBytes = Uint8Array.of(42);
    const byUrl = new Map<string, Uint8Array>([
      ["https://game.test/td.sisx", gameBytes],
      ["https://bios.test/symbian_s60v3.rom", romBytes],
      ["https://rt.test/assets/eka2l1/eka2l1.mjs", mjsBytes],
      ["https://rt.test/assets/eka2l1/eka2l1.wasm", wasmBytes],
      ["https://rt.test/assets/eka2l1/eka2l1.data", dataBytes],
    ]);
    const files = new Map<string, Uint8Array>();
    const dirs = new Set<string>(["/", "/data", "/data/drives", "/data/drives/c", "/data/drives/e", "/inbox"]);
    const fs = {
      mkdirTree: (p: string) => {dirs.add(p);},
      writeFile: (p: string, b: Uint8Array) => {files.set(p, Uint8Array.from(b));},
      readFile: (p: string) => files.get(p) ?? new Uint8Array(0),
      readdir: () => [".", ".."],
      stat: (p: string) => files.has(p) ? {size: files.get(p)!.byteLength, mode: 0o100644} : {size: 0, mode: 0o040755},
      isDir: (m: number) => (m & 0o170000) === 0o040000,
      isFile: (m: number) => (m & 0o170000) === 0o100000,
    };

    let emitEvent: ((e: Eka2l1CoreEvent) => void) | undefined;
    let emitResult: ((id: number, ok: boolean, p: Record<string, unknown>) => void) | undefined;
    let nextId = 1;
    let logicalW = 0;
    let logicalH = 0;
    const surfaceSizes: [number, number][] = [];

    const fakeCore: Eka2l1Core = {
      HEAPU8: new Uint8Array(4096),
      HEAPF32: new Float32Array(1024),
      FS: fs,
      ccall: () => {const id = nextId++; queueMicrotask(() => emitResult?.(id, true, {})); return id;},
      _malloc: () => 64,
      _free: () => undefined,
      _eka2l1_web_abi_version: () => 1,
      _eka2l1_web_init: () => {queueMicrotask(() => emitEvent?.({type: "ready", payload: {}, at: 0})); return 1;},
      _eka2l1_web_shutdown: () => {queueMicrotask(() => emitEvent?.({type: "shutdown", payload: {}, at: 1}));},
      _eka2l1_web_key: () => undefined,
      _eka2l1_web_touch: () => undefined,
      _eka2l1_web_set_paused: () => undefined,
      _eka2l1_web_set_rotation: deg => {
        if (deg % 180 !== 0) {
          logicalW = 320;
          logicalH = 240;
          emitEvent?.({type: "screen-mode", payload: {width: 320, height: 240, rotation: deg}, at: 2});
        }
      },
      _eka2l1_web_set_video_mode: () => undefined,
      _eka2l1_web_set_render_surface_size: (w, h) => {surfaceSizes.push([w, h]);},
      _eka2l1_web_audio_read: () => 0,
      _eka2l1_web_set_master_volume: () => undefined,
      _eka2l1_web_frame_count: () => 5,
      _eka2l1_web_screen_width: () => logicalW,
      _eka2l1_web_screen_height: () => logicalH,
    };

    const loader: Eka2l1ModuleLoader = async () => ({
      default: async (opts: Record<string, unknown>) => {
        emitEvent = opts.onCoreEvent as typeof emitEvent;
        emitResult = opts.onCommandResult as typeof emitResult;
        return fakeCore;
      },
    });
    const opened = new Map<number, Uint8Array>();
    let nextReaderId = 1;
    const contentSession = {
      inputPolicy: () => ({mode: "EAGER", bridge: "NONE", result: "BYTES", maxFileBytes: 256 * 1024 * 1024, workspace: "NONE", writes: "DENY", contentLengthPolicy: "EXACT_IF_PRESENT"}),
      open: async (source: {url: string}) => {
        const bytes = byUrl.get(source.url)!;
        const id = nextReaderId++;
        opened.set(id, bytes);
        return {id, sizeBytes: bytes.byteLength, close: async () => {opened.delete(id);}};
      },
      materialize: async (id: number) => ({kind: "BYTES", bytes: opened.get(id)!}),
      closeFile: async (id: number) => {opened.delete(id);},
    } as unknown as AdapterContentSession;
    const assetIndex = {
      "assets/eka2l1/eka2l1.mjs": {sha256: sha(mjsBytes), sizeBytes: mjsBytes.byteLength},
      "assets/eka2l1/eka2l1.wasm": {sha256: sha(wasmBytes), sizeBytes: wasmBytes.byteLength},
      "assets/eka2l1/eka2l1.data": {sha256: sha(dataBytes), sizeBytes: dataBytes.byteLength},
    };

    const target = document.createElement("div");
    document.body.append(target);
    try {
      const adapter = await mountEka2l1(
        {
          game: {url: "https://game.test/td.sisx", sha256: sha(gameBytes), sizeBytes: gameBytes.byteLength},
          bios: [{logicalName: "symbian_s60v3.rom", url: "https://bios.test/symbian_s60v3.rom", sha256: sha(romBytes), sizeBytes: romBytes.byteLength}],
          runtimeBaseUrl: "https://rt.test/assets/eka2l1/",
          assetIndex,
          deviceProfile: "s60v3",
          rotation: 90,
        },
        target, window, null, () => undefined, () => undefined, () => undefined, undefined, loader,
        {contentSession, assetIndex, renderResolution: "1080p"},
      );
      expect(adapter.canvasLayout).toBe("CORE");
      const slot = target.querySelector(".j2me-touch-screen") as HTMLElement;
      const canvas = adapter.getCanvas()!;
      expect(slot).not.toBeNull();
      expect(slot.style.display).toBe("flex");
      expect(surfaceSizes).toEqual([[1440, 1080]]);
      expect(Number.parseInt(canvas.style.getPropertyValue("width"), 10)).toBeGreaterThan(0);
      expect(Number.parseInt(canvas.style.getPropertyValue("height"), 10)).toBeGreaterThan(0);
      await adapter.exit();
    } finally {
      target.remove();
      window.matchMedia = origMatchMedia;
    }
  });
});
