import {afterEach, describe, expect, it, vi} from "vitest";
import type {AdapterContentSession} from "../provider/content-inputs.js";
import {createVnTranslationDocument, shortOriginalHash} from "../translation/schema.js";
import {config, fakeModule, loadRuntimeScript, mockIndex, type FakeModule, type HostWindow} from "../../tests/ons-adapter-fixture.js";
import {mountOnsYuri} from "./adapter.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (window as HostWindow).onsyuri;
  delete (window as HostWindow).onsyuriHostReady;
  delete (window as HostWindow).g_onsyuri_content;
  document.head.querySelectorAll("script[data-runtime=ons-yuri]").forEach(script => script.remove());
  document.body.replaceChildren();
});

describe("ONS Yuri translation mounting", () => {
  it("mounts verified cjk-font.otf and RTXTTHK1 hook bytes, and rejects cores lacking hook ABI", async () => {
    const translationJson = new TextEncoder().encode(JSON.stringify(createVnTranslationDocument({
      engine: "onscripter-yuri", sourceDigest: "a".repeat(64), extractedAt: "2026-12-24T00:00:00Z", speakers: {},
      files: [{path: "0.txt", entries: [{id: "s1", kind: "dialogue", original: "こんにちは", translation: "你好", origHash: shortOriginalHash("こんにちは")}]}],
    })));
    const fakeFont = Uint8Array.of(0x4f, 0x54, 0x54, 0x4f, 0, 1, 2, 3);
    const makeSession = () => ({
      inputPolicy: () => ({mode: "EAGER", maxFileBytes: 64 * 1024 * 1024, contentLengthPolicy: "REQUIRED"}),
      open: vi.fn(async (source: {url: string}) => ({id: source.url, close: vi.fn(async () => {})})),
      materialize: vi.fn(async (id: string) => ({
        kind: "BYTES", bytes: id.includes("cjk-font.otf") ? fakeFont : translationJson,
      })),
      closeFile: vi.fn(async () => {}),
    }) as unknown as AdapterContentSession;
    const env = config();
    const assetIndex = {"assets/ons/cjk-font.otf": {sha256: "f".repeat(64), sizeBytes: fakeFont.byteLength}};
    const params = {
      projectIndexUrl: "https://content.example/index.json",
      contentDigest: env.runtime.romHash,
      runtimeBaseUrl: env.runtime.runtimeBaseUrl + "assets/ons/",
      scriptEncoding: "sjis" as const,
      translation: {url: "https://content.example/zh.json", sha256: "e".repeat(64), sizeBytes: translationJson.byteLength},
    };
    const module = fakeModule();
    let passedOptions: Record<string, unknown> | undefined;
    (window as HostWindow).onsyuri = vi.fn(async options => {
      passedOptions = options;
      Object.assign(options, module);
      (options as FakeModule).preRun?.();
      return options as FakeModule;
    });
    mockIndex();
    const mounting = mountOnsYuri(params, document.createElement("div"), window, null, undefined, undefined, {
      assetIndex, contentSession: makeSession(),
    });
    await loadRuntimeScript();
    const mounted = await mounting;
    try {
      expect(passedOptions?._textHookBytes).toBeInstanceOf(Uint8Array);
      expect(new TextDecoder().decode((passedOptions?._textHookBytes as Uint8Array).slice(0, 8))).toBe("RTXTTHK1");
      expect(module.FS.readFile("/retrom/cjk_font.otf")).toEqual(fakeFont);
      expect(module.callMain).toHaveBeenCalledWith(expect.arrayContaining(["--cjk-font", "/retrom/cjk_font.otf"]));
    } finally {await mounted.exit();}

    const legacy = fakeModule();
    Reflect.deleteProperty(legacy, "_onsyuri_host_text_hook_abi");
    (window as HostWindow).onsyuri = vi.fn(async options => {
      Object.assign(options, legacy); (options as FakeModule).preRun?.(); return options as FakeModule;
    });
    const rejecting = mountOnsYuri(params, document.createElement("div"), window, null, undefined, undefined, {
      assetIndex, contentSession: makeSession(),
    });
    await loadRuntimeScript();
    await expect(rejecting).rejects.toThrow("ONS_TEXT_HOOK_UNSUPPORTED");
  });
});
