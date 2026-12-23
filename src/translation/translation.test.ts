import {describe, expect, it, vi} from "vitest";
import {
  VN_TRANSLATION_FORMAT,
  createVnTranslationDocument,
  mergeTranslationWithSource,
  parseVnTranslationBytes,
  shortOriginalHash,
} from "./schema.js";
import {extractSoftpalTextDat} from "./softpal.js";
import {compileRetromTextHook, decodeRetromTextHookBinary, encodeRetromTextHookBinary, TEXT_HOOK_MAGIC} from "./text-hook.js";
import {applyTyranoScriptTranslation, extractTyranoScriptScenario} from "./tyranoscript.js";
import {NativeContentFiles} from "../native-web/content-files.js";
import {rangePolicy} from "../provider/content-policies.js";
import {prepareRuntime} from "../runtime/prepare.js";
import type {ContentSessionAccess} from "../provider/content-inputs.js";
import type {ProgressContentReader} from "../content-io/range-reader.js";

function sampleTextDat(): Uint8Array {
  const header = new TextEncoder().encode("$TEXT_LIST__");
  const chunks: Uint8Array[] = [header, new Uint8Array([3, 0, 0, 0])];
  const pushRecord = (id: number, raw: Uint8Array) => {
    const idBuf = new Uint8Array(4);
    new DataView(idBuf.buffer).setUint32(0, id, true);
    chunks.push(idBuf, raw, new Uint8Array([0]));
  };
  pushRecord(10, new TextEncoder().encode("【リゼ】"));
  pushRecord(11, new TextEncoder().encode("おはよう<br>元気？"));
  pushRecord(12, new TextEncoder().encode("   "));
  pushRecord(13, new TextEncoder().encode("sys_scut_menu%02d"));
  pushRecord(14, new TextEncoder().encode("%f.pgd"));
  pushRecord(15, new TextEncoder().encode("http://example.com/prize.html"));
  pushRecord(16, new TextEncoder().encode("『<rこが>久我</r>様』"));
  const total = chunks.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of chunks) {out.set(part, pos); pos += part.byteLength;}
  return out;
}

function memorySession(contents: Record<string, Uint8Array>): ContentSessionAccess {
  return {
    open: async (source): Promise<ProgressContentReader> => {
      const data = contents[source.url];
      if (!data) {throw new Error(`missing ${source.url}`);}
      return {
        id: source.url,
        abi: "content-io-v1",
        sizeBytes: data.byteLength,
        async readInto(offset, target) {target.set(data.subarray(offset, offset + target.byteLength)); return target.byteLength;},
        tryReadInto: () => null,
        stream: async function* () {yield data;},
        async close() {},
      };
    },
    materialize: vi.fn(),
    closeFile: vi.fn(),
  };
}

describe("VN translation contract, TextHook, SoftPAL, and TyranoScript", () => {
  it("extracts SoftPAL TEXT.DAT records and compiles unified RTXTTHK1 TextHook tables", () => {
    const {entries, speakers} = extractSoftpalTextDat(sampleTextDat(), "utf8");
    expect(speakers).toEqual(["リゼ"]);
    expect(entries.map(e => ({id: e.id, kind: e.kind, original: e.original, tags: e.tags}))).toEqual([
      {id: "10", kind: "speaker", original: "【リゼ】", tags: undefined},
      {id: "11", kind: "dialogue", original: "おはよう<br>元気？", tags: ["<br>"]},
      {id: "16", kind: "dialogue", original: "『<rこが>久我</r>様』", tags: undefined},
    ]);

    const source = createVnTranslationDocument({
      engine: "softpal",
      sourceDigest: "a".repeat(64),
      extractedAt: "2026-12-23T00:00:00Z",
      speakers: {リゼ: ""},
      files: [{path: "data.pac/TEXT.DAT", entries}],
    });
    expect(compileRetromTextHook(source)).toBeNull();

    const uploaded = structuredClone(source);
    uploaded.speakers["リゼ"] = "莉泽";
    uploaded.files[0]!.entries[1]!.translation = "早上好<br>精神吗？";

    const {document, report} = mergeTranslationWithSource(source, uploaded);
    expect(report.inputMode).toBe("structured");
    expect(report.translatedEntries).toBe(1);
    expect(report.translatedSpeakers).toBe(1);
    expect(report.warningCount).toBe(0);

    const parsed = parseVnTranslationBytes(new TextEncoder().encode(JSON.stringify(document)));
    expect(parsed.format).toBe(VN_TRANSLATION_FORMAT);

    const compiled = compileRetromTextHook(parsed);
    expect(compiled).not.toBeNull();
    expect(new TextDecoder().decode(compiled!.binary.subarray(0, 8))).toBe(TEXT_HOOK_MAGIC);
    const decoded = decodeRetromTextHookBinary(compiled!.binary);
    expect(decoded).toEqual({
      version: 1,
      fontPriority: true,
      speakers: {リゼ: "莉泽"},
      byId: {"10": "【莉泽】", "11": "早上好<br>精神吗？"},
      byText: {"【リゼ】": "【莉泽】", "おはよう<br>元気？": "早上好<br>精神吗？"},
    });
    expect(decoded).toEqual(compiled!.json);

    const noFontPriority = encodeRetromTextHookBinary({...decoded, fontPriority: false});
    expect(decodeRetromTextHookBinary(noFontPriority).fontPriority).toBe(false);
    expect(() => decodeRetromTextHookBinary(new Uint8Array([1, 2, 3]))).toThrow("VN_TEXT_HOOK_INVALID");
    expect(() => decodeRetromTextHookBinary(new Uint8Array([...compiled!.binary, 0]))).toThrow("VN_TEXT_HOOK_INVALID");
  });

  it("namespaces multi-file TextHook byId keys with file path and NUL separator", () => {
    const doc = createVnTranslationDocument({
      engine: "tyranoscript",
      sourceDigest: "d".repeat(64),
      extractedAt: "2026-12-23T00:00:00Z",
      speakers: {あかね: "茜"},
      files: [
        {path: "data/scenario/s1.ks", entries: [{id: "L1:text", kind: "dialogue", original: "はい", translation: "是的", origHash: shortOriginalHash("はい")}]},
        {path: "data/scenario/s2.ks", entries: [{id: "L1:text", kind: "dialogue", original: "はい", translation: "好的", origHash: shortOriginalHash("はい")}]},
      ],
    });
    const compiled = compileRetromTextHook(doc);
    expect(compiled?.json.byId).toEqual({
      "data/scenario/s1.ks\0L1:text": "是的",
      "data/scenario/s2.ks\0L1:text": "好的",
    });
    expect(compiled?.json.byText).toEqual({はい: "是的"});
    expect(decodeRetromTextHookBinary(compiled!.binary)).toEqual(compiled!.json);
  });

  it("falls back entries that drop layout tags or alter printf specifiers, and skips hash mismatches", () => {
    const source = createVnTranslationDocument({
      engine: "softpal",
      sourceDigest: "b".repeat(64),
      extractedAt: "2026-12-23T00:00:00Z",
      speakers: {あかね: ""},
      files: [{
        path: "data.pac/TEXT.DAT",
        entries: [
          {
            id: "1",
            kind: "dialogue",
            original: "こんにちは<br>世界",
            translation: "",
            tags: ["<br>"],
            origHash: shortOriginalHash("こんにちは<br>世界"),
          },
          {
            id: "2",
            kind: "dialogue",
            original: "ポーズ = %d",
            translation: "",
            tags: ["%d"],
            origHash: shortOriginalHash("ポーズ = %d"),
          },
          {
            id: "3",
            kind: "dialogue",
            original: "２話[%d] ３話[%d]",
            translation: "",
            tags: ["%d"],
            origHash: shortOriginalHash("２話[%d] ３話[%d]"),
          },
          {
            id: "4",
            kind: "dialogue",
            original: "達成率",
            translation: "",
            origHash: shortOriginalHash("達成率"),
          },
        ],
      }],
    });
    const kv = mergeTranslationWithSource(source, {
      "あかね": "茜",
      "こんにちは<br>世界": "你好世界",
      "ポーズ = %d": "姿势 = ％ｄ",
      "２話[%d] ３話[%d]": "第2话[%d] 第3话",
      "達成率": "达成率 100%",
    });
    expect(kv.report.inputMode).toBe("flat-kv");
    expect(kv.report.translatedEntries).toBe(1);
    expect(kv.report.translatedSpeakers).toBe(1);
    expect(kv.report.warningCount).toBe(3);
    expect(kv.report.warnings.map(w => w.code)).toEqual([
      "TAG_MISMATCH_FALLBACK",
      "FORMAT_MISMATCH_FALLBACK",
      "FORMAT_MISMATCH_FALLBACK",
    ]);
    expect(kv.document.files[0]!.entries.map(e => e.translation)).toEqual(["", "", "", "达成率 100%"]);

    const okStructured = structuredClone(source);
    okStructured.files[0]!.entries[0]!.translation = "你好<br>世界";
    okStructured.files[0]!.entries[1]!.translation = "姿势：%d";
    okStructured.files[0]!.entries[2]!.translation = "第2话[%d] 第3话[%d]";
    okStructured.files[0]!.entries[3]!.translation = "达成率 %s";
    const okMerged = mergeTranslationWithSource(source, okStructured);
    expect(okMerged.report.translatedEntries).toBe(3);
    expect(okMerged.report.warningCount).toBe(1);
    expect(okMerged.report.warnings[0]?.code).toBe("FORMAT_MISMATCH_FALLBACK");
    expect(okMerged.document.files[0]!.entries[3]!.translation).toBe("");

    const badHash = structuredClone(source);
    badHash.files[0]!.entries[0]!.origHash = "00000000";
    badHash.files[0]!.entries[0]!.translation = "错位<br>文本";
    const merged = mergeTranslationWithSource(source, badHash);
    expect(merged.report.hashMismatches).toBe(1);
    expect(merged.document.files[0]!.entries[0]!.translation).toBe("");
  });

  it("extracts and losslessly rewrites TyranoScript scenarios without corrupting scripts or internal IDs", () => {
    const ks = [
      "; comment line",
      "*start",
      "[chara_new name=\"akane\" storage=\"chara/akane/normal.png\" jname=\"あかね\"]",
      "[iscript]",
      "var hidden = \"do not touch\";",
      "[endscript]",
      "#akane:happy",
      "さて、[ruby text=\"ふりがな\"]漢字[r]テスト[p]",
      "#謎の声",
      "ちょっとまった！[p]",
      "[glink color=\"blue\" text=\"はい。興味あります\" target=\"*yes\"]",
      "[link target=\"*no\"]いいえ[endlink][r]",
      "[image layer=\"0\" name=\"ch_img_1\" storage=\"&tf.img_path + 'set1.png'\" x=\"&tf.btn_x[1]\" y=\"342]",
      "[macro name=\"my_macro\"]",
      "[ptext text=\"%label\"]",
      "[endmacro]",
    ].join("\n");

    const extracted = extractTyranoScriptScenario(ks);
    expect(extracted.speakers).toEqual(["あかね", "謎の声"]);
    expect(extracted.entries.map(e => ({id: e.id, kind: e.kind, speaker: e.speaker, original: e.original, tags: e.tags}))).toEqual([
      {id: "L3:tag0:jname", kind: "speaker", speaker: undefined, original: "あかね", tags: undefined},
      {id: "L8:text", kind: "dialogue", speaker: "あかね", original: "さて、[ruby text=\"ふりがな\"]漢字[r]テスト", tags: ["[r]"]},
      {id: "L9:speaker", kind: "speaker", speaker: undefined, original: "謎の声", tags: undefined},
      {id: "L10:text", kind: "dialogue", speaker: "謎の声", original: "ちょっとまった！", tags: undefined},
      {id: "L11:tag0:text", kind: "choice", speaker: undefined, original: "はい。興味あります", tags: undefined},
      {id: "L12:text", kind: "choice", speaker: undefined, original: "いいえ", tags: undefined},
    ]);

    const rewritten = applyTyranoScriptTranslation(
      ks,
      new Map([
        ["L8:text", "那么，汉字[r]测试"],
        ["L10:text", "等一下！"],
        ["L11:tag0:text", "是的，我有兴趣"],
        ["L12:text", "不用了"],
      ]),
      {あかね: "茜", 謎の声: "神秘声音"},
    );
    expect(rewritten).toContain("name=\"akane\" storage=\"chara/akane/normal.png\" jname=\"茜\"");
    expect(rewritten).toContain("#akane:happy");
    expect(rewritten).toContain("var hidden = \"do not touch\";");
    expect(rewritten).toContain("那么，汉字[r]测试[p]");
    expect(rewritten).toContain("#神秘声音");
    expect(rewritten).toContain("等一下！[p]");
    expect(rewritten).toContain("text=\"是的，我有兴趣\"");
    expect(rewritten).toContain("[link target=\"*no\"]不用了[endlink][r]");
    expect(rewritten).toContain("[ptext text=\"%label\"]");
  });

  it("rewrites TyranoScript scenario files lazily via NativeContentFiles with exact STAT size", async () => {
    const htmlBytes = new TextEncoder().encode("<html></html>");
    const ksBytes = new TextEncoder().encode("#あかね\nこんにちは[p]\n");
    const indexPayload = {
      schemaVersion: 1,
      files: [
        {path: "index.html", sizeBytes: htmlBytes.byteLength, url: "https://game.test/index.html", mediaType: "text/html"},
        {path: "data/scenario/scene1.ks", sizeBytes: ksBytes.byteLength, url: "https://game.test/scene1.ks", mediaType: "text/plain"},
      ],
    };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(indexPayload), {
      status: 200,
      headers: {"content-type": "application/json"},
    }));
    const files = new NativeContentFiles(memorySession({
      "https://game.test/index.html": htmlBytes,
      "https://game.test/scene1.ks": ksBytes,
    }), rangePolicy("ASYNC", 64 * 1024 * 1024));
    try {
      await files.load({
        role: "game", ordinal: 0, kind: "ISOLATED_WEB",
        entryUrl: "https://game.test/index.html", entryFile: "index.html",
        contentDigest: "c".repeat(64), indexUrl: "https://game.test/index.json",
        origin: "https://isolated.test", bridgeUrl: "https://game.test/bridge.js",
      });
      const extracted = extractTyranoScriptScenario("#あかね\nこんにちは[p]\n");
      const doc = createVnTranslationDocument({
        engine: "tyranoscript",
        sourceDigest: "c".repeat(64),
        extractedAt: "2026-12-23T00:00:00Z",
        speakers: {あかね: "茜"},
        files: [{path: "data/scenario/scene1.ks", entries: extracted.entries.map(e => e.id === "L2:text" ? {...e, translation: "你好世界"} : e)}],
      });
      files.setTyranoTranslation(doc);

      const stat = await files.request({type: "STAT", path: "data/scenario/scene1.ks"});
      const expectedBytes = new TextEncoder().encode("#茜\n你好世界[p]\n");
      expect(stat.status).toBe(200);
      expect(stat.sizeBytes).toBe(expectedBytes.byteLength);

      const read = await files.request({type: "READ", path: "data/scenario/scene1.ks", offset: 0, length: stat.sizeBytes as number});
      expect(new TextDecoder().decode(read.bytes as Uint8Array)).toBe("#茜\n你好世界[p]\n");
    } finally {
      await files.close();
      fetchSpy.mockRestore();
    }
  });

  it("emits optional translation ROM_BLOB in prepareRuntime without altering ROMHash and skips it when overlayRoot is set", () => {
    const gameFiles = [
      {logicalKey: "index.html", name: "index.html", sizeBytes: 10, sha256: "1".repeat(64)},
      {logicalKey: "data/scenario/scene1.ks", name: "data/scenario/scene1.ks", sizeBytes: 20, sha256: "2".repeat(64)},
      {logicalKey: ".retrom/patches/p1/data/scenario/scene1.ks", name: "scene1.ks", sizeBytes: 22, sha256: "3".repeat(64)},
    ];
    const baseRequest = {
      directory: {platformId: "tyranoscript", defaultCoreId: "tyranoscript", allowedCoreIds: ["tyranoscript"]},
      config: {content: {kind: "TYRANOSCRIPT_PROJECT", entryFile: "index.html"}},
      files: gameFiles,
      fingerprints: {"retrom-runtime/tyranoscript": "f".repeat(64)},
    };
    const withoutTranslation = prepareRuntime(baseRequest);
    const withTranslation = prepareRuntime({
      ...baseRequest,
      translation: {logicalKey: "translations/zh.json", sizeBytes: 512, sha256: "e".repeat(64)},
    });
    expect(withTranslation.romHash).toBe(withoutTranslation.romHash);
    expect(withTranslation.resources.find(r => r.role === "translation")).toEqual({
      role: "translation", kind: "ROM_BLOB", ordinal: 0, files: ["translations/zh.json"],
    });

    const withOverlay = prepareRuntime({
      ...baseRequest,
      config: {
        content: {kind: "TYRANOSCRIPT_PROJECT", entryFile: "index.html"},
        cores: {tyranoscript: {options: {overlayRoot: ".retrom/patches/p1"}}},
      },
      translation: {logicalKey: "translations/zh.json", sizeBytes: 512, sha256: "e".repeat(64)},
    });
    expect(withOverlay.resources.find(r => r.role === "translation")).toBeUndefined();
  });
});
