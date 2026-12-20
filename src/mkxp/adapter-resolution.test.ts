import {afterEach, describe, expect, it, vi} from "vitest";
import {createHarness, mkxpConfig, mountMkxp} from "../../tests/mkxp-adapter-fixture.js";
import {targetContentFixture} from "../../tests/target-content-fixture.js";
import {retromRuntimeProviderDefinition} from "../providers/retrom-runtime/catalog.js";
import type {TargetDeclaration} from "../provider/declarations.js";

const originalCrossOriginIsolated = Object.getOwnPropertyDescriptor(window, "crossOriginIsolated");
const originalResizeObserver = Object.getOwnPropertyDescriptor(window, "ResizeObserver");
const originalDpr = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");

type CapturedObserver = {
  callback: ResizeObserverCallback;
  observed: Element[];
  trigger(entries: ResizeObserverEntry[]): void;
};

function installMockResizeObserver() {
  const observers: CapturedObserver[] = [];
  class MockResizeObserver implements ResizeObserver {
    private readonly record: CapturedObserver;
    constructor(callback: ResizeObserverCallback) {
      this.record = {
        callback,
        observed: [],
        trigger: (entries) => callback.call(this, entries, this),
      };
      observers.push(this.record);
    }
    observe(target: Element) {this.record.observed.push(target);}
    unobserve(target: Element) {
      const idx = this.record.observed.indexOf(target);
      if (idx >= 0) {this.record.observed.splice(idx, 1);}
    }
    disconnect() {this.record.observed.length = 0;}
  }
  Object.defineProperty(window, "ResizeObserver", {
    configurable: true, enumerable: false, writable: true, value: MockResizeObserver,
  });
  return {observers, MockResizeObserver};
}

function makeEntry(
  target: Element,
  cssWidth: number,
  cssHeight: number,
  devicePixelWidth: number,
  devicePixelHeight: number,
): ResizeObserverEntry {
  return {
    target,
    contentRect: {
      x: 0, y: 0, width: cssWidth, height: cssHeight,
      top: 0, left: 0, right: cssWidth, bottom: cssHeight,
      toJSON: () => ({}),
    } as DOMRectReadOnly,
    borderBoxSize: [{inlineSize: cssWidth, blockSize: cssHeight}],
    contentBoxSize: [{inlineSize: cssWidth, blockSize: cssHeight}],
    devicePixelContentBoxSize: [{inlineSize: devicePixelWidth, blockSize: devicePixelHeight}],
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (originalCrossOriginIsolated) {Object.defineProperty(window, "crossOriginIsolated", originalCrossOriginIsolated);}
  else {Reflect.deleteProperty(window, "crossOriginIsolated");}
  if (originalResizeObserver) {Object.defineProperty(window, "ResizeObserver", originalResizeObserver);}
  else {Reflect.deleteProperty(window, "ResizeObserver");}
  if (originalDpr) {Object.defineProperty(window, "devicePixelRatio", originalDpr);}
  else {Reflect.deleteProperty(window, "devicePixelRatio");}
});

describe("mkxp render resolution cap", () => {
  it("declares standard renderResolutions on rpgmaker-xp, rpgmaker-vx, and rpgmaker-vx-ace", () => {
    for (const id of ["rpgmaker-xp", "rpgmaker-vx", "rpgmaker-vx-ace"]) {
      const target: TargetDeclaration | undefined = retromRuntimeProviderDefinition.targets.find((entry) => entry.id === id);
      expect(target?.renderResolutions).toEqual(["auto", "720p", "1080p", "1440p", "native"]);
    }
  });

  it("caps 4K/HiDPI RetroArch canvas buffers to 1080p by default, hot-switches presets, and restores globals on exit", async () => {
    const {observers, MockResizeObserver} = installMockResizeObserver();
    Object.defineProperty(window, "devicePixelRatio", {configurable: true, get: () => 2});

    const harness = createHarness();
    const observedEvents: Array<{width: number; height: number; dpr: number}> = [];
    const createdObservers: ResizeObserver[] = [];
    const basePrepare = harness.dependencies.prepare;
    harness.dependencies.prepare = async (options) => {
      const result = await basePrepare(options);
      const observer = new window.ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) {return;}
        const box = entry.devicePixelContentBoxSize?.[0];
        observedEvents.push({
          width: box ? box.inlineSize : Math.round(entry.contentRect.width * window.devicePixelRatio),
          height: box ? box.blockSize : Math.round(entry.contentRect.height * window.devicePixelRatio),
          dpr: window.devicePixelRatio,
        });
      });
      observer.observe(options.element as Element);
      createdObservers.push(observer);
      return result;
    };

    const mounted = await mountMkxp(
      mkxpConfig(),
      harness.target,
      null,
      harness.dependencies,
      () => undefined,
      () => undefined,
      () => undefined,
      {
        contentSession: targetContentFixture({open: vi.fn(), materialize: vi.fn(), closeFile: vi.fn()}, "rpgmaker-xp"),
        assetIndex: {},
        renderResolution: "auto",
      },
    );
    const canvas = mounted.getCanvas()!;
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, width: 1920, height: 1080, top: 0, left: 0, right: 1920, bottom: 1080, toJSON: () => ({}),
    } as DOMRect);

    // 4K DPR=2 physical 3840x2160 capped to 1080p with matched DPR=1
    observers[0]!.trigger([makeEntry(canvas, 1920, 1080, 3840, 2160)]);
    expect(observedEvents.at(-1)).toEqual({width: 1920, height: 1080, dpr: 1});
    // Outside the observer callback, real DPR stays untouched
    expect(window.devicePixelRatio).toBe(2);

    // Hot-switch down to 720p
    await mounted.setRenderResolution?.("720p");
    expect(observedEvents.at(-1)?.width).toBe(1280);
    expect(observedEvents.at(-1)?.height).toBe(720);
    expect(observedEvents.at(-1)?.dpr).toBeCloseTo(2 / 3, 6);

    // Hot-switch up to 1440p and native (4K)
    await mounted.setRenderResolution?.("1440p");
    expect(observedEvents.at(-1)?.width).toBe(2560);
    expect(observedEvents.at(-1)?.height).toBe(1440);
    expect(observedEvents.at(-1)?.dpr).toBeCloseTo(4 / 3, 6);

    await mounted.setRenderResolution?.("native");
    expect(observedEvents.at(-1)).toEqual({width: 3840, height: 2160, dpr: 2});

    // Defer resolution switch while paused and apply on resume
    const countBeforePause = observedEvents.length;
    const pausing = mounted.pause();
    await vi.advanceTimersByTimeAsync(100);
    await pausing;
    await mounted.setRenderResolution?.("720p");
    expect(observedEvents.length).toBe(countBeforePause);
    const resuming = mounted.resume();
    await vi.advanceTimersByTimeAsync(100);
    await resuming;
    expect(observedEvents.length).toBe(countBeforePause + 1);
    expect(observedEvents.at(-1)?.width).toBe(1280);
    expect(observedEvents.at(-1)?.height).toBe(720);

    for (const observer of createdObservers) {observer.disconnect();}
    await mounted.exit();
    expect(window.ResizeObserver).toBe(MockResizeObserver);
    expect(window.devicePixelRatio).toBe(2);
    harness.frame.remove();
  });
});
