import {createHash} from "node:crypto";
import {contentSessionFixture} from "../../tests/content-session-fixture.js";
import {abi as contentAbi, contractSha256} from "../content-io/identity.js";
// @vitest-environment jsdom
import {afterEach, describe, expect, it, vi} from "vitest";
import {installRuntimeFrameSurface} from "../providers/retrom-runtime/frame-surface.js";
import {mountPcsx2} from "./adapter.js";

const biosBytes = new Uint8Array(64).fill(0x42);
const biosSha256 = createHash("sha256").update(biosBytes).digest("hex");
const config = {
  disc: {kind: "SEEKABLE_BLOB" as const, rangeRequired: true as const,
    url: "http://localhost/disc", sizeBytes: 4_000_000_000, sha256: "a".repeat(64)},
  bios: [{logicalName: "scph39001.bin", virtualPath: "bios/scph39001.bin",
    url: "http://localhost/bios.bin", sizeBytes: biosBytes.byteLength, sha256: biosSha256}],
  options: {renderer: "auto" as const, upscale: 1 as const, eeCycleRate: 0 as const},
  runtimeBaseUrl: "http://localhost/core/",
};

const owners: ReturnType<typeof contentSessionFixture>[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(owners.splice(0).map(owner => owner.close()));
});

describe("PCSX2 adapter", () => {
  it("materializes BIOS, opens seekable disc without downloading full game, and manages lifecycle", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL) => {
      const response = new Response(biosBytes, {
        status: 200,
        headers: {"content-length": String(biosBytes.byteLength), etag: `"sha256-${biosSha256}"`},
      });
      Object.defineProperty(response, "url", {value: String(url)});
      return response;
    }));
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
        RETROM_PCSX2_ABI: "pcsx2-host-v1",
        contentAbi,
        contractSha256,
        RETROM_PCSX2_CHECKPOINT_MAX_BYTES: 268435456,
        createRetromPcsx2: create,
      },
      assets: {},
      close: release,
    });
    const restore = new Uint8Array([7, 8]);
    const owner = contentSessionFixture(location.origin, [location.origin, "http://localhost"], "pcsx2-ps2");
    owners.push(owner);
    const adapter = await mountPcsx2(config, target, window, restore, vi.fn(), undefined, loader, {
      contentSession: owner.session,
      assetIndex: {},
    });
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      disc: {sha256: config.disc.sha256, sizeBytes: config.disc.sizeBytes},
      bios: {name: "scph39001.bin", bytes: biosBytes},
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
    expect(await adapter.checkpoint()).toEqual({format: "pcsx2-state-v1", bytes: new Uint8Array([1, 2, 3])});
    await adapter.exit();
    await adapter.exit();
    expect(core.stop).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(owner.files.size).toBe(0);
    expect(adapter.getCheckpointAvailability().available).toBe(false);
    await expect(adapter.checkpoint()).rejects.toThrow("PCSX2_RUNTIME_EXITED");
    await expect(adapter.setVideoMode?.("pixel")).rejects.toThrow("PCSX2_RUNTIME_EXITED");
  });

  it("rejects an incompatible core ABI, missing BIOS, and invalid restore payload sizes", async () => {
    await expect(mountPcsx2(config, document.createElement("div"), window, new Uint8Array(0), vi.fn()))
      .rejects.toThrow("PCSX2_RUNTIME_CONFIG_INVALID");
    await expect(mountPcsx2(config, document.createElement("div"), window, null, vi.fn(), undefined,
      async () => ({module: {RETROM_PCSX2_ABI: "unknown"}, assets: {}, close() {}})))
      .rejects.toThrow("PCSX2_CORE_ABI_MISMATCH");
    const owner = contentSessionFixture(location.origin, [location.origin, "http://localhost"], "pcsx2-ps2");
    owners.push(owner);
    await expect(mountPcsx2({...config, bios: []}, document.createElement("div"), window, null, vi.fn(), undefined,
      async () => ({
        module: {
          RETROM_PCSX2_ABI: "pcsx2-host-v1",
          contentAbi,
          contractSha256,
          RETROM_PCSX2_CHECKPOINT_MAX_BYTES: 268435456,
          createRetromPcsx2: vi.fn(),
        },
        assets: {},
        close() {},
      }), {contentSession: owner.session, assetIndex: {}}))
      .rejects.toThrow("PCSX2_BIOS_MISSING");
  });

  it("keeps 4:3 frame-surface layout across aspect-ratio viewport shrinks and restores", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL) => {
      const response = new Response(biosBytes, {
        status: 200,
        headers: {"content-length": String(biosBytes.byteLength), etag: `"sha256-${biosSha256}"`},
      });
      Object.defineProperty(response, "url", {value: String(url)});
      return response;
    }));
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const realm = frame.contentWindow!;
    const canvas = realm.document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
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
        RETROM_PCSX2_ABI: "pcsx2-host-v1",
        contentAbi,
        contractSha256,
        RETROM_PCSX2_CHECKPOINT_MAX_BYTES: 268435456,
        createRetromPcsx2: async (_opts: {target: HTMLElement}) => {
          _opts.target.append(canvas);
          return core;
        },
      },
      assets: {},
      close: vi.fn(),
    });
    const owner = contentSessionFixture(location.origin, [location.origin, "http://localhost"], "pcsx2-ps2");
    owners.push(owner);
    let mounted: Awaited<ReturnType<typeof mountPcsx2>> | null = null;
    const surface = installRuntimeFrameSurface(
      realm,
      () => mounted?.getCanvas() ?? null,
      () => mounted?.canvasLayout === "CORE",
      () => mounted?.getDisplayAspectRatio?.() ?? null,
    );
    try {
      mounted = await mountPcsx2(config, surface.target, realm, null, vi.fn(), undefined, loader, {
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
});
