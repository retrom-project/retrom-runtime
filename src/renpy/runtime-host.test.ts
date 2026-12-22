import {describe, expect, it, vi} from "vitest";
import {installRenpyWebGLAndPacing, requireJspi} from "./runtime-host.js";

describe("Ren'Py runtime host helpers", () => {
  it("throws RENPY_JSPI_UNSUPPORTED when WebAssembly.Suspending or promising is missing", () => {
    const fakeWindow = {WebAssembly: {}} as unknown as Window;
    expect(() => requireJspi(fakeWindow)).toThrow("RENPY_JSPI_UNSUPPORTED");

    const Suspending = function Suspending() {} as unknown as NonNullable<unknown>;
    const promising = () => () => Promise.resolve();
    const okWindow = {WebAssembly: {Suspending, promising}} as unknown as Window;
    expect(requireJspi(okWindow)).toEqual({Suspending, promising});
  });

  it("injects preserveDrawingBuffer: true only on the target WebGL canvas and restores prototypes on close", () => {
    const targetCanvas = document.createElement("canvas");
    const otherCanvas = document.createElement("canvas");
    const captured: Array<{el: HTMLCanvasElement; type: string; attrs: unknown}> = [];
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      type: string,
      attrs?: unknown,
    ) {
      captured.push({el: this, type, attrs});
      return null;
    } as typeof origGetContext;

    try {
      const pacer = installRenpyWebGLAndPacing(window, targetCanvas, () => false);
      targetCanvas.getContext("webgl2", {alpha: false});
      otherCanvas.getContext("webgl2", {alpha: false});
      targetCanvas.getContext("2d");

      expect(captured[0]).toEqual({el: targetCanvas, type: "webgl2", attrs: {alpha: false, preserveDrawingBuffer: true}});
      expect(captured[1]).toEqual({el: otherCanvas, type: "webgl2", attrs: {alpha: false}});
      expect(captured[2]).toEqual({el: targetCanvas, type: "2d", attrs: undefined});

      expect(pacer.getPendingFetches()).toBe(0);
      pacer.setPendingFetches(2);
      expect(pacer.getPendingFetches()).toBe(2);
      pacer.setPendingFetches(-5);
      expect(pacer.getPendingFetches()).toBe(0);

      pacer.close();
      // After close, original prototype getContext is restored
      captured.length = 0;
      targetCanvas.getContext("webgl2", {alpha: false});
      expect(captured[0]).toEqual({el: targetCanvas, type: "webgl2", attrs: {alpha: false}});
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
    }
  });

  it("does not busy-spin via MessageChannel while pendingFetches > 0", () => {
    const canvas = document.createElement("canvas");
    const origSetTimeout = window.setTimeout;
    const realSpy = vi.fn(() => 42);
    window.setTimeout = realSpy as unknown as typeof window.setTimeout;
    try {
      const pacer = installRenpyWebGLAndPacing(window, canvas, () => false);
      pacer.setPendingFetches(1);
      window.setTimeout(() => {}, 1);
      // Must go to realSetTimeout, NOT immediate MessageChannel spin
      expect(realSpy).toHaveBeenCalledOnce();
      pacer.close();
    } finally {
      window.setTimeout = origSetTimeout;
    }
  });

  it("yields startup sleep(0/1) to requestAnimationFrame once the 32ms frame budget elapses so parent toolbar stays responsive", () => {
    const canvas = document.createElement("canvas");
    const rafCallbacks: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation(cb => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    const cancelRafSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    let fakeNow = 100;
    const perfSpy = vi.spyOn(window.performance, "now").mockImplementation(() => fakeNow);

    try {
      const pacer = installRenpyWebGLAndPacing(window, canvas, () => false);
      expect(pacer.needsStartupYield()).toBe(false);

      // Within the 32ms budget, setTimeout(fn, 0) uses the MessageChannel fast-path without rAF.
      fakeNow = 115;
      window.setTimeout(() => {}, 0);
      expect(rafSpy).not.toHaveBeenCalled();

      // Once >= 32ms has elapsed since the last browser yield, setTimeout(fn, 0) yields via rAF.
      fakeNow = 140;
      expect(pacer.needsStartupYield()).toBe(true);
      const resumed = vi.fn();
      window.setTimeout(resumed, 0);
      expect(rafSpy).toHaveBeenCalledOnce();
      expect(resumed).not.toHaveBeenCalled();

      // Completing the rAF frame resumes the callback and resets the startup yield budget.
      fakeNow = 156;
      rafCallbacks[0]!(156);
      expect(resumed).toHaveBeenCalledOnce();
      expect(pacer.needsStartupYield()).toBe(false);

      // Pending scheduleStartupYield callbacks are cancelled cleanly on close().
      fakeNow = 200;
      const cancelledCb = vi.fn();
      pacer.scheduleStartupYield(cancelledCb);
      expect(rafSpy).toHaveBeenCalledTimes(2);
      pacer.close();
      expect(cancelRafSpy).toHaveBeenCalledWith(2);
      rafCallbacks[1]!(216);
      expect(cancelledCb).not.toHaveBeenCalled();
    } finally {
      rafSpy.mockRestore();
      cancelRafSpy.mockRestore();
      perfSpy.mockRestore();
    }
  });
});
