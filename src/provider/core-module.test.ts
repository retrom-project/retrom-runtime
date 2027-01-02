// @vitest-environment jsdom
import {afterEach, expect, it, vi} from "vitest";
import {loadCoreModule} from "./core-module.js";
import {loadCoreAsset} from "./core-assets.js";
import {sharedVnCjkFontAsset, sharedVnCjkFontAssetPath} from "./lazy-core-asset.js";
import {panCjkFallbackFontAssetPath} from "./translation-hook.js";
import {retromRuntimeProviderDefinition} from "../providers/retrom-runtime/catalog.js";
import {contentSessionFixture} from "../../tests/content-session-fixture.js";
vi.mock("./core-assets.js", () => ({loadCoreAsset: vi.fn()}));
afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren();});
it.each(["asset", "abort", "script"])("releases every verified URL on %s failure", async failure => {
  const owner = contentSessionFixture(location.origin), controller = new AbortController();
  const frame = document.createElement("iframe"); document.body.append(frame);
  const win = frame.contentWindow!;
  const revoke = vi.fn(); let sequence = 0;
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() {return `blob:http://localhost/${++sequence}`;}
    static revokeObjectURL = revoke;
  });
  vi.mocked(loadCoreAsset).mockReset().mockResolvedValue(new Uint8Array([1]));
  if (failure === "asset") {vi.mocked(loadCoreAsset).mockResolvedValueOnce(new Uint8Array([1])).mockRejectedValueOnce(new Error("bad digest"));}
  const append = vi.spyOn(win.document.head, "append").mockImplementation((...nodes) => {
    const script = nodes[0] as HTMLScriptElement;
    expect(script.src).toMatch(/^blob:/u);
    queueMicrotask(() => failure === "abort" ? controller.abort() : script.dispatchEvent(new Event("error")));
  });
  try {
    await expect(loadCoreModule({content: {contentSession: owner.session, assetIndex: {
      "assets/a.js": {sizeBytes: 1, sha256: "a".repeat(64)}, "assets/b.js": {sizeBytes: 1, sha256: "b".repeat(64)}}},
    runtimeBaseURL: "/provider/assets/", assetDirectory: "assets/", maximum: 100,
    files: ["a.js", "b.js"], entry: "b.js", registration: "test", window: win, signal: controller.signal})).rejects.toThrow();
    expect(revoke).toHaveBeenCalledTimes(failure === "asset" ? 1 : 2);
    expect(append).toHaveBeenCalledTimes(failure === "asset" ? 0 : 1);
    expect(win.document.querySelector("script")).toBeNull();
  } finally {await owner.close();}
});

it("downloads core assets concurrently with monotonic combined progress and shared asset remapping", async () => {
  const owner = contentSessionFixture(location.origin);
  const frame = document.createElement("iframe"); document.body.append(frame);
  const win = frame.contentWindow!;
  let sequence = 0;
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() {return `blob:http://localhost/${++sequence}`;}
    static revokeObjectURL = vi.fn();
  });
  const started: string[] = [];
  const resolvers = new Map<string, (bytes: Uint8Array) => void>();
  vi.mocked(loadCoreAsset).mockReset().mockImplementation((_content, url, path, _max, _sig, onProgress) => {
    started.push(`${path}@${url}`);
    onProgress?.({
      readyBytes: 5, totalBytes: 10, networkBytes: 5, attempt: 1, committed: false,
    });
    return new Promise<Uint8Array>(resolve => {resolvers.set(path, resolve);});
  });
  vi.spyOn(win.document.head, "append").mockImplementation((...nodes) => {
    const script = nodes[0] as HTMLScriptElement;
    (win as unknown as Record<string, unknown>).testCore = {ok: true};
    queueMicrotask(() => script.dispatchEvent(new Event("load")));
  });
  const progressEvents: number[] = [];
  try {
    const loading = loadCoreModule({
      content: {
        contentSession: owner.session,
        runtimeBaseURL: "http://localhost/runtime/",
        assetIndex: {
          "assets/ai5/entry.mjs": {sizeBytes: 10, sha256: "a".repeat(64)},
          "assets/ai5/core.wasm": {sizeBytes: 20, sha256: "b".repeat(64)},
          [sharedVnCjkFontAssetPath]: {sizeBytes: 30, sha256: "c".repeat(64)},
        },
      },
      runtimeBaseURL: "http://localhost/runtime/assets/ai5/",
      assetDirectory: "assets/ai5/",
      maximum: 100,
      files: ["entry.mjs", "core.wasm", "font.ttf"],
      sharedAssets: sharedVnCjkFontAsset,
      entry: "entry.mjs",
      registration: "testCore",
      window: win,
      report: event => progressEvents.push(event.loadedBytes),
    });
    await vi.waitFor(() => expect(started).toHaveLength(3));
    expect(started).toEqual([
      "assets/ai5/entry.mjs@http://localhost/runtime/assets/ai5/entry.mjs",
      "assets/ai5/core.wasm@http://localhost/runtime/assets/ai5/core.wasm",
      "assets/ons/cjk-font.otf@http://localhost/runtime/assets/ons/cjk-font.otf",
    ]);
    resolvers.get("assets/ai5/core.wasm")!(new Uint8Array(20));
    resolvers.get("assets/ons/cjk-font.otf")!(new Uint8Array(30));
    resolvers.get("assets/ai5/entry.mjs")!(new Uint8Array(10));
    const loaded = await loading;
    expect(loaded.module).toEqual({ok: true});
    expect(loaded.assets["font.ttf"]).toMatch(/^blob:/u);
    for (let i = 1; i < progressEvents.length; i++) {
      expect(progressEvents[i]!).toBeGreaterThanOrEqual(progressEvents[i - 1]!);
    }
    expect(progressEvents.at(-1)).toBe(60);
    loaded.close();
  } finally {await owner.close();}
});

it("declares the unified slim CJK font across all 18 VN targets while keeping Pan-CJK fallback intact", () => {
  const vnTargetIds = [
    "ai5", "artemis", "avg32", "bgi", "cmvs", "fvp", "livemaker", "nexas", "reallive", "softpal",
    "shiina", "siglus", "system3", "systemnnn", "wolf", "xsystem35", "xsystem4", "yuris",
  ];
  for (const id of vnTargetIds) {
    const target = retromRuntimeProviderDefinition.targets.find(item => item.id === id);
    expect(target, id).toBeDefined();
    expect(target!.assetPaths, id).toContain(sharedVnCjkFontAssetPath);
    expect(target!.coreAssetPaths, id).not.toContain(sharedVnCjkFontAssetPath);
  }
  for (const id of ["bgi", "reallive", "siglus", "rpgmaker-2000", "rpgmaker-2003", "rpgmaker-xp", "rpgmaker-vx", "rpgmaker-vx-ace"]) {
    const target = retromRuntimeProviderDefinition.targets.find(item => item.id === id);
    expect(target?.assetPaths, id).toContain(panCjkFallbackFontAssetPath);
    if (id !== "bgi") {expect(target?.coreAssetPaths, id).not.toContain(panCjkFallbackFontAssetPath);}
  }
});
