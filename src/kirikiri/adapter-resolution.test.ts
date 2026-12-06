import {afterEach, describe, expect, it, vi} from "vitest";
import {config, enableRuntimeFeatures, fakeVlfs, loadCore, loadVlfs, mockDownloads, type HostWindow} from "../../tests/kirikiri-adapter-fixture.js";
import {currentWindowHost} from "../../tests/provider-adapter-fixture.js";
import {createRuntime} from "../index.js";
import {KirikiriContent} from "./content.js";
import type {RuntimeRenderResolutionV1} from "../provider/module-api.js";

function setup() {
  enableRuntimeFeatures(); mockDownloads();
  vi.spyOn(KirikiriContent.prototype, "assets").mockResolvedValue({
    vlfsUrl: "https://runtime.test/vlfs.js",
    scriptUrl: "https://runtime.test/index.js",
    wasmUrl: "blob:kirikiri-verified-wasm",
    archive: new Blob([Uint8Array.of(1)]),
  });
  return fakeVlfs();
}

function mockViewport(width: number, height: number, dpr: number) {
  let currentWidth = width;
  let currentHeight = height;
  let currentDpr = dpr;
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => currentWidth);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => currentHeight);
  vi.spyOn(window, "devicePixelRatio", "get").mockImplementation(() => currentDpr);
  return {
    set(nextWidth: number, nextHeight: number, nextDpr = currentDpr) {
      currentWidth = nextWidth;
      currentHeight = nextHeight;
      currentDpr = nextDpr;
      window.dispatchEvent(new Event("resize"));
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  delete (window as HostWindow).Module; delete (window as HostWindow).VLFS;
  document.body.replaceChildren();
  document.head.querySelectorAll("script[data-runtime=kirikiri2]").forEach(script => script.remove());
});

describe("KiriKiri render resolution caps", () => {
  it("caps 4K displays to 1080p by default and hot-switches across presets including while paused", async () => {
    const vlfs = setup();
    const viewport = mockViewport(1920, 1080, 2);
    const runtime = await createRuntime(config(), currentWindowHost(null));
    const mounting = runtime.mount(document.createElement("div"));
    await loadVlfs(vlfs); await loadCore(vlfs); await mounting;
    try {
    const canvas = document.querySelector<HTMLCanvasElement>("#game canvas")!;
      const resizeEvents: number[] = [];
      const onResize = () => {resizeEvents.push(window.devicePixelRatio);};
      window.addEventListener("resize", onResize);
      expect(runtime.getCapabilities().renderResolutions).toEqual(["1080p", "1440p", "720p", "auto", "native"]);
      expect([canvas.width, canvas.height]).toEqual([1920, 1080]);
      expect(window.devicePixelRatio).toBe(1);

      await runtime.setRenderResolution?.("720p");
      expect([canvas.width, canvas.height]).toEqual([1280, 720]);
      expect(window.devicePixelRatio).toBeCloseTo(2 / 3, 6);
      expect(resizeEvents.at(-1)).toBeCloseTo(2 / 3, 6);

      await runtime.setRenderResolution?.("1440p");
      expect([canvas.width, canvas.height]).toEqual([2560, 1440]);
      expect(window.devicePixelRatio).toBeCloseTo(4 / 3, 6);

      await runtime.setRenderResolution?.("native");
      expect([canvas.width, canvas.height]).toEqual([3840, 2160]);
      expect(window.devicePixelRatio).toBe(2);

      await runtime.pause();
      const eventsBeforePausedSwitch = resizeEvents.length;
      await runtime.setRenderResolution?.("720p");
      // Preserves the visible WebGL drawing buffer while the main loop is paused.
      expect([canvas.width, canvas.height]).toEqual([3840, 2160]);
      expect(resizeEvents).toHaveLength(eventsBeforePausedSwitch);

      await runtime.resume();
      expect([canvas.width, canvas.height]).toEqual([1280, 720]);
      expect(resizeEvents).toHaveLength(eventsBeforePausedSwitch + 1);
      expect(resizeEvents.at(-1)).toBeCloseTo(2 / 3, 6);

      viewport.set(1280, 720, 2);
      expect([canvas.width, canvas.height]).toEqual([1280, 720]);
      expect(window.devicePixelRatio).toBe(1);

      await runtime.setRenderResolution?.("auto");
      expect([canvas.width, canvas.height]).toEqual([1920, 1080]);
      expect(window.devicePixelRatio).toBe(1.5);
      window.removeEventListener("resize", onResize);
    } finally {await runtime.exit();}
    expect(window.devicePixelRatio).toBe(2);
  });

  it("applies the initial host renderResolution preference before core initialization", async () => {
    const vlfs = setup();
    mockViewport(1920, 1080, 2);
    const host = {...currentWindowHost(null), renderResolution: "720p" as const};
    const runtime = await createRuntime(config(), host);
    const mounting = runtime.mount(document.createElement("div"));
    await loadVlfs(vlfs);
    const canvasBeforeCore = document.querySelector<HTMLCanvasElement>("#game canvas")!;
    expect([canvasBeforeCore.width, canvasBeforeCore.height]).toEqual([1280, 720]);
    await loadCore(vlfs); await mounting;
    try {
      expect([canvasBeforeCore.width, canvasBeforeCore.height]).toEqual([1280, 720]);
    } finally {await runtime.exit();}
  });

  it("rejects unsupported render resolution values", async () => {
    const vlfs = setup();
    mockViewport(1920, 1080, 2);
    const runtime = await createRuntime(config(), currentWindowHost(null));
    const mounting = runtime.mount(document.createElement("div"));
    await loadVlfs(vlfs); await loadCore(vlfs); await mounting;
    try {
      await expect(runtime.setRenderResolution?.("4k" as RuntimeRenderResolutionV1))
        .rejects.toThrow("PLAYER_RUNTIME_CAPABILITY_UNSUPPORTED");
    } finally {await runtime.exit();}
  });

  it("counts default-framebuffer WebGL presents once per turn and ignores offscreen FBO draws", async () => {
    const vlfs = setup();
    mockViewport(1280, 720, 1);
    const fakeGl = {
      bindFramebuffer: vi.fn(),
      clear: vi.fn(),
      drawArrays: vi.fn(),
      drawElements: vi.fn(),
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((kind: string) =>
      kind === "webgl2" ? fakeGl as unknown as WebGL2RenderingContext : null);
    const runtime = await createRuntime(config(), currentWindowHost(null));
    const mounting = runtime.mount(document.createElement("div"));
    await loadVlfs(vlfs); await loadCore(vlfs); await mounting;
    try {
      const canvas = document.querySelector<HTMLCanvasElement>("#game canvas")!;
      const gl = canvas.getContext("webgl2") as unknown as typeof fakeGl;
      expect(runtime.getFrameCount()).toBe(0);

      // Offscreen FBO pass must not count as a screen present.
      gl.bindFramebuffer(0x8d40, {});
      gl.clear(0x4000);
      gl.drawElements(4, 6, 5123, 0);
      expect(runtime.getFrameCount()).toBe(0);

      // Multiple default-framebuffer draws in the same turn count as one frame.
      gl.bindFramebuffer(0x8d40, null);
      gl.clear(0x4000);
      gl.drawArrays(4, 0, 6);
      gl.drawElements(4, 6, 5123, 0);
      expect(runtime.getFrameCount()).toBe(1);

      // Next turn counts the next presented frame.
      await Promise.resolve();
      gl.drawElements(4, 6, 5123, 0);
      expect(runtime.getFrameCount()).toBe(2);
    } finally {await runtime.exit();}
    expect(runtime.getFrameCount()).toBeNull();
  });
});
