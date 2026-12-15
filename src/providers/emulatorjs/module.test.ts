import {gzipSync} from "fflate";
import "../../../tests/emulatorjs-content-fixture.js";
import {decodeStoredCheckpoint} from "../../provider/checkpoint-storage.js";
import {afterEach, describe, expect, it, vi} from "vitest";

import type {RuntimeHostV1} from "../../provider/module-api.js";
import {createEmulatorJsPlayer} from "./provider-runtime.js";
import {launchEnvelope} from "../../../tests/emulatorjs-provider-fixtures.js";
import {createRuntime, providerApiVersion, providerId, providerVersion} from "./module.js";
import {hostFixture} from "../../../tests/provider-adapter-fixture.js";

const digest = "a".repeat(64);
const bundleDigest = "b".repeat(64);
afterEach(() => {vi.useRealTimers(); vi.unstubAllGlobals();});

describe("EmulatorJS Provider Module V1", () => {
  it("retains screenshot buffers before loading any core and restores the iframe on exit", async () => {
    const frame = document.createElement("iframe"); document.body.append(frame);
    const target = frame.contentWindow as Window & typeof globalThis & Record<string, unknown>;
    const original = vi.spyOn(target.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const parentContext = HTMLCanvasElement.prototype.getContext;
    const attributes = {alpha: false, antialias: false, preserveDrawingBuffer: false};
    const player = await createEmulatorJsPlayer(launchEnvelope(), hostFixture({
      mountFrame: async () => ({contentWindow: target, element: frame, origin: location.origin}),
    }), {
      "assets/4.2.3/data/cores/fceumm-wasm.data": {
        sha256: "8c449fd5c36646fb0769423ed6ffa9efbdfc21fbfdc9bac7952b559d34d5b493", sizeBytes: 1054015,
      },
    });
    try {
      const mounting = player.mount(document.createElement("div"));
      await vi.waitFor(() => expect(target.document.querySelector("script[data-retrom-loader]")).not.toBeNull());
      const canvas = target.document.createElement("canvas");
      canvas.getContext("webgl2", attributes);
      const requestedAttributes = original.mock.calls.at(-1)?.[1];
      target.EJS_emulator = {gameManager: {}};
      (target.EJS_ready as () => void)(); (target.EJS_onGameStart as () => void)();
      await mounting;
      expect(requestedAttributes).toEqual({...attributes, preserveDrawingBuffer: true});
      for (const kind of ["webgl", "experimental-webgl"]) {
        canvas.getContext(kind, attributes);
        expect(original).toHaveBeenLastCalledWith(kind, {...attributes, preserveDrawingBuffer: true});
      }
      expect(attributes.preserveDrawingBuffer).toBe(false);
      canvas.getContext("2d", {alpha: false});
      expect(original).toHaveBeenLastCalledWith("2d", {alpha: false});
      expect(HTMLCanvasElement.prototype.getContext).toBe(parentContext);
      await player.exit();
      canvas.getContext("webgl2", attributes);
      expect(original).toHaveBeenLastCalledWith("webgl2", attributes);
    } finally {await player.exit(); original.mockRestore(); frame.remove();}
  });

  it("exports one stable Provider identity for both embedded EmulatorJS releases", async () => {
    expect({providerApiVersion, providerId, providerVersion}).toEqual({
      providerApiVersion: 1,
      providerId: "emulatorjs",
      providerVersion: "0.0.0-dev",
    });
    const envelope = launchEnvelope();
    vi.stubGlobal("__RETROM_PROVIDER_ASSET_INDEX__", {
      "assets/4.2.3/data/cores/fceumm-wasm.data": {
        sha256: "8c449fd5c36646fb0769423ed6ffa9efbdfc21fbfdc9bac7952b559d34d5b493",
        sizeBytes: 1054015,
      },
    });
    expect((await createRuntime(envelope, hostFixture())).getState()).toBe("CREATED");
  });

  it("keeps mount pending until the real EmulatorJS game-start barrier", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const runtimeWindow = frame.contentWindow as Window & Record<string, unknown>;
    const host: RuntimeHostV1 = {
      loadRestore: vi.fn(async () => null),
      mountFrame: vi.fn(async () => ({contentWindow: runtimeWindow, element: frame, origin: location.origin})),
      reportDiagnostic: vi.fn(),
      signal: new AbortController().signal,
    };
    const player = await createEmulatorJsPlayer(launchEnvelope(), host, {
      "assets/4.2.3/data/cores/fceumm-wasm.data": {
        sha256: "8c449fd5c36646fb0769423ed6ffa9efbdfc21fbfdc9bac7952b559d34d5b493",
        sizeBytes: 1054015,
      },
    });

    let settled = false;
    const mounting = player.mount(document.createElement("div"));
    void mounting.finally(() => {settled = true;});
    await vi.waitFor(() => expect(runtimeWindow.document.querySelector("script[data-retrom-loader]")).not.toBeNull());
    expect(player.getState()).toBe("MOUNTING");
    expect(settled).toBe(false);

    runtimeWindow.EJS_emulator = {gameManager: {}};
    (runtimeWindow.EJS_ready as () => void)();
    await Promise.resolve();
    expect(player.getState()).toBe("MOUNTING");
    expect(settled).toBe(false);

    (runtimeWindow.EJS_onGameStart as () => void)();
    await mounting;
    expect(player.getState()).toBe("RUNNING");
  });

  it("resumes the main loop after an initial checkpoint restore", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const runtimeWindow = frame.contentWindow as Window & Record<string, unknown>;
    runtimeWindow.fetch = vi.fn(async () => new Response("ok"));
    const envelope = launchEnvelope();
    envelope.restore = {kind: "HTTP",
      format: "emulatorjs-state-v1-storage-v1", sha256: digest, sizeBytes: 3, url: "/runtime/session/restore",
    };
    const host: RuntimeHostV1 = {
      loadRestore: vi.fn(async () => gzipSync(Uint8Array.of(1, 2, 3))),
      mountFrame: vi.fn(async () => ({contentWindow: runtimeWindow, element: frame, origin: location.origin})),
      reportDiagnostic: vi.fn(),
      signal: new AbortController().signal,
    };
    const player = await createEmulatorJsPlayer(envelope, host, {
      "assets/4.2.3/data/cores/fceumm-wasm.data": {
        sha256: "8c449fd5c36646fb0769423ed6ffa9efbdfc21fbfdc9bac7952b559d34d5b493",
        sizeBytes: 1054015,
      },
    });
    const toggleMainLoop = vi.fn();
    const loadExplicitStateAndWait = vi.fn(async () => undefined);
    const mounting = player.mount(document.createElement("div"));
    await vi.waitFor(() => expect(runtimeWindow.document.querySelector("script[data-retrom-loader]")).not.toBeNull());
    expect(runtimeWindow.EJS_DEBUG_XX).toBe(false);
    runtimeWindow.EJS_emulator = {
      gameManager: {loadExplicitStateAndWait, toggleMainLoop}, paused: true,
    };
    (runtimeWindow.EJS_ready as () => void)();
    (runtimeWindow.EJS_onGameStart as () => void)();
    await mounting;

    expect(loadExplicitStateAndWait).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]));
    expect(toggleMainLoop).toHaveBeenLastCalledWith(true);
    expect(player.getState()).toBe("RUNNING");
  });

  it("fails once and removes scoped globals when the loader fails", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const runtimeWindow = frame.contentWindow as Window & Record<string, unknown>;
    const host: RuntimeHostV1 = {
      loadRestore: vi.fn(async () => null),
      mountFrame: vi.fn(async () => ({contentWindow: runtimeWindow, element: frame, origin: location.origin})),
      reportDiagnostic: vi.fn(),
      signal: new AbortController().signal,
    };
    const player = await createEmulatorJsPlayer(launchEnvelope(), host, {
      "assets/4.2.3/data/cores/fceumm-wasm.data": {
        sha256: "8c449fd5c36646fb0769423ed6ffa9efbdfc21fbfdc9bac7952b559d34d5b493",
        sizeBytes: 1054015,
      },
    });
    const events: string[] = [];
    player.subscribe((event) => events.push(event.type));

    const mounting = player.mount(document.createElement("div"));
    const loader = await vi.waitFor(() => {
      const value = runtimeWindow.document.querySelector<HTMLScriptElement>("script[data-retrom-loader]");
      expect(value).not.toBeNull();
      return value!;
    });
    loader.dispatchEvent(new Event("error"));
    loader.dispatchEvent(new Event("error"));

    await expect(mounting).rejects.toMatchObject({code: "PLAYER_RUNTIME_LOADER_FAILED"});
    expect(events.filter((event) => event === "FATAL_ERROR")).toHaveLength(1);
    expect(player.getState()).toBe("FAILED");
    expect(runtimeWindow.document.querySelector("script[data-retrom-loader]")).toBeNull();
    expect(runtimeWindow.EJS_core).toBeUndefined();
    await Promise.all([player.exit(), player.exit()]);
    expect(player.getState()).toBe("FAILED");
  });

  it("projects a target declaration and scoped resources into an isolated EJS frame", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const runtimeWindow = frame.contentWindow as Window & Record<string, unknown>;
    const host: RuntimeHostV1 = {
      loadRestore: vi.fn(async () => null),
      mountFrame: vi.fn(async () => ({contentWindow: runtimeWindow, element: frame, origin: location.origin})),
      reportDiagnostic: vi.fn(),
      signal: new AbortController().signal,
    };
    const player = await createEmulatorJsPlayer(launchEnvelope(), host, {
      "assets/4.2.3/data/cores/fceumm-wasm.data": {
        sha256: "8c449fd5c36646fb0769423ed6ffa9efbdfc21fbfdc9bac7952b559d34d5b493",
        sizeBytes: 1054015,
      },
    });
    const mounting = player.mount(document.createElement("div"));
    await vi.waitFor(() => expect(runtimeWindow.document.querySelector("script[data-retrom-loader]")).not.toBeNull());
    expect(runtimeWindow.EJS_core).toBe("fceumm");
    expect(runtimeWindow.EJS_gameUrl).toBeInstanceOf(runtimeWindow.File as typeof File);
    expect((runtimeWindow.EJS_gameUrl as File).name).toBe("game.nes");
    expect(runtimeWindow.EJS_pathtodata).toBe(`/runtime/providers/emulatorjs/${bundleDigest}/assets/4.2.3/data/`);
    expect(runtimeWindow.EJS_paths).toEqual({
      "fceumm-wasm.data": expect.stringMatching(/^blob:/u),
    });
    expect(runtimeWindow.EJS_defaultOptions).toMatchObject({webgl2Enabled: "enabled"});
    const defaultControls = runtimeWindow.EJS_defaultControls as Record<
      number, Record<number, {value: string; value2?: string}>
    >;
    expect(Object.keys(defaultControls)).toHaveLength(4);
    expect(Object.keys(defaultControls[0])).toHaveLength(30);
    expect(defaultControls[0]).toMatchObject({
      0: {value: "j", value2: "BUTTON_2"},
      2: {value: "5", value2: "SELECT"},
      3: {value: "1", value2: "START"},
      8: {value: "k", value2: "BUTTON_1"},
    });
    expect(defaultControls[1]).toMatchObject({
      0: {value: "numpad 1"},
      2: {value: ""},
      3: {value: "2"},
      8: {value: "numpad 2"},
    });
    expect(runtimeWindow.EJS_shaders).toMatchObject({
      "retrom-sharp-bilinear": {shader: {type: "text"}},
      "retrom-adaptive-sharpen": {shader: {type: "text"}},
    });
    expect(runtimeWindow.document.querySelector<HTMLScriptElement>("script[data-retrom-loader]")?.src)
      .toContain(`/runtime/providers/emulatorjs/${bundleDigest}/assets/4.2.3/data/loader.js`);

    const toggleMainLoop = vi.fn();
    const callEvent = vi.fn();
    const RuntimeUint8Array = runtimeWindow.Uint8Array as Uint8ArrayConstructor;
    const crossRealmState = new RuntimeUint8Array([1, 2]);
    runtimeWindow.EJS_emulator = {
      canvas: document.createElement("canvas"),
      gameManager: {getFrameNum: () => 42, getState: () => crossRealmState, toggleMainLoop},
      callEvent,
      on: vi.fn(),
      paused: false,
      setVolume: vi.fn(),
    };
    (runtimeWindow.EJS_ready as () => void)();
    (runtimeWindow.EJS_onGameStart as () => void)();
    await mounting;
    expect(player.getFrameCount()).toBe(42);
    const focus = vi.spyOn(player.getCanvas()!, "focus");
    await player.pause();
    const saved = await player.checkpoint();
    expect(saved.format).toBe("emulatorjs-state-v1-storage-v1");
    expect(await decodeStoredCheckpoint(saved.bytes, saved.format, 268435456)).toEqual(new Uint8Array([1, 2]));
    expect(player.getState()).toBe("PAUSED");
    expect(toggleMainLoop.mock.calls).toEqual([[false]]);
    expect(focus).not.toHaveBeenCalled();
    await player.resume();
    expect(toggleMainLoop).toHaveBeenLastCalledWith(true);
    expect(focus).toHaveBeenCalledWith({preventScroll: true});
    vi.useFakeTimers();
    const exiting = player.exit();
    await vi.advanceTimersByTimeAsync(1_100);
    await exiting;
    expect(callEvent).toHaveBeenCalledTimes(1);
    expect(callEvent).toHaveBeenCalledWith("exit");
    expect(player.getState()).toBe("EXITED");
  });

  it("captures the displayed EmulatorJS output instead of raw canvas readback", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const runtimeWindow = frame.contentWindow as Window & Record<string, unknown>;
    const host: RuntimeHostV1 = {
      loadRestore: vi.fn(async () => null),
      mountFrame: vi.fn(async () => ({contentWindow: runtimeWindow, element: frame, origin: location.origin})),
      reportDiagnostic: vi.fn(),
      signal: new AbortController().signal,
    };
    const player = await createEmulatorJsPlayer(launchEnvelope(), host, {
      "assets/4.2.3/data/cores/fceumm-wasm.data": {
        sha256: "8c449fd5c36646fb0769423ed6ffa9efbdfc21fbfdc9bac7952b559d34d5b493",
        sizeBytes: 1054015,
      },
    });
    const mounting = player.mount(document.createElement("div"));
    await vi.waitFor(() => expect(runtimeWindow.document.querySelector("script[data-retrom-loader]")).not.toBeNull());
    expect(runtimeWindow.document.documentElement.classList.contains("retrom-native-menu-locked")).toBe(true);
    expect(runtimeWindow.document.querySelector("style[data-retrom-player-frame]")).not.toBeNull();
    const displayed = new Blob(["displayed"], {type: "image/png"});
    const takeScreenshot = vi.fn(async () => ({blob: displayed, format: "png"}));
    runtimeWindow.EJS_emulator = {
      canvas: document.createElement("canvas"),
      capture: {photo: {format: "png", source: "canvas", upscale: 2}},
      gameManager: {},
      takeScreenshot,
    };
    (runtimeWindow.EJS_ready as () => void)();
    (runtimeWindow.EJS_onGameStart as () => void)();
    await mounting;

    const screenshot = await player.screenshot();
    expect(screenshot).not.toBe(displayed);
    expect(screenshot).toMatchObject({size: displayed.size, type: "image/png"});
    expect(new Uint8Array(await screenshot.arrayBuffer()))
      .toEqual(new Uint8Array(await displayed.arrayBuffer()));
    expect(takeScreenshot).toHaveBeenCalledWith("canvas", "png", 2);
  });

  it("owns volume, pause, video modes, debug access and native settings", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const runtimeWindow = frame.contentWindow as Window & Record<string, unknown>;
    const host: RuntimeHostV1 = {
      loadRestore: vi.fn(async () => null),
      mountFrame: vi.fn(async () => ({contentWindow: runtimeWindow, element: frame, origin: location.origin})),
      reportDiagnostic: vi.fn(),
      signal: new AbortController().signal,
    };
    const player = await createEmulatorJsPlayer(launchEnvelope(), host, {
      "assets/4.2.3/data/cores/fceumm-wasm.data": {
        sha256: "8c449fd5c36646fb0769423ed6ffa9efbdfc21fbfdc9bac7952b559d34d5b493",
        sizeBytes: 1054015,
      },
    });
    const mounting = player.mount(document.createElement("div"));
    await vi.waitFor(() => expect(runtimeWindow.document.querySelector("script[data-retrom-loader]")).not.toBeNull());
    const canvas = runtimeWindow.document.createElement("canvas");
    const controlMenu = runtimeWindow.document.createElement("div");
    controlMenu.style.display = "none";
    const settingsMenu = runtimeWindow.document.createElement("div");
    const displayButton = runtimeWindow.document.createElement("button");
    displayButton.className = "ejs_settings_main_bar";
    displayButton.textContent = "Graphics Settings";
    const coreButton = runtimeWindow.document.createElement("button");
    coreButton.className = "ejs_settings_main_bar";
    coreButton.textContent = "Backend Core Options";
    settingsMenu.append(displayButton, coreButton);
    const changeSettingOption = vi.fn();
    const closeSettingsMenu = vi.fn();
    const menu = {close: vi.fn(), open: vi.fn()};
    const setVolume = vi.fn();
    const toggleMainLoop = vi.fn();
    displayButton.addEventListener("click", () => toggleMainLoop(true));
    runtimeWindow.EJS_emulator = {
      canvas, changeSettingOption, closeSettingsMenu, controlMenu,
      gameManager: {getFrameNum: () => 314, toggleMainLoop}, menu,
      paused: false, setVolume, settingsMenu,
    };
    (runtimeWindow.EJS_ready as () => void)();
    (runtimeWindow.EJS_onGameStart as () => void)();
    await mounting;

    await player.setVolume(0.35);
    expect(setVolume).toHaveBeenCalledWith(0.35);
    await expect(player.setVolume(Number.NaN)).rejects.toMatchObject({code: "PLAYER_RUNTIME_CONTRACT_INVALID"});
    for (const [mode, shader, imageRendering] of [
      ["sharp-bilinear", "retrom-sharp-bilinear", "pixelated"],
      ["pixel", "retrom-passthrough", "pixelated"],
      ["adaptive-sharpen", "retrom-adaptive-sharpen", "auto"],
      ["smooth", "sabr", "auto"],
      ["original", "retrom-passthrough", "auto"],
    ] as const) {
      await player.setVideoMode(mode);
      expect(changeSettingOption).toHaveBeenLastCalledWith("shader", shader);
      expect(canvas.style.getPropertyValue("image-rendering")).toBe(imageRendering);
      expect(canvas.style.getPropertyPriority("image-rendering")).toBe("important");
    }
    await player.pause();
    await player.pause();
    await player.resume();
    await player.resume();
    expect(toggleMainLoop.mock.calls).toEqual([[false], [true]]);
    expect(player.getFrameCount()).toBe(314);
    expect(player.getCanvas()).toBe(canvas);

    await player.openNativeSettings("controls");
    expect(controlMenu.style.display).toBe("");
    await player.pause();
    await player.openNativeSettings("display");
    expect(menu.open).toHaveBeenLastCalledWith(true);
    expect(toggleMainLoop).toHaveBeenLastCalledWith(false);
    expect(player.getState()).toBe("PAUSED");
    expect(runtimeWindow.document.documentElement.classList.contains("retrom-native-settings-open")).toBe(true);
    await player.openNativeSettings("core");
    await player.closeNativeSettings();
    expect(controlMenu.style.display).toBe("none");
    expect(closeSettingsMenu).toHaveBeenCalled();
    expect(menu.close).toHaveBeenCalled();
    expect(runtimeWindow.document.documentElement.classList.contains("retrom-native-settings-open")).toBe(false);
  });

  it("installs, updates and removes the scoped immersive input filter", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const runtimeWindow = frame.contentWindow as Window & Record<string, unknown>;
    const first = gamepad(0, true, false);
    const second = gamepad(1, false, true);
    const nativeGetGamepads = vi.fn(() => [first, second] as unknown as Gamepad[]);
    Object.defineProperty(runtimeWindow.navigator, "getGamepads", {
      configurable: true, value: nativeGetGamepads, writable: true,
    });
    const host: RuntimeHostV1 = {
      loadRestore: vi.fn(async () => null),
      mountFrame: vi.fn(async () => ({contentWindow: runtimeWindow, element: frame, origin: location.origin})),
      reportDiagnostic: vi.fn(),
      signal: new AbortController().signal,
    };
    const player = await createEmulatorJsPlayer(launchEnvelope(), host, {
      "assets/4.2.3/data/cores/fceumm-wasm.data": {
        sha256: "8c449fd5c36646fb0769423ed6ffa9efbdfc21fbfdc9bac7952b559d34d5b493",
        sizeBytes: 1054015,
      },
    });
    await player.setInputFilter({activeGamepadIndex: 0, suppressInput: false});
    const mounting = player.mount(document.createElement("div"));
    await vi.waitFor(() => expect(runtimeWindow.document.querySelector("script[data-retrom-loader]")).not.toBeNull());
    const installed = runtimeWindow.navigator.getGamepads;
    expect(installed).not.toBe(nativeGetGamepads);
    let filtered = installed.call(runtimeWindow.navigator);
    expect(filtered[0]?.buttons[8]?.pressed).toBe(false);
    expect(filtered[1]).toBe(second);

    await player.setInputFilter({activeGamepadIndex: 0, suppressInput: true});
    filtered = runtimeWindow.navigator.getGamepads();
    expect(filtered.flatMap((pad) => [...(pad?.buttons ?? [])]).every((button) => !button.pressed && button.value === 0))
      .toBe(true);
    expect(filtered.flatMap((pad) => [...(pad?.axes ?? [])]).every((axis) => axis === 0)).toBe(true);
    await expect(player.setInputFilter({activeGamepadIndex: -1, suppressInput: false}))
      .rejects.toMatchObject({code: "PLAYER_RUNTIME_CONTRACT_INVALID"});
    await player.setInputFilter(null);
    expect(runtimeWindow.navigator.getGamepads).toBe(nativeGetGamepads);

    runtimeWindow.EJS_emulator = {gameManager: {}};
    (runtimeWindow.EJS_ready as () => void)();
    (runtimeWindow.EJS_onGameStart as () => void)();
    await mounting;
    await player.setInputFilter({activeGamepadIndex: 0, suppressInput: true});
    await player.exit();
    expect(runtimeWindow.navigator.getGamepads).toBe(nativeGetGamepads);
  });

  it("focuses the runtime window and canvas or .ejs_parent on mount unless input is suppressed", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const runtimeWindow = frame.contentWindow as Window & Record<string, unknown>;
    Object.defineProperty(runtimeWindow.navigator, "getGamepads", {configurable: true, value: () => [], writable: true});
    const windowFocus = vi.spyOn(runtimeWindow, "focus").mockImplementation(() => undefined);
    const assets = {
      "assets/4.2.3/data/cores/fceumm-wasm.data": {
        sha256: "8c449fd5c36646fb0769423ed6ffa9efbdfc21fbfdc9bac7952b559d34d5b493",
        sizeBytes: 1054015,
      },
    };
    const host = (): RuntimeHostV1 => ({
      loadRestore: vi.fn(async () => null),
      mountFrame: vi.fn(async () => ({contentWindow: runtimeWindow, element: frame, origin: location.origin})),
      reportDiagnostic: vi.fn(),
      signal: new AbortController().signal,
    });
    const first = await createEmulatorJsPlayer(launchEnvelope(), host(), assets);
    try {
      const mounting = first.mount(document.createElement("div"));
      await vi.waitFor(() => expect(runtimeWindow.document.querySelector("script[data-retrom-loader]")).not.toBeNull());
      const parent = runtimeWindow.document.createElement("div");
      parent.className = "ejs_parent";
      parent.tabIndex = -1;
      const canvas = runtimeWindow.document.createElement("canvas");
      parent.append(canvas);
      runtimeWindow.document.body.append(parent);
      runtimeWindow.EJS_emulator = {canvas, elements: {parent}, gameManager: {toggleMainLoop: vi.fn()}};
      (runtimeWindow.EJS_ready as () => void)();
      (runtimeWindow.EJS_onGameStart as () => void)();
      await mounting;
      expect(windowFocus).toHaveBeenCalledOnce();
      expect(runtimeWindow.document.activeElement).toBe(canvas);
      await first.exit();

      windowFocus.mockClear();
      const second = await createEmulatorJsPlayer(launchEnvelope(), host(), assets);
      try {
        const mountingSecond = second.mount(document.createElement("div"));
        await vi.waitFor(() => expect(runtimeWindow.document.querySelector("script[data-retrom-loader]")).not.toBeNull());
        const fallbackParent = runtimeWindow.document.createElement("div");
        fallbackParent.className = "ejs_parent";
        fallbackParent.tabIndex = -1;
        runtimeWindow.document.body.append(fallbackParent);
        // Detached canvas outside .ejs_parent falls back to .ejs_parent so EJS keyChange receives keys.
        const detachedCanvas = runtimeWindow.document.createElement("canvas");
        runtimeWindow.EJS_emulator = {canvas: detachedCanvas, elements: {parent: fallbackParent}, gameManager: {}};
        (runtimeWindow.EJS_ready as () => void)();
        (runtimeWindow.EJS_onGameStart as () => void)();
        await mountingSecond;
        expect(windowFocus).toHaveBeenCalledOnce();
        expect(runtimeWindow.document.activeElement).toBe(fallbackParent);
      } finally {await second.exit();}

      windowFocus.mockClear();
      const third = await createEmulatorJsPlayer(launchEnvelope(), host(), assets);
      try {
        await third.setInputFilter({activeGamepadIndex: null, suppressInput: true});
        const mountingThird = third.mount(document.createElement("div"));
        await vi.waitFor(() => expect(runtimeWindow.document.querySelector("script[data-retrom-loader]")).not.toBeNull());
        runtimeWindow.EJS_emulator = {canvas: runtimeWindow.document.createElement("canvas"), gameManager: {}};
        (runtimeWindow.EJS_ready as () => void)();
        (runtimeWindow.EJS_onGameStart as () => void)();
        await mountingThird;
        expect(windowFocus).not.toHaveBeenCalled();
      } finally {await third.exit();}
    } finally {frame.remove();}
  });

  it("fails startup immediately with PLAYER_WEBGL_UNAVAILABLE instead of timing out when WebGL initialization fails", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const runtimeWindow = frame.contentWindow as Window & typeof globalThis & Record<string, unknown>;
    const events: unknown[] = [];
    const player = await createEmulatorJsPlayer(launchEnvelope(), hostFixture({
      mountFrame: async () => ({contentWindow: runtimeWindow, element: frame, origin: location.origin}),
    }), {
      "assets/4.2.3/data/cores/fceumm-wasm.data": {
        sha256: "8c449fd5c36646fb0769423ed6ffa9efbdfc21fbfdc9bac7952b559d34d5b493", sizeBytes: 1054015,
      },
    });
    player.subscribe(event => events.push(event));
    try {
      const mounting = player.mount(document.createElement("div"));
      await vi.waitFor(() => expect(runtimeWindow.document.querySelector("script[data-retrom-loader]")).not.toBeNull());
      Reflect.set(runtimeWindow, "EJS_Runtime", async (config: {printErr?: (line: string) => void}) => {
        config.printErr?.("[EMSCRIPTEN/WebGL] Failed to initialize webgl.");
        return {_retrom_content_load_result: () => 0};
      });
      await (runtimeWindow.EJS_Runtime as (config: object) => Promise<unknown>)({});
      await expect(mounting).rejects.toMatchObject({code: "PLAYER_WEBGL_UNAVAILABLE"});
      expect(events).toContainEqual(expect.objectContaining({
        type: "FATAL_ERROR",
        failure: expect.objectContaining({
          code: "PLAYER_WEBGL_UNAVAILABLE", category: "CORE", phase: "STARTUP",
          diagnostics: expect.arrayContaining([expect.objectContaining({source: "CORE", message: "[EMSCRIPTEN/WebGL] Failed to initialize webgl."})]),
        }),
      }));
    } finally {await player.exit(); frame.remove();}
  });

  it("fails startup immediately when a connected canvas cannot create a WebGL context, and reports runtime webglcontextlost", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const runtimeWindow = frame.contentWindow as Window & typeof globalThis & Record<string, unknown>;
    const original = vi.spyOn(runtimeWindow.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const assets = {
      "assets/4.2.3/data/cores/fceumm-wasm.data": {
        sha256: "8c449fd5c36646fb0769423ed6ffa9efbdfc21fbfdc9bac7952b559d34d5b493", sizeBytes: 1054015,
      },
    };
    const blockedEvents: unknown[] = [];
    const blocked = await createEmulatorJsPlayer(launchEnvelope(), hostFixture({
      mountFrame: async () => ({contentWindow: runtimeWindow, element: frame, origin: location.origin}),
    }), assets);
    blocked.subscribe(event => blockedEvents.push(event));
    try {
      const mounting = blocked.mount(document.createElement("div"));
      await vi.waitFor(() => expect(runtimeWindow.document.querySelector("script[data-retrom-loader]")).not.toBeNull());
      const canvas = runtimeWindow.document.createElement("canvas");
      runtimeWindow.document.body.append(canvas);
      const creationError = new Event("webglcontextcreationerror", {cancelable: true});
      Object.defineProperty(creationError, "statusMessage", {value: "WebGL blocked by browser GPU cooldown"});
      canvas.dispatchEvent(creationError);
      expect(canvas.getContext("webgl2")).toBeNull();
      await expect(mounting).rejects.toMatchObject({code: "PLAYER_WEBGL_UNAVAILABLE"});
      expect(blockedEvents).toContainEqual(expect.objectContaining({
        type: "FATAL_ERROR",
        failure: expect.objectContaining({
          code: "PLAYER_WEBGL_UNAVAILABLE", category: "CORE", phase: "STARTUP",
          diagnostics: expect.arrayContaining([expect.objectContaining({source: "CORE", message: expect.stringContaining("WebGL blocked by browser GPU cooldown")})]),
        }),
      }));
    } finally {await blocked.exit();}

    const fakeContext = {} as unknown as WebGL2RenderingContext;
    original.mockReturnValue(fakeContext);
    const runningEvents: unknown[] = [];
    const active = await createEmulatorJsPlayer(launchEnvelope(), hostFixture({
      mountFrame: async () => ({contentWindow: runtimeWindow, element: frame, origin: location.origin}),
    }), assets);
    active.subscribe(event => runningEvents.push(event));
    try {
      const mounting = active.mount(document.createElement("div"));
      await vi.waitFor(() => expect(runtimeWindow.document.querySelector("script[data-retrom-loader]")).not.toBeNull());
      const canvas = runtimeWindow.document.createElement("canvas");
      runtimeWindow.document.body.append(canvas);
      expect(canvas.getContext("webgl2")).toBe(fakeContext);
      runtimeWindow.EJS_emulator = {canvas, gameManager: {}};
      (runtimeWindow.EJS_ready as () => void)();
      (runtimeWindow.EJS_onGameStart as () => void)();
      await mounting;
      canvas.dispatchEvent(new Event("webglcontextlost", {cancelable: true}));
      expect(active.getState()).toBe("FAILED");
      expect(runningEvents).toContainEqual(expect.objectContaining({
        type: "FATAL_ERROR",
        failure: expect.objectContaining({code: "PLAYER_WEBGL_CONTEXT_LOST", category: "CORE", phase: "PLAYING"}),
      }));
    } finally {await active.exit(); original.mockRestore(); frame.remove();}
  });

});

function gamepad(index: number, select: boolean, start: boolean) {
  const buttons = Array.from({length: 16}, () => ({pressed: false, touched: false, value: 0}));
  buttons[8] = {pressed: select, touched: select, value: select ? 1 : 0};
  buttons[9] = {pressed: start, touched: start, value: start ? 1 : 0};
  return {
    axes: [0.25, -0.5], buttons, connected: true, id: `pad-${index}`,
    index, mapping: "standard" as const, timestamp: 1,
  };
}
