import {afterEach, describe, expect, it, vi} from "vitest";
import {createTyranoViewportController} from "./viewport.js";

function setupWindow(width: number, height: number) {
  document.body.innerHTML = `<div id="tyrano_base" class="tyrano_base" style="position: absolute; top: 0px; width: 960px; height: 640px;"></div>`;
  Object.defineProperty(window, "innerWidth", {configurable: true, value: width});
  Object.defineProperty(window, "innerHeight", {configurable: true, value: height});
  return document.getElementById("tyrano_base")!;
}

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
  Reflect.deleteProperty(window, "tyrano");
});

describe("createTyranoViewportController", () => {
  it("centers legacy TyranoScript v3 screens (no ScreenCentering) horizontally on wide viewports and on resize", () => {
    vi.useFakeTimers();
    const base = setupWindow(1920, 1080);
    const originalFit = vi.fn(() => {
      // Legacy v3 fitBaseSize only applies scale() and leaves left/top at 0.
      base.style.transformOrigin = "0 0";
      base.style.transform = "scale(1.6875)";
    });
    Object.assign(window, {tyrano: {base: {fitBaseSize: originalFit}}});

    const kag = {config: {scWidth: "960", scHeight: "640", ScreenRatio: "fix"}, tmp: {} as Record<string, unknown>};
    const controller = createTyranoViewportController(window);
    controller.attach(kag);

    expect(base.style.left).toBe("150px");
    expect(base.style.top).toBe("0px");
    expect(base.style.transform).toBe("scale(1.6875)");
    expect(kag.tmp.base_scale).toBe(1.6875);

    // Resizing to a taller viewport switches cleanly to vertical letterboxing.
    Object.defineProperty(window, "innerWidth", {configurable: true, value: 960});
    Object.defineProperty(window, "innerHeight", {configurable: true, value: 900});
    (window as unknown as {tyrano: {base: {fitBaseSize: (w: number, h: number) => void}}}).tyrano.base.fitBaseSize(960, 640);
    expect(originalFit).toHaveBeenCalledOnce();
    expect(base.style.left).toBe("0px");
    expect(base.style.top).toBe("130px");
    expect(base.style.transform).toBe("scale(1)");

    // Cleanup restores original engine methods and config.
    controller.dispose();
    expect((window as unknown as {tyrano: {base: {fitBaseSize: unknown}}}).tyrano.base.fitBaseSize).toBe(originalFit);
    expect("ScreenCentering" in kag.config).toBe(false);
  });

  it("centers v4 games with ScreenCentering=false and handles delayed fitBaseSize timers", () => {
    vi.useFakeTimers();
    const base = setupWindow(1440, 900);
    const fitBaseSize = vi.fn(() => {
      window.setTimeout(() => {
        base.style.transform = "scale(1.125)";
      }, 100);
    });
    Object.assign(window, {tyrano: {base: {fitBaseSize}}});

    const kag = {
      config: {scWidth: "1280", scHeight: "720", ScreenRatio: "fix", ScreenCentering: "false"},
      tmp: {} as Record<string, unknown>,
    };
    const controller = createTyranoViewportController(window);
    controller.attach(kag);

    expect(kag.config.ScreenCentering).toBe("true");
    expect(base.style.left).toBe("0px");
    expect(base.style.top).toBe("45px");
    expect(base.style.transform).toBe("scale(1.125)");

    vi.advanceTimersByTime(150);
    expect(base.style.top).toBe("45px");

    controller.dispose();
    expect(kag.config.ScreenCentering).toBe("false");
  });

  it("syncs v5 screen_info when centering and preserves already-centered native v5 layout", () => {
    vi.useFakeTimers();
    const base = setupWindow(1920, 1080);
    const screenInfo: Record<string, unknown> = {};
    const updateScreenInfo = vi.fn((data: Record<string, unknown>) => Object.assign(screenInfo, data));
    Object.assign(window, {tyrano: {base: {updateScreenInfo}}});

    const kag = {
      config: {scWidth: "960", scHeight: "640", ScreenRatio: "default", ScreenCentering: "false"},
      tmp: {screen_info: screenInfo},
    };
    const controller = createTyranoViewportController(window);
    controller.attach(kag);

    expect(updateScreenInfo).toHaveBeenCalled();
    expect(screenInfo).toMatchObject({left: 150, top: 0, scale_x: 1.6875, scale_y: 1.6875, width: 1620, height: 1080});
    expect(base.style.left).toBe("0px");
    expect(base.style.marginLeft).toBe("150px");

    // If native v5 already centered via margin-left/margin-top, do not overwrite inline left/margin.
    base.style.left = "";
    base.style.marginLeft = "150px";
    base.getBoundingClientRect = () => ({left: 150, top: 0, width: 1620, height: 1080, right: 1770, bottom: 1080, x: 150, y: 0, toJSON: () => ({})});
    window.dispatchEvent(new Event("resize"));
    expect(base.style.left).toBe("");
    expect(base.style.marginLeft).toBe("150px");

    controller.dispose();
  });

  it("leaves explicit ScreenRatio=fit and vchat=true layouts untouched", () => {
    const base = setupWindow(1920, 1080);
    const fitController = createTyranoViewportController(window);
    fitController.attach({config: {scWidth: "960", scHeight: "640", ScreenRatio: "fit"}});
    expect(base.style.left).toBe("");
    fitController.dispose();

    const vchatController = createTyranoViewportController(window);
    vchatController.attach({config: {scWidth: "960", scHeight: "640", ScreenRatio: "fix", vchat: "true"}});
    expect(base.style.left).toBe("");
    vchatController.dispose();
  });
});
