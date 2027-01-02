import {gzipSync} from "fflate";
import {decodeStoredCheckpoint, nativeCheckpointFormat} from "../../provider/checkpoint-storage.js";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import type {RuntimeEventV1, RuntimeHostV1} from "../../provider/module-api.js";
import {adapterFixture, hostFixture} from "../../../tests/provider-adapter-fixture.js";
import {gamepad, rpgMvEnvelope, targetEnvelope, wasmEnvelope} from "../../../tests/provider-fixtures.js";
import {retromRuntimeProviderDefinition} from "./catalog.js";
import {createRetromRuntimePlayer} from "./provider-runtime.js";
import {mountTargetAdapter} from "./target-adapter.js";
import * as provider from "./module.js";

vi.mock("./target-adapter.js", () => ({mountTargetAdapter: vi.fn()}));
beforeEach(() => {vi.mocked(mountTargetAdapter).mockReset();});
afterEach(() => {document.body.replaceChildren(); vi.useRealTimers();});

describe("retrom-runtime Provider Module V1", () => {
  it("fits a non-square-pixel core to its display aspect without changing its frame buffer", async () => {
    const frame = document.createElement("iframe"); document.body.append(frame);
    const realm = frame.contentWindow!;
    const canvas = realm.document.createElement("canvas"); canvas.width = 560; canvas.height = 192;
    let aspect = 4 / 3;
    const adapter = Object.assign(adapterFixture({getCanvas: () => canvas}), {getDisplayAspectRatio: () => aspect});
    vi.mocked(mountTargetAdapter).mockImplementation(async (_request, target) => {target.append(canvas); return adapter;});
    const host = hostFixture({mountFrame: vi.fn(async () => ({contentWindow: realm, element: frame, origin: location.origin}))});
    const player = createRetromRuntimePlayer(wasmEnvelope(), host, {});
    try {
      await player.mount(document.createElement("div"));
      for (const [width, height, expectedWidth, expectedHeight] of [[1000, 900, 1000, 750], [600, 600, 600, 450], [1200, 900, 1200, 900]]) {
        Object.defineProperties(realm, {innerWidth: {configurable: true, value: width}, innerHeight: {configurable: true, value: height}});
        realm.dispatchEvent(new Event("resize"));
        expect(canvas.style.width).toBe(`${expectedWidth}px`); expect(canvas.style.height).toBe(`${expectedHeight}px`);
        expect([canvas.width, canvas.height]).toEqual([560, 192]);
      }
      // Mid-session OffscreenCanvas logical resize must re-fit without mutating canvas.width/height.
      aspect = 16 / 9;
      canvas.dataset.retromDisplaySize = "1280x720";
      await Promise.resolve();
      expect(canvas.style.width).toBe("1200px");
      expect(canvas.style.height).toBe("675px");
    } finally {await player.exit();}
  });
  it("uses smooth image-rendering by default for targets that omit pixel video mode", async () => {
    const frame = document.createElement("iframe"); document.body.append(frame);
    const realm = frame.contentWindow!;
    const canvas = realm.document.createElement("canvas");
    vi.mocked(mountTargetAdapter).mockImplementation(async (_request, target) => {target.append(canvas); return adapterFixture({getCanvas: () => canvas});});
    const host = hostFixture({mountFrame: vi.fn(async () => ({contentWindow: realm, element: frame, origin: location.origin}))});
    const envelope = wasmEnvelope();
    envelope.runtime.capabilities.videoModes = ["original", "smooth"];
    const player = createRetromRuntimePlayer(envelope, host, {});
    try {
      await player.mount(document.createElement("div"));
      const style = realm.document.querySelector("style[data-retrom-runtime-frame]")!;
      expect(style.textContent).toContain("image-rendering:auto");
      expect(style.textContent).not.toContain("image-rendering:pixelated");
    } finally {await player.exit();}
  });
  it("declares original and smooth video modes without pixel for all visual novel targets", () => {
    const vnTargets = [
      "ai5", "artemis", "avg32", "bgi", "catsystem2", "cmvs", "fvp",
      "kirikiri2-kag", "nexas", "onscripter-yuri", "reallive", "renpy", "shiina",
      "siglus", "softpal", "system3", "systemnnn", "tyranoscript",
      "xsystem35", "xsystem4", "yuris",
    ];
    for (const id of vnTargets) {
      const target = retromRuntimeProviderDefinition.targets.find(entry => entry.id === id);
      expect(target?.videoModes, id).toEqual(["original", "smooth"]);
    }
    const love = retromRuntimeProviderDefinition.targets.find(entry => entry.id === "love2d");
    expect(love?.videoModes).toEqual(["original", "pixel", "smooth"]);
  });
  it("leaves a core-owned responsive canvas untouched across buffer and viewport resizes", async () => {
    const frame = document.createElement("iframe"); document.body.append(frame);
    const realm = frame.contentWindow!;
    const canvas = realm.document.createElement("canvas");
    canvas.style.cssText = "width:100%;height:100%";
    const original = canvas.style.cssText;
    const adapter = Object.assign(adapterFixture({getCanvas: () => canvas}), {canvasLayout: "CORE" as const});
    vi.mocked(mountTargetAdapter).mockImplementation(async (_request, target) => {
      target.append(canvas);
      // Core initialization can suspend after creating its visible surface.
      // The Provider must wait for the adapter's layout ownership declaration.
      await new Promise(resolve => setTimeout(resolve, 0));
      return adapter;
    });
    const host = hostFixture({mountFrame: vi.fn(async () => ({contentWindow: realm, element: frame, origin: location.origin}))});
    const player = createRetromRuntimePlayer(wasmEnvelope(), host, {});
    try {
      await player.mount(document.createElement("div"));
      expect(canvas.style.cssText).toBe(original);
      for (const [width, height] of [[1920, 1080], [900, 1280], [1280, 900]]) {
        Object.defineProperties(realm, {innerWidth: {configurable: true, value: width}, innerHeight: {configurable: true, value: height}});
        canvas.width = width * 2; canvas.height = height * 2;
        realm.dispatchEvent(new Event("resize"));
        await Promise.resolve();
        expect(canvas.style.cssText).toBe(original);
      }
    } finally {await player.exit();}
  });
  it("exposes ordinary play controls without a production proof interface", async () => {
    const player = await provider.createRuntime(wasmEnvelope(), hostFixture());
    expect(player).not.toHaveProperty("runValidationProbe");
    expect(player.getCapabilities()).not.toHaveProperty("validationProbes");
    for (const target of retromRuntimeProviderDefinition.targets.filter((entry) => entry.id.startsWith("rpgmaker-"))) {
      const expected = ["rpgmaker-mv", "rpgmaker-mz"].includes(target.id)
        ? {additionalProperties: false, properties: {overlayRoot: {format: "safe-path", maxLength: 240, type: "string"}}, required: [], type: "object"}
        : {additionalProperties: false, properties: {}, required: [], type: "object"};
      expect(target.targetOptionsSchema).toEqual(expected);
    }
    await player.exit();
  });

  it("exports only the current provider entry and exact identity", async () => {
    expect(Object.keys(provider).sort()).toEqual(["clearContentCache", "createRuntime", "inspectContentCache", "providerApiVersion", "providerId", "providerVersion", "reclaimContentCache"]);
    expect(provider).toMatchObject({providerApiVersion: 1, providerId: "retrom-runtime", providerVersion: "0.0.0-dev"});
    expect((await provider.createRuntime(wasmEnvelope(), hostFixture())).getState()).toBe("CREATED");
    await expect(provider.createRuntime({...wasmEnvelope(), providerId: "leaked"}, hostFixture()))
      .rejects.toThrow("PROVIDER_LAUNCH_REQUEST_INVALID");
  });

  it("rejects a Host that does not implement the closed Provider Module ABI", async () => {
    const host: RuntimeHostV1 = hostFixture();
    Reflect.deleteProperty(host, "signal");
    await expect(provider.createRuntime(wasmEnvelope(), host)).rejects.toThrow("PROVIDER_HOST_INVALID");
  });

  it("requires a stable storage owner only for CatSystem2", async () => {
    await expect(provider.createRuntime(targetEnvelope("catsystem2"), hostFixture())).rejects.toThrow("PROVIDER_HOST_INVALID");
    const storageOwner = "33333333-3333-4333-8333-333333333333";
    const player = await provider.createRuntime(targetEnvelope("catsystem2"), Object.assign(hostFixture(), {storageOwner}));
    await player.exit();
    await expect(provider.createRuntime(wasmEnvelope(), Object.assign(hostFixture(), {storageOwner: "unsuitable"})))
      .rejects.toThrow("PROVIDER_HOST_INVALID");
  });

  it("accepts only the declared touch stick modes", async () => {
    for (const touchStickMode of ["FIXED", "FLOATING"] as const) {
      expect((await provider.createRuntime(wasmEnvelope(), {...hostFixture(), touchStickMode})).getState()).toBe("CREATED");
    }
    const host = {...hostFixture(), touchStickMode: "SLIDE"} as unknown as RuntimeHostV1;
    await expect(provider.createRuntime(wasmEnvelope(), host)).rejects.toThrow("PROVIDER_HOST_INVALID");
  });

  it("rejects unknown nested fields and declaration mismatches at creation", async () => {
    for (const mutate of [
      (v: ReturnType<typeof wasmEnvelope>) => Object.assign(v.session, {adapterId: "leaked"}),
      (v: ReturnType<typeof wasmEnvelope>) => Object.assign(v.runtime, {routeKey: "leaked"}),
      (v: ReturnType<typeof wasmEnvelope>) => Object.assign(v.runtime.capabilities, {extra: true}),
      (v: ReturnType<typeof wasmEnvelope>) => Object.assign(v.runtime.capabilities, {validationProbes: []}),
      (v: ReturnType<typeof wasmEnvelope>) => Object.assign(v, {validation: null}),
      (v: ReturnType<typeof wasmEnvelope>) => Object.assign(v.session, {purpose: "RUNTIME_VALIDATION"}),
      (v: ReturnType<typeof wasmEnvelope>) => Object.assign(v.resources[0], {mountPath: "/game"}),
      (v: ReturnType<typeof wasmEnvelope>) => Object.assign(v.targetOptions, {core: "leaked"}),
      (v: ReturnType<typeof wasmEnvelope>) => Object.assign(v.restore!, {payloadKind: "leaked"}),
      (v: ReturnType<typeof wasmEnvelope>) => {v.runtime.capabilities.pause = false;},
      (v: ReturnType<typeof wasmEnvelope>) => {v.runtime.checkpoint!.maxBytes += 1;},
      (v: ReturnType<typeof wasmEnvelope>) => Object.assign(v.resources[0], {rangeRequired: true}),
      (v: ReturnType<typeof wasmEnvelope>) => Object.assign(v.resources[0], {url: "https://evil.example/cart.wasm"}),
      (v: ReturnType<typeof wasmEnvelope>) => Object.assign(v.runtime, {targetContractSha256: "d".repeat(64)}),
    ]) {
      const candidate = structuredClone(wasmEnvelope());
      mutate(candidate);
      await expect(provider.createRuntime(candidate, hostFixture())).rejects.toThrow("PROVIDER_LAUNCH_REQUEST_INVALID");
    }
    expect(mountTargetAdapter).not.toHaveBeenCalled();
  });

  it("passes restore bytes and diagnostics directly to a core adapter", async () => {
    const adapter = adapterFixture();
    vi.mocked(mountTargetAdapter).mockResolvedValue(adapter);
    const restore = Uint8Array.of(1, 2, 3);
    const host = hostFixture({loadRestore: vi.fn(async () => gzipSync(restore))});
    const player = await provider.createRuntime(wasmEnvelope(), host);
    await player.mount(document.createElement("div"));
    expect(mountTargetAdapter).toHaveBeenCalledWith(wasmEnvelope(), expect.objectContaining({id: "game"}),
      expect.objectContaining({restorePayload: restore}));
    vi.mocked(mountTargetAdapter).mock.calls[0][2].onDiagnostic({runtime: "mkxp-z", message: "startup"});
    expect(host.reportDiagnostic).toHaveBeenCalledWith({code: "RETROM_RUNTIME_MKXP_Z", message: "startup"});
    const saved = await player.checkpoint();
    expect(saved.format).toBe("wasm4-state-v1-storage-v1");
    expect(await decodeStoredCheckpoint(saved.bytes, saved.format, 132144)).toEqual(Uint8Array.of(4, 5));
    await Promise.all([player.exit(), player.exit()]);
    expect(adapter.exit).toHaveBeenCalledOnce();
  });

  it("rejects unsupported operations with the stable capability error", async () => {
    const player = await provider.createRuntime(wasmEnvelope(), hostFixture());
    for (const action of [
      () => player.openNativeSettings("core"), () => player.closeNativeSettings(), () => player.setRenderResolution!("1080p"),
    ]) {await expect(action()).rejects.toMatchObject({code: "PLAYER_RUNTIME_CAPABILITY_UNSUPPORTED"});}
    await player.exit();
  });

  it("controls master volume through the runtime audio observer when an adapter omits setVolume", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const runtimeWindow = frame.contentWindow!;
    const adapter = adapterFixture({setVolume: null});
    vi.mocked(mountTargetAdapter).mockResolvedValue(adapter);
    const player = createRetromRuntimePlayer(wasmEnvelope(), hostFixture({mountFrame: async () => ({
      contentWindow: runtimeWindow, element: frame, origin: location.origin,
    })}), {});
    await player.mount(document.createElement("div"));
    await expect(player.setVolume(0.25)).resolves.toBeUndefined();
    await expect(player.setVolume(1.5)).rejects.toMatchObject({code: "PLAYER_RUNTIME_CONTRACT_INVALID"});
    await player.exit();
    frame.remove();
  });

  it("exposes sanitized core diagnostic snapshots while running and returns null after exit", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const runtimeWindow = frame.contentWindow!;
    const adapter = adapterFixture({
      getDiagnosticSnapshot: async () => ({schema: "core.diag.v1", frame: 42, ignored: () => 1}),
    });
    vi.mocked(mountTargetAdapter).mockResolvedValue(adapter);
    const player = createRetromRuntimePlayer(wasmEnvelope(), hostFixture({mountFrame: async () => ({
      contentWindow: runtimeWindow, element: frame, origin: location.origin,
    })}), {});
    expect(await player.getDiagnosticSnapshot?.()).toBeNull();
    await player.mount(document.createElement("div"));
    expect(await player.getDiagnosticSnapshot?.()).toEqual({
      targetId: "wasm4",
      videoFilter: {mode: "original", webglActive: false},
      core: {schema: "core.diag.v1", frame: 42},
    });
    await player.exit();
    expect(await player.getDiagnosticSnapshot?.()).toBeNull();
    frame.remove();
  });

  it("attaches sanitized textDiagnostics to getDiagnosticSnapshot when the adapter exposes text telemetry", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const runtimeWindow = frame.contentWindow!;
    const adapter = adapterFixture({
      getDiagnosticSnapshot: async () => ({schema: "nexas.v1"}),
      getTextDiagnosticsSnapshot: () => ({
        observable: true,
        sampleCount: 4,
        surfaces: {dialogue: 3, bitmap_font: 1},
        missingGlyphCount: 0,
        replacementCharCount: 0,
        mojibakeAnomalyCount: 0,
        bitmapFontGlyphs: {"System24.fnt": {geometry: "127x191", glyphs: 17, missing: 0}},
        recentAnomalies: [],
      }),
    });
    vi.mocked(mountTargetAdapter).mockResolvedValue(adapter);
    const player = createRetromRuntimePlayer(wasmEnvelope(), hostFixture({mountFrame: async () => ({
      contentWindow: runtimeWindow, element: frame, origin: location.origin,
    })}), {});
    await player.mount(document.createElement("div"));
    expect(await player.getDiagnosticSnapshot?.()).toEqual({
      targetId: "wasm4",
      videoFilter: {mode: "original", webglActive: false},
      textDiagnostics: {
        observable: true,
        sampleCount: 4,
        surfaces: {dialogue: 3, bitmap_font: 1},
        missingGlyphCount: 0,
        replacementCharCount: 0,
        mojibakeAnomalyCount: 0,
        bitmapFontGlyphs: {"System24.fnt": {geometry: "127x191", glyphs: 17, missing: 0}},
        recentAnomalies: [],
      },
      core: {schema: "nexas.v1"},
    });
    await player.exit();
    frame.remove();
  });

  it.each(retromRuntimeProviderDefinition.targets.map((target) => target.id))(
    "mounts %s with its declared frame surface and checkpoint contract",
    async (targetId) => {
      const envelope = targetEnvelope(targetId);
      const frame = document.createElement("iframe");
      document.body.append(frame);
      const runtimeWindow = frame.contentWindow!;
      Object.defineProperties(runtimeWindow, {
        innerHeight: {configurable: true, value: 820}, innerWidth: {configurable: true, value: 1280},
      });
      let canvas: HTMLCanvasElement | null = null;
      const adapter = adapterFixture({
        getCanvas: () => canvas,
        checkpoint: vi.fn(async () => ({bytes: Uint8Array.of(1, 2, 3), format: nativeCheckpointFormat(envelope.runtime.checkpoint!.writeFormat)})),
      });
      vi.mocked(mountTargetAdapter).mockImplementation(async (_request, mountTarget) => {
        if (envelope.runtime.capabilities.frameMode === "SAME_ORIGIN_BLANK") {
          canvas = mountTarget.ownerDocument.createElement("canvas");
          canvas.width = 320;
          canvas.height = 240;
          mountTarget.append(canvas);
        }
        return adapter;
      });
      const host = hostFixture({mountFrame: vi.fn(async () => ({
        contentWindow: runtimeWindow, element: frame, origin: location.origin,
      }))});
      const player = createRetromRuntimePlayer(envelope, host, {});
      const outerTarget = document.createElement("div");
      await player.mount(outerTarget);
      const sameOriginBlank = envelope.runtime.capabilities.frameMode === "SAME_ORIGIN_BLANK";
      expect(host.mountFrame).toHaveBeenCalledWith(outerTarget, {resourceRole: sameOriginBlank ? null : "game"});
      const mountTarget = vi.mocked(mountTargetAdapter).mock.calls[0][1];
      if (sameOriginBlank) {
        expect(mountTarget.id).toBe("game");
        expect(mountTarget.ownerDocument).toBe(frame.contentDocument);
        expect(frame.contentDocument?.querySelector("style[data-retrom-runtime-frame]")).not.toBeNull();
        expect(player.getCanvas()?.style).toMatchObject({width: "1093px", height: "820px", left: "93px", top: "0px"});
      } else {expect(mountTarget).toBe(outerTarget);}
      const saved = await player.checkpoint();
      expect(saved.format).toBe(envelope.runtime.checkpoint!.writeFormat);
      expect(saved.metadata).toBeNull();
      expect(await decodeStoredCheckpoint(saved.bytes, saved.format, envelope.runtime.checkpoint!.maxBytes)).toEqual(Uint8Array.of(1, 2, 3));
      await player.exit();
      expect(adapter.exit).toHaveBeenCalledOnce();
      expect(player.getState()).toBe("EXITED");
    },
  );

  it("owns idempotent controls, input filtering and video", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const runtimeWindow = frame.contentWindow!;
    const focus = vi.spyOn(runtimeWindow, "focus").mockImplementation(() => undefined);
    const nativeGetGamepads = vi.fn(() => [gamepad()]);
    Object.defineProperty(runtimeWindow.navigator, "getGamepads", {
      configurable: true, value: nativeGetGamepads, writable: true,
    });
    const adapter = adapterFixture({
      getFrameCount: () => 88, setVideoMode: vi.fn(async () => undefined),
    });
    vi.mocked(mountTargetAdapter).mockResolvedValue(adapter);
    const envelope = rpgMvEnvelope();
    envelope.runtime.capabilities = {...envelope.runtime.capabilities, frameMode: "SAME_ORIGIN_BLANK"};
    const player = createRetromRuntimePlayer(envelope, hostFixture({mountFrame: async () => ({
      contentWindow: runtimeWindow, element: frame, origin: "https://runtime.test",
    })}), {});
    await player.setInputFilter({activeGamepadIndex: 0, suppressInput: true});
    const received: RuntimeEventV1[] = [];
    player.subscribe((event) => received.push(event));
    await player.mount(document.createElement("div"));
    expect(runtimeWindow.navigator.getGamepads).not.toBe(nativeGetGamepads);
    expect(runtimeWindow.navigator.getGamepads()[0]?.buttons.every((button) => !button.pressed && !button.value)).toBe(true);
    await player.pause();
    await player.pause();
    expect(focus).not.toHaveBeenCalled();
    await player.resume();
    await player.resume();
    expect(focus).toHaveBeenCalledOnce();
    expect(adapter.pause).toHaveBeenCalledOnce();
    expect(adapter.resume).toHaveBeenCalledOnce();
    await player.setVolume(0.4);
    expect(adapter.setVolume).toHaveBeenCalledWith(0.4);
    await expect(player.setVolume(2)).rejects.toMatchObject({code: "PLAYER_RUNTIME_CONTRACT_INVALID"});
    await player.setVideoMode("pixel");
    await player.setVideoMode("smooth");
    expect(adapter.setVideoMode).toHaveBeenNthCalledWith(1, "pixel");
    expect(adapter.setVideoMode).toHaveBeenNthCalledWith(2, "smooth");
    expect(player.getFrameCount()).toBe(88);
    await player.exit();
    expect(runtimeWindow.navigator.getGamepads).toBe(nativeGetGamepads);
  });

  it("preserves stable PCSX2 error codes while collapsing unrecognized mount errors to RUNTIME_FAILED", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const runtimeWindow = frame.contentWindow!;
    const host = () => hostFixture({mountFrame: async () => ({
      contentWindow: runtimeWindow, element: frame, origin: location.origin,
    })});
    vi.mocked(mountTargetAdapter).mockRejectedValueOnce(new Error("PCSX2_BOOT_FAILED"));
    const pcsx2Player = createRetromRuntimePlayer(targetEnvelope("pcsx2-ps2"), host(), {});
    await expect(pcsx2Player.mount(document.createElement("div"))).rejects.toThrow("PCSX2_BOOT_FAILED");
    await pcsx2Player.exit();

    vi.mocked(mountTargetAdapter).mockRejectedValueOnce(new Error("unexpected internal failure"));
    const genericPlayer = createRetromRuntimePlayer(targetEnvelope("pcsx2-ps2"), host(), {});
    await expect(genericPlayer.mount(document.createElement("div"))).rejects.toThrow("RUNTIME_FAILED");
    await genericPlayer.exit();
  });
  it("delivers isolated input policy through the adapter without reading cross-origin window properties", async () => {
    const accessed = vi.fn();
    const isolated = new Proxy({} as Window, {get(_target, key) {
      accessed(key); throw new DOMException("Blocked cross-origin access", "SecurityError");
    }});
    const frame = document.createElement("iframe");
    const setInputFilter = vi.fn(async () => {});
    const adapter = Object.assign(adapterFixture({getCanvas: () => null}), {setInputFilter});
    vi.mocked(mountTargetAdapter).mockResolvedValue(adapter);
    const host = hostFixture({mountFrame: async () => ({contentWindow: isolated, element: frame, origin: "https://runtime.test"})});
    const player = createRetromRuntimePlayer(rpgMvEnvelope(), host, {});
    const first = {activeGamepadIndex: 0, suppressInput: true};
    await player.setInputFilter(first);
    await player.mount(document.createElement("div"));
    expect(setInputFilter).toHaveBeenCalledWith(first);
    const second = {activeGamepadIndex: 1, suppressInput: false};
    await player.setInputFilter(second);
    await player.setInputFilter(null);
    expect(setInputFilter.mock.calls).toEqual([[first], [second], [null]]);
    expect(accessed).not.toHaveBeenCalled();
    await player.exit();
  });

  it("focuses the runtime window and canvas when mount transitions to RUNNING", async () => {
    const frame = document.createElement("iframe"); document.body.append(frame);
    const runtimeWindow = frame.contentWindow!;
    const windowFocus = vi.spyOn(runtimeWindow, "focus").mockImplementation(() => undefined);
    const canvas = runtimeWindow.document.createElement("canvas");
    const adapter = adapterFixture({getCanvas: () => canvas});
    vi.mocked(mountTargetAdapter).mockImplementation(async (_request, target) => {target.append(canvas); return adapter;});
    const host = hostFixture({mountFrame: vi.fn(async () => ({contentWindow: runtimeWindow, element: frame, origin: location.origin}))});
    const player = createRetromRuntimePlayer(wasmEnvelope(), host, {});
    try {
      await player.mount(document.createElement("div"));
      expect(windowFocus).toHaveBeenCalledOnce();
      expect(runtimeWindow.document.activeElement).toBe(canvas);
    } finally {await player.exit();}
  });

  it("delivers input suppression to optional same-origin controls before and after mounting", async () => {
    const frame = document.createElement("iframe"); document.body.append(frame);
    Object.defineProperty(frame.contentWindow!.navigator, "getGamepads", {configurable: true, value: () => []});
    const setInputFilter = vi.fn(async () => {});
    const adapter = Object.assign(adapterFixture({getCanvas: () => null}), {setInputFilter});
    vi.mocked(mountTargetAdapter).mockResolvedValue(adapter);
    const host = hostFixture({mountFrame: async () => ({contentWindow: frame.contentWindow!, element: frame, origin: location.origin})});
    const player = createRetromRuntimePlayer(wasmEnvelope(), host, {});
    const policy = {activeGamepadIndex: null, suppressInput: true};
    await player.setInputFilter(policy);
    await player.mount(document.createElement("div"));
    expect(setInputFilter).toHaveBeenCalledWith(policy);
    await player.setInputFilter(null);
    expect(setInputFilter.mock.calls).toEqual([[policy], [null]]);
    await player.exit();
  });

  it("prefers adapter.setVideoMode over CSS fallback even when a canvas is exposed, and preserves CSS fallback otherwise", async () => {
    const frame = document.createElement("iframe"); document.body.append(frame);
    const runtimeWindow = frame.contentWindow!;
    const canvas = runtimeWindow.document.createElement("canvas");
    const setVideoMode = vi.fn(async () => undefined);
    const customAdapter = adapterFixture({getCanvas: () => canvas, setVideoMode});
    vi.mocked(mountTargetAdapter).mockResolvedValueOnce(customAdapter);
    const envelope = wasmEnvelope();
    envelope.runtime.capabilities = {
      ...envelope.runtime.capabilities,
      videoModes: ["adaptive-sharpen", "original", "pixel", "sharp-bilinear", "smooth"],
    };
    const host = hostFixture({mountFrame: async () => ({contentWindow: runtimeWindow, element: frame, origin: location.origin})});
    const player = createRetromRuntimePlayer(envelope, host, {});
    await player.mount(document.createElement("div"));
    await player.setVideoMode("sharp-bilinear");
    await player.setVideoMode("adaptive-sharpen");
    await player.setVideoMode("smooth");
    expect(setVideoMode.mock.calls).toEqual([["sharp-bilinear"], ["adaptive-sharpen"], ["smooth"]]);
    await player.exit();

    const fallbackCanvas = runtimeWindow.document.createElement("canvas");
    const fallbackAdapter = adapterFixture({getCanvas: () => fallbackCanvas});
    vi.mocked(mountTargetAdapter).mockResolvedValueOnce(fallbackAdapter);
    const fallbackPlayer = createRetromRuntimePlayer(wasmEnvelope(), host, {});
    await fallbackPlayer.mount(document.createElement("div"));
    await fallbackPlayer.setVideoMode("pixel");
    expect(fallbackCanvas.style.getPropertyValue("image-rendering")).toBe("pixelated");
    await fallbackPlayer.setVideoMode("smooth");
    expect(fallbackCanvas.style.getPropertyValue("image-rendering")).toBe("auto");
    await fallbackPlayer.exit();
    frame.remove();
  });

  it("declares all 5 videoModes and standard renderResolutions on eka2l1", () => {
    const eka2l1: import("../../provider/declarations.js").TargetDeclaration | undefined =
      retromRuntimeProviderDefinition.targets.find((entry) => entry.id === "eka2l1");
    expect(eka2l1?.videoModes).toEqual(["adaptive-sharpen", "original", "pixel", "sharp-bilinear", "smooth"]);
    expect(eka2l1?.renderResolutions).toEqual(["auto", "720p", "1080p", "1440p", "native"]);
  });
});
