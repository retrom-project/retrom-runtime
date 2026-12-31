import {contentSessionFixture} from "../../tests/content-session-fixture.js";
import {abi as contentAbi, contractSha256} from "../content-io/identity.js";
// @vitest-environment jsdom
import {afterEach, describe, expect, it, vi} from "vitest";
import {installRuntimeFrameSurface} from "../providers/retrom-runtime/frame-surface.js";
import {mountDolphin} from "./adapter.js";

const config = {
  disc: {kind: "SEEKABLE_BLOB" as const, rangeRequired: true as const,
    url: "http://localhost/disc.gcz", sizeBytes: 1_459_978_240, sha256: "a".repeat(64)},
  options: {renderer: "auto" as const},
  runtimeBaseUrl: "http://localhost/core/",
};

const owners: ReturnType<typeof contentSessionFixture>[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(owners.splice(0).map(owner => owner.close()));
});

describe("Dolphin GameCube adapter", () => {
  it("opens seekable disc without downloading full game and manages lifecycle", async () => {
    const target = document.createElement("div");
    const canvas = document.createElement("canvas");
    const core = {
      canvas,
      checkpoint: vi.fn(async () => new Uint8Array([1, 2, 3])),
      frameCount: () => 42,
      pause: vi.fn(),
      resume: vi.fn(),
      screenshot: vi.fn(async () => new Blob([new Uint8Array([9])], {type: "image/png"})),
      setVolume: vi.fn(),
      setVideoMode: vi.fn(),
      stop: vi.fn(),
    };
    const create = vi.fn(async (_options: unknown) => core);
    const release = vi.fn();
    const loader = async () => ({
      module: {
        RETROM_DOLPHIN_ABI: "dolphin-host-v1",
        contentAbi,
        contractSha256,
        RETROM_DOLPHIN_CHECKPOINT_MAX_BYTES: 268435456,
        createRetromDolphin: create,
      },
      assets: {},
      close: release,
    });
    const restore = new Uint8Array([7, 8]);
    const owner = contentSessionFixture(location.origin, [location.origin, "http://localhost"], "dolphin-gamecube");
    owners.push(owner);
    const adapter = await mountDolphin(config, target, window, restore, vi.fn(), undefined, loader, {
      contentSession: owner.session,
      assetIndex: {},
    });
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      disc: {sha256: config.disc.sha256, sizeBytes: config.disc.sizeBytes},
      content: {abi: contentAbi, contractSha256},
      options: config.options,
      restorePayload: restore,
    });
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty("disc.url");
    expect(adapter.getDisplayAspectRatio?.()).toBeCloseTo(4 / 3, 6);
    adapter.setVolume?.(0.5);
    expect(core.setVolume).toHaveBeenCalledWith(0.5);
    await adapter.setVideoMode?.("pixel");
    expect(core.setVideoMode).toHaveBeenCalledWith("pixel");
    await adapter.pause();
    await adapter.resume();
    expect(core.pause).toHaveBeenCalledOnce();
    expect(core.resume).toHaveBeenCalledOnce();
    expect(await adapter.checkpoint()).toEqual({format: "dolphin-state-v1", bytes: new Uint8Array([1, 2, 3])});
    await adapter.exit();
    await adapter.exit();
    expect(core.stop).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(owner.files.size).toBe(0);
    expect(adapter.getCheckpointAvailability().available).toBe(false);
    await expect(adapter.checkpoint()).rejects.toThrow("DOLPHIN_RUNTIME_EXITED");
    await expect(adapter.setVideoMode?.("pixel")).rejects.toThrow("DOLPHIN_RUNTIME_EXITED");
  });

  it("reports 16:9 aspect ratio and forwards wiiController options for Nintendo Wii", async () => {
    const target = document.createElement("div");
    const canvas = document.createElement("canvas");
    const core = {
      canvas,
      checkpoint: vi.fn(async () => new Uint8Array([1])),
      frameCount: () => 1,
      pause: vi.fn(),
      resume: vi.fn(),
      screenshot: vi.fn(async () => new Blob([new Uint8Array([9])], {type: "image/png"})),
      setVolume: vi.fn(),
      setVideoMode: vi.fn(),
      stop: vi.fn(),
    };
    const create = vi.fn(async (_options: unknown) => core);
    const loader = async () => ({
      module: {
        RETROM_DOLPHIN_ABI: "dolphin-host-v1",
        contentAbi,
        contractSha256,
        RETROM_DOLPHIN_CHECKPOINT_MAX_BYTES: 268435456,
        createRetromDolphin: create,
      },
      assets: {},
      close: vi.fn(),
    });
    const owner = contentSessionFixture(location.origin, [location.origin, "http://localhost"], "dolphin-wii");
    owners.push(owner);
    const wiiConfig = {
      ...config,
      options: {renderer: "webgpu" as const, system: "wii" as const, wiiController: "wiimote-nunchuk" as const},
    };
    const adapter = await mountDolphin(wiiConfig, target, window, null, vi.fn(), undefined, loader, {
      contentSession: owner.session,
      assetIndex: {},
    });
    expect(create.mock.calls[0]?.[0]).toMatchObject({options: wiiConfig.options});
    expect(adapter.getDisplayAspectRatio?.()).toBeCloseTo(16 / 9, 6);
    await adapter.exit();
  });

  it("rejects incompatible core ABI and invalid restore payload sizes", async () => {
    await expect(mountDolphin(config, document.createElement("div"), window, new Uint8Array(0), vi.fn()))
      .rejects.toThrow("DOLPHIN_RUNTIME_CONFIG_INVALID");
    await expect(mountDolphin(config, document.createElement("div"), window, null, vi.fn(), undefined,
      async () => ({module: {RETROM_DOLPHIN_ABI: "unknown"}, assets: {}, close() {}})))
      .rejects.toThrow("DOLPHIN_CORE_ABI_MISMATCH");
  });

  it("keeps 4:3 frame-surface layout across aspect-ratio viewport shrinks and restores", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const realm = frame.contentWindow!;
    const canvas = realm.document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 480;
    const core = {
      canvas,
      checkpoint: vi.fn(async () => new Uint8Array([1])),
      frameCount: () => 1,
      pause: vi.fn(),
      resume: vi.fn(),
      screenshot: vi.fn(async () => new Blob([new Uint8Array([9])], {type: "image/png"})),
      setVolume: vi.fn(),
      setVideoMode: vi.fn(),
      stop: vi.fn(),
    };
    const loader = async () => ({
      module: {
        RETROM_DOLPHIN_ABI: "dolphin-host-v1",
        contentAbi,
        contractSha256,
        RETROM_DOLPHIN_CHECKPOINT_MAX_BYTES: 268435456,
        createRetromDolphin: async (_opts: {target: HTMLElement}) => {
          _opts.target.append(canvas);
          return core;
        },
      },
      assets: {},
      close: vi.fn(),
    });
    const owner = contentSessionFixture(location.origin, [location.origin, "http://localhost"], "dolphin-gamecube");
    owners.push(owner);
    let mounted: Awaited<ReturnType<typeof mountDolphin>> | null = null;
    const surface = installRuntimeFrameSurface(
      realm,
      () => mounted?.getCanvas() ?? null,
      () => mounted?.canvasLayout === "CORE",
      () => mounted?.getDisplayAspectRatio?.() ?? null,
    );
    try {
      mounted = await mountDolphin(config, surface.target, realm, null, vi.fn(), undefined, loader, {
        contentSession: owner.session,
        assetIndex: {},
      });
      surface.refresh();
      for (const [vw, vh, cw, ch, expectedW, expectedH] of [
        [1280, 720, 960, 720, "960px", "720px"],
        [400, 720, 400, 300, "400px", "300px"],
        [640, 480, 640, 480, "640px", "480px"],
        [1280, 720, 960, 720, "960px", "720px"],
      ] as const) {
        Object.defineProperties(realm, {
          innerWidth: {configurable: true, value: vw},
          innerHeight: {configurable: true, value: vh},
        });
        canvas.width = cw;
        canvas.height = ch;
        realm.dispatchEvent(new Event("resize"));
        expect(canvas.style.width).toBe(expectedW);
        expect(canvas.style.height).toBe(expectedH);
      }
    } finally {
      await mounted?.exit();
      surface.cleanup();
      frame.remove();
    }
  });

  it("closes the disc reader immediately when startup aborts while createRetromDolphin is blocked inside disc IO", async () => {
    let releaseRead!: () => void;
    const blocked = new Promise<void>(resolve => {releaseRead = resolve;});
    const owner = contentSessionFixture(location.origin, [location.origin, "http://localhost"], "dolphin-gamecube");
    owners.push(owner);
    const realOpen = owner.session.open.bind(owner.session);
    const closeReader = vi.fn(async () => {releaseRead();});
    const session = {
      ...owner.session,
      open: vi.fn(async (...args: Parameters<typeof realOpen>) => {
        const reader = await realOpen(...args);
        return {...reader, close: async () => {await closeReader(); await reader.close();}};
      }),
    };
    const create = vi.fn(async () => {
      await blocked;
      throw new Error("DOLPHIN_RUNTIME_EXITED");
    });
    const loader = async () => ({
      module: {
        RETROM_DOLPHIN_ABI: "dolphin-host-v1",
        contentAbi,
        contractSha256,
        RETROM_DOLPHIN_CHECKPOINT_MAX_BYTES: 268435456,
        createRetromDolphin: create,
      },
      assets: {},
      close: vi.fn(),
    });
    const controller = new AbortController();
    const mounting = mountDolphin(config, document.createElement("div"), window, null, vi.fn(), controller.signal, loader, {
      contentSession: session,
      assetIndex: {},
    });
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
    controller.abort();
    await expect(mounting).rejects.toThrow("DOLPHIN_RUNTIME_EXITED");
    expect(closeReader).toHaveBeenCalled();
  });
});
