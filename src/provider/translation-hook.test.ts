import {describe, expect, it, vi} from "vitest";
import type {ContentSourceV1, ManagedInputPolicyV1} from "../../contracts/content-io/v1/content-io.js";
import type {AdapterContentOptions} from "./content-inputs.js";
import {
  loadOptionalPanCjkFallbackFont,
  loadOptionalTextHook,
  optionalTranslationContentIO,
  panCjkFallbackFontAssetPath,
} from "./translation-hook.js";
import {createVnTranslationDocument, shortOriginalHash} from "../translation/schema.js";
import {compileRetromTextHook, encodeRetromTextHookBinary, wrapPrecompiledRetromTextHook} from "../translation/text-hook.js";

function createHarness(payload: Uint8Array) {
  const opened: Array<{source: ContentSourceV1; policy: ManagedInputPolicyV1}> = [];
  const policy = optionalTranslationContentIO().translation as ManagedInputPolicyV1;
  const close = vi.fn(async () => {});
  const content: AdapterContentOptions = {
    assetIndex: {},
    contentSession: {
      inputPolicy: role => {
        if (role !== "translation") {throw new Error(`unexpected role ${role}`);}
        return policy;
      },
      open: vi.fn(async (source, openPolicy) => {
        opened.push({source, policy: openPolicy});
        return {
          id: "tr-1",
          abi: "content-io-v1" as const,
          sizeBytes: payload.byteLength,
          readInto: vi.fn(),
          tryReadInto: () => null,
          stream: async function* () {yield payload;},
          close,
        };
      }),
      materialize: vi.fn(async () => ({
        kind: "BYTES" as const,
        bytes: payload,
        receipt: {
          objectKey: "tr-1",
          storageGeneration: "gen-1",
          sizeBytes: payload.byteLength,
          localSha256: "e".repeat(64),
          assurance: "EXPECTED_SHA256" as const,
          pinnedEtag: null,
        },
      })),
      closeFile: vi.fn(),
    },
  };
  return {content, opened, close};
}

function sampleDocument() {
  return createVnTranslationDocument({
    engine: "softpal",
    sourceDigest: "a".repeat(64),
    extractedAt: "2026-12-25T00:00:00Z",
    speakers: {リゼ: "莉泽"},
    files: [{
      path: "TEXT.DAT",
      entries: [{
        id: "1",
        kind: "dialogue",
        original: "おはよう",
        translation: "早上好",
        origHash: shortOriginalHash("おはよう"),
      }],
    }],
  });
}

describe("loadOptionalTextHook", () => {
  it("loads precompiled RTXTTHK1 binary directly with CORE_ASSET purpose and lazy json decoding", async () => {
    const compiled = compileRetromTextHook(sampleDocument())!;
    const {content, opened, close} = createHarness(compiled.binary);
    const parseSpy = vi.spyOn(JSON, "parse");
    try {
      const hook = await loadOptionalTextHook(content, {
        url: "https://runtime.test/runs/1/resources/translations/tr.rthk",
        sha256: "b".repeat(64),
        sizeBytes: compiled.binary.byteLength,
      });
      expect(parseSpy).not.toHaveBeenCalled();
      expect(close).toHaveBeenCalledOnce();
      expect(opened).toHaveLength(1);
      expect(opened[0]!.source).toMatchObject({
        purpose: "CORE_ASSET",
        transport: "WHOLE_ALLOWED",
        etagPolicy: "NONE_FULL_SHA256",
      });
      expect(hook).not.toBeNull();
      expect(hook!.binary).toBe(compiled.binary);
      expect(hook!.json).toEqual(compiled.json);
      expect(hook!.json).toBe(hook!.json);
    } finally {
      parseSpy.mockRestore();
    }
  });

  it("falls back to parsing canonical JSON when bytes do not carry RTXTTHK1 magic", async () => {
    const jsonBytes = new TextEncoder().encode(JSON.stringify(sampleDocument()));
    const {content, opened} = createHarness(jsonBytes);
    const hook = await loadOptionalTextHook(content, {
      url: "https://runtime.test/runs/1/resources/translations/tr.json",
      sha256: "c".repeat(64),
      sizeBytes: jsonBytes.byteLength,
    });
    expect(opened[0]!.source.purpose).toBe("CORE_ASSET");
    expect(opened[0]!.source.etagPolicy).toBe("NONE_FULL_SHA256");
    expect(hook?.json.byText).toEqual({"おはよう": "早上好"});
  });

  it("rejects malformed precompiled RTXTTHK1 headers and yields when overlayRoot is active", async () => {
    const badHeader = new Uint8Array(28);
    badHeader.set(new TextEncoder().encode("RTXTTHK1"), 0);
    new DataView(badHeader.buffer).setUint32(8, 99, true);
    const {content} = createHarness(badHeader);
    await expect(loadOptionalTextHook(content, {
      url: "https://runtime.test/runs/1/resources/translations/bad.rthk",
      sha256: "d".repeat(64),
      sizeBytes: badHeader.byteLength,
    })).rejects.toThrow("VN_TEXT_HOOK_INVALID");

    const skipped = await loadOptionalTextHook(content, {
      url: "https://runtime.test/runs/1/resources/translations/bad.rthk",
      sha256: "d".repeat(64),
      sizeBytes: badHeader.byteLength,
    }, ".retrom/patches/chs");
    expect(skipped).toBeNull();
    expect(await loadOptionalTextHook(content, null)).toBeNull();
  });

  it("loads optional Pan-CJK fallback font only when both fontPriority and extCjk flags are set", async () => {
    const fontBytes = Uint8Array.of(0x4f, 0x54, 0x54, 0x4f, 0x00, 0x0c);
    const makeContent = () => {
      const {content, opened} = createHarness(fontBytes);
      content.runtimeBaseURL = "https://runtime.test/provider/";
      content.assetIndex = {[panCjkFallbackFontAssetPath]: {sha256: "e".repeat(64), sizeBytes: fontBytes.byteLength}};
      return {content, opened};
    };

    const bmpOnlyHook = wrapPrecompiledRetromTextHook(encodeRetromTextHookBinary({
      version: 1, fontPriority: true, extCjk: false, speakers: {}, byId: {}, byText: {"a": "鬱齉龍"},
    }));
    const bmpHarness = makeContent();
    expect(await loadOptionalPanCjkFallbackFont(bmpHarness.content, bmpOnlyHook, "/runtime/easyrpg/")).toBeNull();
    expect(bmpHarness.opened).toHaveLength(0);

    const noPriorityHook = wrapPrecompiledRetromTextHook(encodeRetromTextHookBinary({
      version: 1, fontPriority: false, extCjk: true, speakers: {}, byId: {}, byText: {"a": "𠮷"},
    }));
    const noPriorityHarness = makeContent();
    expect(await loadOptionalPanCjkFallbackFont(noPriorityHarness.content, noPriorityHook, "/runtime/easyrpg/")).toBeNull();
    expect(noPriorityHarness.opened).toHaveLength(0);

    const extHook = wrapPrecompiledRetromTextHook(encodeRetromTextHookBinary({
      version: 1, fontPriority: true, extCjk: true, speakers: {}, byId: {}, byText: {"a": "𠮷"},
    }));
    const extHarness = makeContent();
    expect(await loadOptionalPanCjkFallbackFont(extHarness.content, extHook, "/runtime/easyrpg/")).toEqual(fontBytes);
    expect(extHarness.opened).toHaveLength(1);
    expect(extHarness.opened[0]!.source.url).toBe("https://runtime.test/provider/assets/ethornell/font.ttf");
  });
});
