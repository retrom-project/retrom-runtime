import {describe, expect, it, vi} from "vitest";
import {VN_TRANSLATION_FORMAT, createVnTranslationDocument, mergeTranslationWithSource, parseVnTranslationBytes, shortOriginalHash} from "./schema.js";
import {extractSoftpalTextDat} from "./softpal.js";
import {compileRetromTextHook, decodeRetromTextHookBinary, encodeRetromTextHookBinary, isRetromTextHookBinary, TEXT_HOOK_MAGIC, wrapPrecompiledRetromTextHook} from "./text-hook.js";
import {detectProtectedTags, detokenizeProtectedText, isPureSymbolOrNumber, tokenizeProtectedText} from "./tokens.js";
import {buildMetaFromExternalOriginals, exportExternalBundle, exportExternalDeltaBundle, importExternalTranslations, validateStandaloneTranslationPack} from "./formats.js";
import {applyInlineTranslationEdits, buildExportSourceDocument, buildTranslationDeltaDocument, patchTranslationWithSource} from "./workflow.js";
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
  pushRecord(17, new TextEncoder().encode("……！？"));
  pushRecord(18, new TextEncoder().encode("%d"));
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
      extCjk: false,
      speakers: {リゼ: "莉泽"},
      byId: {"10": "【莉泽】", "11": "早上好<br>精神吗？"},
      byText: {"【リゼ】": "【莉泽】", "おはよう<br>元気？": "早上好<br>精神吗？"},
    });
    expect(decoded).toEqual(compiled!.json);

    const noFontPriority = encodeRetromTextHookBinary({...decoded, fontPriority: false});
    expect(decodeRetromTextHookBinary(noFontPriority).fontPriority).toBe(false);
    expect(() => decodeRetromTextHookBinary(new Uint8Array([1, 2, 3]))).toThrow("VN_TEXT_HOOK_INVALID");
    expect(() => decodeRetromTextHookBinary(new Uint8Array([...compiled!.binary, 0]))).toThrow("VN_TEXT_HOOK_INVALID");

    expect(isRetromTextHookBinary(compiled!.binary)).toBe(true);
    expect(isRetromTextHookBinary(new TextEncoder().encode("{\"format\":\"retrom-vn-translation-v1\"}"))).toBe(false);
    expect(isRetromTextHookBinary(new Uint8Array([0x52, 0x54]))).toBe(false);
    const wrapped = wrapPrecompiledRetromTextHook(compiled!.binary);
    expect(wrapped.binary).toBe(compiled!.binary);
    expect(wrapped.json).toEqual(decoded);
    expect(wrapped.json).toBe(wrapped.json);
    const badVersion = new Uint8Array(compiled!.binary);
    new DataView(badVersion.buffer).setUint32(8, 2, true);
    expect(() => wrapPrecompiledRetromTextHook(badVersion)).toThrow("VN_TEXT_HOOK_INVALID");
    expect(() => wrapPrecompiledRetromTextHook(new Uint8Array(27))).toThrow("VN_TEXT_HOOK_INVALID");
    expect(() => wrapPrecompiledRetromTextHook(new Uint8Array(32))).toThrow("VN_TEXT_HOOK_INVALID");
    const truncatedBody = new Uint8Array([...compiled!.binary.subarray(0, 16), 99, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const lazyBad = wrapPrecompiledRetromTextHook(truncatedBody);
    expect(lazyBad.binary).toBe(truncatedBody);
    expect(() => lazyBad.json).toThrow("VN_TEXT_HOOK_INVALID");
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

  it("auto-repairs unambiguous fullwidth specifiers/tags, falls back truly broken ones, and records rich issues", () => {
    const source = createVnTranslationDocument({
      engine: "softpal",
      sourceDigest: "b".repeat(64),
      extractedAt: "2026-12-23T00:00:00Z",
      speakers: {あかね: ""},
      files: [{
        path: "data.pac/TEXT.DAT",
        entries: [
          {id: "1", kind: "dialogue", original: "こんにちは<br>世界", translation: "", tags: ["<br>"], origHash: shortOriginalHash("こんにちは<br>世界")},
          {id: "2", kind: "dialogue", original: "ポーズ = %d", translation: "", tags: ["%d"], origHash: shortOriginalHash("ポーズ = %d")},
          {id: "3", kind: "dialogue", original: "２話[%d] ３話[%d]", translation: "", tags: ["%d"], origHash: shortOriginalHash("２話[%d] ３話[%d]")},
          {id: "4", kind: "dialogue", original: "達成率", translation: "", origHash: shortOriginalHash("達成率")},
          {id: "5", kind: "dialogue", original: "おはよう<br>元気？", translation: "", tags: ["<br>"], origHash: shortOriginalHash("おはよう<br>元気？")},
        ],
      }],
    });
    const kv = mergeTranslationWithSource(source, {
      "あかね": "茜",
      "こんにちは<br>世界": "你好世界",
      "ポーズ = %d": "姿势 = ％ｄ",
      "２話[%d] ３話[%d]": "第2话[%d] 第3话",
      "達成率": "达成率 100%",
      "おはよう<br>元気？": "早上好＜ｂｒ＞精神吗？",
    });
    expect(kv.report.inputMode).toBe("flat-kv");
    expect(kv.report.translatedEntries).toBe(3);
    expect(kv.report.untranslatedEntries).toBe(2);
    expect(kv.report.autoFixedEntries).toBe(2);
    expect(kv.report.translatedSpeakers).toBe(1);
    expect(kv.report.warningCount).toBe(2);
    expect(kv.report.warnings.map(w => w.code)).toEqual([
      "TAG_MISMATCH_FALLBACK",
      "FORMAT_MISMATCH_FALLBACK",
    ]);
    expect(kv.issues).toHaveLength(2);
    expect(kv.issues[0]).toMatchObject({
      code: "TAG_MISMATCH_FALLBACK",
      id: "1",
      original: "こんにちは<br>世界",
      rejectedTranslation: "你好世界",
      tags: ["<br>"],
    });
    expect(kv.document.files[0]!.entries.map(e => e.translation)).toEqual([
      "",
      "姿势 = %d",
      "",
      "达成率 100%",
      "早上好<br>精神吗？",
    ]);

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

  it("supports P2 tokenized export/detokenization, P0 delta export + patch merge, and P1 inline edits", () => {
    expect(isPureSymbolOrNumber("……！？")).toBe(true);
    expect(isPureSymbolOrNumber("「……。」")).toBe(true);
    expect(isPureSymbolOrNumber("100%")).toBe(true);
    expect(isPureSymbolOrNumber("……<br>……", ["<br>"])).toBe(true);
    expect(isPureSymbolOrNumber("ポーズ = %d", ["%d"])).toBe(false);

    const tok = tokenizeProtectedText("さて、[font color=\"red\"]「HTML5」[resetfont]で[r]動作(%d)", [
      "[font color=\"red\"]",
      "[resetfont]",
      "[r]",
      "%d",
    ]);
    expect(tok.tokenized).toBe("さて、⟦T1⟧「HTML5」⟦T2⟧で⟦T3⟧動作(⟦T4⟧)");
    expect(tok.tokenMap).toEqual({
      "⟦T1⟧": "[font color=\"red\"]",
      "⟦T2⟧": "[resetfont]",
      "⟦T3⟧": "[r]",
      "⟦T4⟧": "%d",
    });
    const detok = detokenizeProtectedText(
      "さて、[font color=\"red\"]「HTML5」[resetfont]で[r]動作(%d)",
      ["[font color=\"red\"]", "[resetfont]", "[r]", "%d"],
      "那么，【T1】「HTML5」⟦ T2 ⟧在[[T3]]运行(⟦Ｔ４⟧)",
    );
    expect(detok.text).toBe("那么，[font color=\"red\"]「HTML5」[resetfont]在[r]运行(%d)");
    expect(detok.fuzzyFixed).toBe(true);

    const source = createVnTranslationDocument({
      engine: "tyranoscript",
      sourceDigest: "d".repeat(64),
      extractedAt: "2026-12-23T00:00:00Z",
      speakers: {あかね: ""},
      files: [{
        path: "data/scenario/s1.ks",
        entries: [
          {id: "L1:text", kind: "dialogue", original: "おはよう[r]世界", translation: "", tags: ["[r]"], origHash: shortOriginalHash("おはよう[r]世界")},
          {id: "L2:text", kind: "dialogue", original: "スコア = %d", translation: "", tags: ["%d"], origHash: shortOriginalHash("スコア = %d")},
          {id: "L3:text", kind: "dialogue", original: "またね", translation: "", origHash: shortOriginalHash("またね")},
        ],
      }],
    });

    // P2 tokenized full export
    const tokenizedSource = buildExportSourceDocument(source, {tokenized: true});
    expect(tokenizedSource.tokenized).toBe(true);
    expect(tokenizedSource.files[0]!.entries[0]!.original).toBe("おはよう⟦T1⟧世界");
    expect(tokenizedSource.files[0]!.entries[0]!.tokenMap).toEqual({"⟦T1⟧": "[r]"});

    // Initial upload: L1 translated via token, L2 broken (dropped %d), L3 untranslated
    const initialUpload = structuredClone(tokenizedSource);
    initialUpload.files[0]!.entries[0]!.translation = "早上好⟦T1⟧世界";
    initialUpload.files[0]!.entries[1]!.translation = "分数 = 很多";
    const initial = mergeTranslationWithSource(source, initialUpload);
    expect(initial.report.translatedEntries).toBe(1);
    expect(initial.report.untranslatedEntries).toBe(2);
    expect(initial.issues).toHaveLength(1);
    expect(initial.document.files[0]!.entries[0]!.translation).toBe("早上好[r]世界");

    // P0 Delta export (pending = issues + untranslated, excluding already-good L1)
    const pendingDelta = buildTranslationDeltaDocument(source, initial.document, initial.issues, {
      scope: "pending",
      tokenized: true,
    });
    expect(pendingDelta.issueCount).toBe(1);
    expect(pendingDelta.untranslatedCount).toBe(1);
    expect(pendingDelta.document.files[0]!.entries.map(e => e.id)).toEqual(["L2:text", "L3:text"]);
    expect(pendingDelta.document.files[0]!.entries[0]!.issue?.code).toBe("FORMAT_MISMATCH_FALLBACK");
    expect(pendingDelta.document.files[0]!.entries[0]!.original).toBe("スコア = ⟦T1⟧");

    // P0 Incremental patch merge (flat-kv tokenized fixing L3 only -> preserves L1 and carries L2 issue)
    const patched1 = patchTranslationWithSource(source, initial.document, initial.issues, {
      あかね: "茜",
      またね: "回头见",
    });
    expect(patched1.report.translatedEntries).toBe(2);
    expect(patched1.report.translatedSpeakers).toBe(1);
    expect(patched1.issues).toHaveLength(1);
    expect(patched1.document.files[0]!.entries[0]!.translation).toBe("早上好[r]世界");
    expect(patched1.document.files[0]!.entries[2]!.translation).toBe("回头见");

    // P1 Inline edit fixes L2 cleanly and clears the last issue
    const fixed = applyInlineTranslationEdits(source, patched1.document, patched1.issues, [
      {file: "data/scenario/s1.ks", id: "L2:text", translation: "分数 = %d"},
    ]);
    expect(fixed.report.translatedEntries).toBe(3);
    expect(fixed.report.untranslatedEntries).toBe(0);
    expect(fixed.issues).toHaveLength(0);
    expect(fixed.document.files[0]!.entries[1]!.translation).toBe("分数 = %d");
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

    // Verify all onboarded Tier-1 + Tier-2 + Tier-3 VN targets accept optional translation ROM_BLOB
    const tierCases = [
      {platformId: "bgi", coreId: "ethornell", targetId: "bgi", kind: "BGI_PROJECT", files: ["system.arc"], entry: true, options: {textEncoding: "auto"}},
      {platformId: "artemis", coreId: "artemis", targetId: "artemis", kind: "ARTEMIS_PROJECT", files: ["root.pfs"], entry: false, options: {}},
      {platformId: "siglus", coreId: "siglus", targetId: "siglus", kind: "SIGLUS_PROJECT", files: ["Gameexe.dat"], entry: true, options: {language: "original"}},
      {platformId: "reallive", coreId: "siglus", targetId: "reallive", kind: "REALLIVE_PROJECT", files: ["Gameexe.ini", "Seen.txt"], entry: false, options: {nls: "auto"}},
      {platformId: "kirikiri", coreId: "kirikiri2", targetId: "kirikiri2-kag", kind: "KIRIKIRI_PROJECT", files: ["data.xp3"], entry: true, options: {startupXp3Path: "data.xp3"}},
      {platformId: "renpy", coreId: "renpy_web", targetId: "renpy", kind: "RENPY_PROJECT", files: ["game/script.rpyc"], entry: false, options: {engineVersion: "auto"}},
      {platformId: "catsystem2", coreId: "catsystem2_web", targetId: "catsystem2", kind: "CATSYSTEM2_PROJECT", files: ["game.exe", "scene.int"], entry: false, options: {textEncoding: "auto"}},
      {platformId: "yuris", coreId: "yuris", targetId: "yuris", kind: "YURIS_PROJECT", files: ["ysbin.ypf"], entry: false, options: {textEncoding: "auto"}},
      {platformId: "cmvs", coreId: "cmvs", targetId: "cmvs", kind: "CMVS_PROJECT", files: ["data/pack/start.ps3", "data/pack/script.cpz"], entry: false, options: {textEncoding: "auto", engineProfile: "auto"}},
      {platformId: "fvp", coreId: "rfvp", targetId: "fvp", kind: "FVP_PROJECT", files: ["game.hcb"], entry: false, options: {textEncoding: "auto"}},
      {platformId: "ons", coreId: "onscripter_yuri", targetId: "onscripter-yuri", kind: "ONS_PROJECT", files: ["0.txt", "default.ttf"], entry: true, options: {scriptEncoding: "sjis"}},
      {platformId: "livemaker", coreId: "livenyan", targetId: "livemaker", kind: "LIVEMAKER_PROJECT", files: ["live.dll", "game.exe"], entry: false, options: {textEncoding: "auto"}},
      {platformId: "shiina", coreId: "openshiina", targetId: "shiina", kind: "SHIINA_PROJECT", files: ["RIO.INI", "start.war"], entry: false, options: {textEncoding: "auto"}},
      {platformId: "systemnnn", coreId: "systemnnn", targetId: "systemnnn", kind: "SYSTEMNNN_PROJECT", files: ["spt/sys.spt", "init/game.xtx"], entry: false, options: {textEncoding: "auto"}},
      {platformId: "xsystem4", coreId: "xsystem4", targetId: "xsystem4", kind: "XSYSTEM4_PROJECT", files: ["System40.ini", "game.ain"], entry: false, options: {textEncoding: "auto"}},
      {platformId: "xsystem35", coreId: "xsystem35", targetId: "xsystem35", kind: "XSYSTEM35_PROJECT", files: ["System36.exe", "gameSA.ALD"], entry: false, options: {textEncoding: "auto"}},
      {platformId: "system3", coreId: "system3", targetId: "system3", kind: "SYSTEM3_PROJECT", files: ["ADISK.DAT"], entry: false, options: {}},
      {platformId: "ai5win", coreId: "ai5", targetId: "ai5", kind: "AI5WIN_PROJECT", files: ["AI5WIN.INI", "MES.ARC"], entry: false, options: {textEncoding: "auto"}},
      {platformId: "n2system", coreId: "n2system", targetId: "n2system", kind: "N2SYSTEM_PROJECT", files: ["nss.npa", "system.npa"], entry: false, options: {textEncoding: "auto"}},
      {platformId: "nexas", coreId: "opennexas", targetId: "nexas", kind: "NEXAS_PROJECT", files: ["Config.pac", "Script.pac"], entry: false, options: {textEncoding: "auto"}},
    ] as const;
    for (const tc of tierCases) {
      const files = tc.files.map(f => ({logicalKey: f, name: f, sizeBytes: 64, sha256: "4".repeat(64)}));
      const content = tc.entry ? {kind: tc.kind, entryFile: tc.files[0]} : {kind: tc.kind};
      const base = {
        directory: {platformId: tc.platformId, defaultCoreId: tc.coreId, allowedCoreIds: [tc.coreId]},
        config: {content, cores: {[tc.coreId]: {options: tc.options}}},
        files,
        fingerprints: {[`retrom-runtime/${tc.targetId}`]: "f".repeat(64)},
      };
      const plain = prepareRuntime(base);
      const translated = prepareRuntime({
        ...base,
        translation: {logicalKey: "translations/zh.json", sizeBytes: 256, sha256: "e".repeat(64)},
      });
      expect(translated.romHash, tc.targetId).toBe(plain.romHash);
      expect(translated.resources.find(r => r.role === "translation"), tc.targetId).toEqual({
        role: "translation", kind: "ROM_BLOB", ordinal: 0, files: ["translations/zh.json"],
      });
    }
  });

  it("bridges GalTransl, ParaTranz, and MTool formats with delta/patch and standalone pack validation", () => {
    const source = createVnTranslationDocument({
      engine: "softpal",
      sourceDigest: "d".repeat(64),
      extractedAt: "2026-12-24T00:00:00Z",
      speakers: {リゼ: ""},
      files: [{
        path: "data.pac/TEXT.DAT",
        entries: [
          {id: "1", kind: "dialogue", speaker: "リゼ", original: "おはよう<br>世界", translation: "", tags: ["<br>"], origHash: shortOriginalHash("おはよう<br>世界")},
          {id: "2", kind: "dialogue", original: "ポーズ = %d", translation: "", origHash: shortOriginalHash("ポーズ = %d")},
          {id: "3", kind: "dialogue", original: "また明日", translation: "", origHash: shortOriginalHash("また明日")},
        ],
      }],
    });

    // 1. GalTransl tokenized export + imperfect translation + delta + patch
    const gtBundle = exportExternalBundle(source, {format: "galtransl", tokenized: true});
    const gtInput = gtBundle.artifacts.find(a => a.relativePath.startsWith("gt_input/"))!.content as Array<{name?: string; message: string}>;
    expect(gtInput).toEqual([
      {name: "リゼ", message: "おはよう⟦T1⟧世界"},
      {message: "ポーズ = ⟦T1⟧"},
      {message: "また明日"},
    ]);
    const gtTranslated = [
      {name: "莉泽", message: "早上好【T1】世界"},
      {message: "暂停状态"},
      {message: "また明日"},
    ];
    const gtBuild = importExternalTranslations(source, gtBundle.meta, new Map([[gtBundle.meta.files[0]!.exportName, gtTranslated]]));
    expect(gtBuild.report.translatedEntries).toBe(1);
    expect(gtBuild.report.autoFixedEntries).toBe(1);
    expect(gtBuild.report.translatedSpeakers).toBe(1);
    expect(gtBuild.document.speakers["リゼ"]).toBe("莉泽");
    expect(gtBuild.document.files[0]!.entries[0]!.translation).toBe("早上好<br>世界");
    expect(gtBuild.issues).toHaveLength(1);

    // Export delta in ParaTranz format and patch back
    const ptDelta = exportExternalDeltaBundle(source, gtBuild.document, gtBuild.issues, {
      format: "paratranz", scope: "pending", tokenized: true,
    });
    const ptItems = ptDelta.artifacts[0]!.content as Array<{key: string; original: string; translation: string; context?: string}>;
    expect(ptItems).toHaveLength(2);
    expect(ptItems[0]!.context).toContain("FIX(FORMAT_MISMATCH_FALLBACK)");
    ptItems[0]!.translation = "暂停 = ⟦T1⟧";
    ptItems[1]!.translation = "明天见";
    const patched = importExternalTranslations(source, ptDelta.meta, new Map([["delta.json", ptItems]]), {
      base: gtBuild.document,
      existingIssues: gtBuild.issues,
    });
    expect(patched.report.translatedEntries).toBe(3);
    expect(patched.issues).toHaveLength(0);
    expect(patched.document.files[0]!.entries[1]!.translation).toBe("暂停 = %d");

    // 2. MTool export + standalone pack validation (canonical & direct flat-kv)
    const mtoolBundle = exportExternalBundle(source, {format: "mtool"});
    expect(mtoolBundle.artifacts[0]!.relativePath).toBe("ManualTransFile.json");

    const standalone = validateStandaloneTranslationPack(patched.document, "softpal");
    expect(standalone.report.translatedEntries).toBe(3);
    expect(standalone.report.warningCount).toBe(0);
    expect(() => validateStandaloneTranslationPack(patched.document, "tyranoscript")).toThrow("RUNTIME_TRANSLATION_ENGINE_MISMATCH");

    const flatStandalone = validateStandaloneTranslationPack({"また明日": "明天见", "ポーズ = %d": "暂停 = ％ｄ"}, "softpal");
    expect(flatStandalone.report.inputMode).toBe("flat-kv");
    expect(flatStandalone.report.translatedEntries).toBe(2);
    expect(flatStandalone.report.autoFixedEntries).toBe(1);
    expect(flatStandalone.document.files[0]!.entries[1]!.translation).toBe("暂停 = %d");

    // 3. Meta-free external tool originals (e.g. VNTextPatch / SExtractor gt_input) + auto tag detection
    expect(detectProtectedTags("テスト<br><s40>強調</s>[font size=24]大[/font][color=#fff]色[/color][r]{color=#fff}{/color}\\n[1]")).toEqual([
      "<br>", "<s40>", "</s>", "[font size=24]", "[/font]", "[color=#fff]", "[/color]", "[r]", "{color=#fff}", "{/color}", "\\n[1]",
    ]);
    const closingTok = tokenizeProtectedText(
      "ああ、[font size=24]大変[/font][r]あと %d 分で始まるぞ！",
      detectProtectedTags("ああ、[font size=24]大変[/font][r]あと %d 分で始まるぞ！"),
    );
    expect(closingTok.tokenized).toBe("ああ、⟦T1⟧大変⟦T2⟧⟦T3⟧あと ⟦T4⟧ 分で始まるぞ！");
    const externalOrig = new Map<string, unknown>([
      ["scene01.json", [
        {name: "咲來", message: "おはよう[r]世界"},
        {message: "スコア = %d"},
        {message: "……"},
      ]],
    ]);
    const synthMeta = buildMetaFromExternalOriginals(externalOrig, "kirikiri", {filterNoise: false});
    const externalTrans = new Map<string, unknown>([
      ["scene01.json", [
        {name: "咲来", message: "早安世界"}, // missing [r] -> auto-detected & rejected!
        {message: "分数 = ％ｄ"}, // fullwidth %d -> auto-repaired!
        {message: "……"},
      ]],
    ]);
    const extMerged = importExternalTranslations(synthMeta.source, synthMeta, externalTrans);
    expect(extMerged.report.translatedEntries).toBe(1);
    expect(extMerged.report.autoFixedEntries).toBe(1);
    expect(extMerged.issues).toHaveLength(1);
    expect(extMerged.issues[0]!.code).toBe("TAG_MISMATCH_FALLBACK");
    expect(extMerged.document.files[0]!.entries[1]!.translation).toBe("分数 = %d");

    // Flat-KV standalone validator now also guards auto-detected inline tags
    const flatTagBroken = validateStandaloneTranslationPack({"おはよう<br>世界": "早安世界"}, "softpal");
    expect(flatTagBroken.issues).toHaveLength(1);
    expect(flatTagBroken.issues[0]!.code).toBe("TAG_MISMATCH_FALLBACK");

    // Direct ParaTranz JSON array upload support (standalone server validator + check)
    const ptStandalone = validateStandaloneTranslationPack([
      {key: "ch01.ks#1", original: "おはよう[r]世界", translation: "早上好[r]世界", stage: 1},
      {key: "ch01.ks#2", original: "スコア = %d", translation: "分数 = ％ｄ"},
      {key: "ch01.ks#3", original: "ウィンドウの<br>濃さ", translation: "窗口浓度"},
    ], "bgi");
    expect(ptStandalone.report.inputMode).toBe("structured");
    expect(ptStandalone.document.engine).toBe("bgi");
    expect(ptStandalone.report.translatedEntries).toBe(2);
    expect(ptStandalone.report.autoFixedEntries).toBe(1);
    expect(ptStandalone.issues).toHaveLength(1);
    expect(ptStandalone.issues[0]!.code).toBe("TAG_MISMATCH_FALLBACK");
    expect(ptStandalone.document.files[0]!.entries[1]!.translation).toBe("分数 = %d");
  });

  it("protects, tokenizes, auto-repairs, and strictly validates N2System XML control tags", () => {
    const line = '<VOICE name="景明" src="v/01.ogg"><FONT size=24 incolor=#FFFFFF><RUBY text="むらまさ">村正</RUBY></FONT><SPAN size=0>斬</SPAN><PRE>r</PRE><VALUE name=#god_number><WAIT time=500><Waittime=1000><K><P><?>';
    const tags = detectProtectedTags(line);
    expect(tags).toEqual([
      '<VOICE name="景明" src="v/01.ogg">', "<FONT size=24 incolor=#FFFFFF>", '<RUBY text="むらまさ">', "</RUBY>",
      "</FONT>", "<SPAN size=0>", "</SPAN>", "<PRE>", "</PRE>", "<VALUE name=#god_number>", "<WAIT time=500>", "<Waittime=1000>", "<K>", "<P>", "<?>",
    ]);
    const tok = tokenizeProtectedText(line, tags);
    expect(tok.tokenized).toBe("⟦T1⟧⟦T2⟧⟦T3⟧村正⟦T4⟧⟦T5⟧⟦T6⟧斬⟦T7⟧⟦T8⟧r⟦T9⟧⟦T10⟧⟦T11⟧⟦T12⟧⟦T13⟧⟦T14⟧⟦T15⟧");
    const restored = detokenizeProtectedText(line, tags, tok.tokenized.replace("斬", "斩").replace("⟦T13⟧", "【T13】"));
    expect(restored).toMatchObject({text: line.replace("斬", "斩"), fuzzyFixed: true});
    const checked = validateStandaloneTranslationPack([
      {key: "nss/01.nss#1", original: '<VOICE name="景明" src="v/01.ogg">斬<VALUE name=$x><Waittime=1000><K><?>', translation: '<voice name="景明" src="v/01.ogg">斩<value name=$x><waittime=1000>＜ｋ＞<?>'},
      {key: "nss/01.nss#2", original: "<SPAN size=0>警告</SPAN><WAIT time=500><P>", translation: "警告"},
      {key: "nss/01.nss#3", original: "<FONT size=24 incolor=#FFFFFF>決着</FONT><?>", translation: "<FONT size=24 incolor=#FFFFFF>决胜</FONT>"},
    ], "n2system");
    expect(checked.report).toMatchObject({translatedEntries: 1, autoFixedEntries: 1});
    expect(checked.document.files[0]!.entries[0]!.translation).toBe('<VOICE name="景明" src="v/01.ogg">斩<VALUE name=$x><Waittime=1000><K><?>');
    expect(checked.issues.map(issue => issue.code)).toEqual(["TAG_MISMATCH_FALLBACK", "TAG_MISMATCH_FALLBACK"]);
  });
});
