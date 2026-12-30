import {afterEach, describe, expect, it, vi} from "vitest";
import {loadCoreAsset} from "./core-assets.js";
import {
  createLazyCoreAssetLoader,
  resolveCoreAssetUrl,
  resolveSharedCoreAssetUrl,
  sharedVnCjkFontAssetPath,
} from "./lazy-core-asset.js";
import type {AdapterContentOptions} from "./content-inputs.js";

vi.mock("./core-assets.js", () => ({loadCoreAsset: vi.fn()}));
afterEach(() => {vi.clearAllMocks(); vi.restoreAllMocks();});

function makeContent(signal?: AbortSignal): AdapterContentOptions {
  return {
    assetIndex: {},
    contentSession: {},
    onFailure: vi.fn(),
    signal: signal ?? new AbortController().signal,
  } as unknown as AdapterContentOptions;
}

describe("lazy-core-asset", () => {
  it("deduplicates concurrent loads and returns isolated copies per caller", async () => {
    const payload = new Uint8Array([1, 2, 3, 4]);
    let resolveLoad!: (bytes: Uint8Array) => void;
    vi.mocked(loadCoreAsset).mockImplementationOnce(
      () => new Promise<Uint8Array>(resolve => {resolveLoad = resolve;}),
    );
    const loader = createLazyCoreAssetLoader(
      "https://example.test/assets/ons/cjk-font.otf",
      sharedVnCjkFontAssetPath,
      1024,
      makeContent(),
    );
    const first = loader.load();
    const second = loader.load();
    resolveLoad(payload);
    const [a, b] = await Promise.all([first, second]);
    expect(loadCoreAsset).toHaveBeenCalledTimes(1);
    expect(a).toEqual(payload);
    expect(b).toEqual(payload);
    a[0] = 99;
    expect(b[0]).toBe(1);
    const third = await loader.load();
    expect(loadCoreAsset).toHaveBeenCalledTimes(1);
    expect(third[0]).toBe(1);
  });

  it("clears failed loads so subsequent calls can retry", async () => {
    vi.mocked(loadCoreAsset)
      .mockRejectedValueOnce(new Error("transient network error"))
      .mockResolvedValueOnce(new Uint8Array([7, 8]));
    const loader = createLazyCoreAssetLoader(
      "https://example.test/assets/xsystem35/soundfont.sf2",
      "assets/xsystem35/soundfont.sf2",
      1024,
      makeContent(),
    );
    await expect(loader.load()).rejects.toThrow("transient network error");
    await expect(loader.load()).resolves.toEqual(new Uint8Array([7, 8]));
    expect(loadCoreAsset).toHaveBeenCalledTimes(2);
  });

  it("aborts in-flight requests and rejects subsequent calls with CONTENT_IO_ABORTED", async () => {
    let seenSignal: AbortSignal | undefined;
    vi.mocked(loadCoreAsset).mockImplementationOnce(
      (_content, _url, _path, _max, signal) => {
        seenSignal = signal;
        return new Promise<Uint8Array>(resolve => {resolve(new Uint8Array([5]));});
      },
    );
    const loader = createLazyCoreAssetLoader(
      "https://example.test/assets/ons/cjk-font.otf",
      sharedVnCjkFontAssetPath,
      1024,
      makeContent(),
    );
    const pending = loader.load();
    loader.abort();
    expect(seenSignal?.aborted).toBe(true);
    await expect(pending).rejects.toMatchObject({code: "CONTENT_IO_ABORTED"});
    await expect(loader.load()).rejects.toMatchObject({code: "CONTENT_IO_ABORTED"});
  });

  it("resolves shared and per-core asset URLs cleanly", () => {
    expect(resolveCoreAssetUrl("https://cdn.test/provider/assets/xsystem35/", "soundfont.sf2"))
      .toBe("https://cdn.test/provider/assets/xsystem35/soundfont.sf2");
    expect(resolveSharedCoreAssetUrl(
      {runtimeBaseURL: "https://cdn.test/provider/"},
      "https://cdn.test/provider/assets/artemis/",
      sharedVnCjkFontAssetPath,
      "../ons/cjk-font.otf",
    )).toBe("https://cdn.test/provider/assets/ons/cjk-font.otf");
    expect(resolveSharedCoreAssetUrl(
      {},
      "https://cdn.test/provider/assets/artemis/",
      sharedVnCjkFontAssetPath,
      "../ons/cjk-font.otf",
    )).toBe("https://cdn.test/provider/assets/ons/cjk-font.otf");
  });
});
