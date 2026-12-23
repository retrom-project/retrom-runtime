import {afterEach, expect, it, vi} from "vitest";
import {mountNativeVn} from "./adapter.js";
import {IndexedProjectContent} from "../provider/indexed-project-content.js";
import {loadCoreModule} from "../provider/core-module.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";

vi.mock("../provider/core-module.js", () => ({loadCoreModule: vi.fn()}));
vi.mock("../provider/indexed-project-content.js", () => ({IndexedProjectContent: vi.fn()}));
afterEach(() => {
  vi.restoreAllMocks(); document.body.replaceChildren(); Reflect.deleteProperty(navigator, "getGamepads");
});

it.each([undefined, "combined", "preloaded"] as const)("passes the %s sound interface to the SoftPAL bridge", async soundApi => {
  vi.mocked(IndexedProjectContent).mockImplementation(function () {
    return {project: async () => [], read: vi.fn(), close: async () => {}} as unknown as IndexedProjectContent;
  });
  const create = vi.fn(async () => ({close: async () => {}}));
  vi.mocked(loadCoreModule).mockResolvedValue({
    module: {abi: "softpal-host-v1", create}, assets: {}, close() {},
  });
  const mounted = await mountNativeVn({core: "softpal", soundApi, projectIndexURL: "http://localhost/index.json",
    contentDigest: "a".repeat(64), runtimeBaseURL: "http://localhost/core/"}, document.body, window,
  null, {signal: new AbortController().signal} as AdapterContentOptions, vi.fn());
  try {expect(create).toHaveBeenCalledWith(expect.objectContaining({soundApi: soundApi ?? "auto"}));}
  finally {await mounted.exit();}
});

it.each(["softpal"] as const)("delivers directional movement and one A press to the %s native pointer surface", async core => {
  vi.mocked(IndexedProjectContent).mockImplementation(function () {
    return {project: async () => [], read: vi.fn(), close: async () => {}} as unknown as IndexedProjectContent;
  });
  vi.mocked(loadCoreModule).mockResolvedValue({
    module: {abi: core + "-host-v1", create: async () => ({close: async () => {}})}, assets: {}, close() {},
  });
  const pad = {index: 0, connected: true, mapping: "standard", axes: [0, 0],
    buttons: Array.from({length: 17}, () => ({pressed: false, touched: false, value: 0}))};
  Object.defineProperty(navigator, "getGamepads", {configurable: true, value: () => [pad]});
  let tick: FrameRequestCallback = () => {};
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(fn => {tick = fn; return 1;});
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  const mounted = await mountNativeVn({core, projectIndexURL: "http://localhost/index.json",
    contentDigest: "a".repeat(64), runtimeBaseURL: "http://localhost/core/"}, document.body, window,
  null, {signal: new AbortController().signal} as AdapterContentOptions, vi.fn());
  try {
    const canvas = document.querySelector("canvas")!;
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
    const events: PointerEvent[] = [], mouseDown = vi.fn();
    for (const type of ["pointermove", "pointerdown", "pointerup"]) {
      canvas.addEventListener(type, event => events.push(event as PointerEvent));
    }
    canvas.addEventListener("mousedown", mouseDown);
    tick(0); tick(16); pad.axes[1] = -1; tick(32); pad.axes[1] = 0;
    pad.buttons[0] = {pressed: true, touched: true, value: 1}; tick(48);
    pad.buttons[0] = {pressed: false, touched: false, value: 0}; tick(64);
    expect(events.filter(event => event.type === "pointermove")[0]?.clientY).toBeLessThan(300);
    expect(events.filter(event => event.type === "pointerdown")).toHaveLength(1);
    expect(events.filter(event => event.type === "pointerup")).toHaveLength(1);
    expect(events.find(event => event.type === "pointerdown")).toMatchObject({button: 0, pointerType: "mouse"});
    expect(mouseDown).not.toHaveBeenCalled();
  } finally {await mounted.exit();}
  expect(document.querySelector("[data-gamepad-cursor]")).toBeNull();
});

it.each(["softpal"] as const)("scopes %s saves and mount visibility to the explicit overlay", async core => {
  vi.mocked(IndexedProjectContent).mockImplementation(function () {
    return {project: async () => [], read: vi.fn(), close: async () => {}} as unknown as IndexedProjectContent;
  });
  const create = vi.fn(async () => ({close: async () => {}}));
  vi.mocked(loadCoreModule).mockResolvedValue({module: {abi: core + "-host-v1", create}, assets: {}, close() {}});
  const digest = "a".repeat(64), overlayRoot = ".retrom/patches/chs", overlayFontPath = overlayRoot + "/font.ttf";
  const mounted = await mountNativeVn({core, overlayRoot, overlayFontPath, projectIndexURL: "http://localhost/index.json",
    contentDigest: digest, runtimeBaseURL: "http://localhost/core/"}, document.body, window,
  null, {signal: new AbortController().signal} as AdapterContentOptions, vi.fn());
  try {
    expect(create).toHaveBeenCalledWith(expect.objectContaining({identity: digest + ":" + overlayRoot,
      overlayRoots: [overlayRoot], overlayFontPath}));
    expect(IndexedProjectContent).toHaveBeenLastCalledWith(expect.anything(), expect.any(String),
      expect.objectContaining({overlayRoots: [overlayRoot]}));
  } finally {await mounted.exit();}
});

it("mounts a SoftPAL translation ROM_BLOB as a synthetic TEXT_OVERRIDE.BIN overlay while preserving save identity", async () => {
  vi.mocked(IndexedProjectContent).mockImplementation(function () {
    return {project: async () => [], read: vi.fn(), close: async () => {}} as unknown as IndexedProjectContent;
  });
  const create = vi.fn(async () => ({close: async () => {}}));
  vi.mocked(loadCoreModule).mockResolvedValue({module: {abi: "softpal-host-v1", create}, assets: {}, close() {}});
  const digest = "a".repeat(64);
  const jsonBytes = new TextEncoder().encode(JSON.stringify({
    schemaVersion: 1,
    format: "retrom-vn-translation-v1",
    engine: "softpal",
    sourceDigest: digest,
    extractedAt: "2026-12-23T00:00:00Z",
    stats: {files: 1, entries: 1, speakers: 0},
    speakers: {},
    files: [{
      path: "data.pac/TEXT.DAT",
      entries: [{id: "5", kind: "dialogue", original: "おはよう", translation: "早上好", origHash: "12345678"}],
    }],
  }));
  const contentSession = {
    inputPolicy: () => ({mode: "EAGER", bridge: "NONE", result: "BYTES", maxFileBytes: 64 * 1024 * 1024,
      workspace: "NONE", writes: "DENY", contentLengthPolicy: "EXACT_IF_PRESENT"}),
    open: vi.fn(async () => ({id: "tr-1", close: vi.fn(async () => {})})),
    materialize: vi.fn(async () => ({kind: "BYTES", bytes: jsonBytes})),
    closeFile: vi.fn(),
  };
  const mounted = await mountNativeVn({
    core: "softpal",
    projectIndexURL: "http://localhost/index.json",
    contentDigest: digest,
    runtimeBaseURL: "http://localhost/core/",
    translation: {url: "http://localhost/translation.json", sha256: "b".repeat(64), sizeBytes: jsonBytes.byteLength},
  }, document.body, window, null, {
    signal: new AbortController().signal,
    contentSession,
  } as unknown as AdapterContentOptions, vi.fn());
  try {
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      identity: digest,
      overlayRoots: [".retrom/patches/retrom-translation"],
    }));
    const filter = vi.mocked(IndexedProjectContent).mock.lastCall?.[2];
    const override = filter?.syntheticFiles?.get(".retrom/patches/retrom-translation/TEXT_OVERRIDE.BIN");
    expect(override).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(override!.subarray(0, 8))).toBe("PALTXOV1");
  } finally {await mounted.exit();}
});
