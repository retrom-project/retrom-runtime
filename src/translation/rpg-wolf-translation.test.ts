import {describe, expect, it} from "vitest";
import {prepareRuntime} from "../runtime/prepare.js";
import {createVnTranslationDocument, mergeTranslationWithSource, shortOriginalHash} from "./schema.js";
import {validateStandaloneTranslationPack} from "./standalone.js";
import {
  TEXT_HOOK_FLAG_EXT_CJK,
  TEXT_HOOK_FLAG_FONT_PRIORITY,
  compileRetromTextHook,
  decodeRetromTextHookBinary,
  encodeRetromTextHookBinary,
  needsExtendedCjkFont,
  retromTextHookFontPriority,
  retromTextHookNeedsExtCjk,
  wrapPrecompiledRetromTextHook,
} from "./text-hook.js";
import {
  autoRepairTranslation,
  detectProtectedTags,
  detokenizeProtectedText,
  isPureSymbolOrNumber,
  positionalPlaceholders,
  printfSpecifiers,
  tokenizeProtectedText,
} from "./tokens.js";

describe("RPG Maker & WOLF translation tokens, validation, and TextHook compilation", () => {
  it("keeps positional placeholders disjoint from ordered printf specifiers", () => {
    expect(positionalPlaceholders("%2に%1を装備した")).toEqual(["%2", "%1"]);
    expect(positionalPlaceholders("%Sの攻撃！%V%Uのダメージ、%Oに命中")).toEqual(["%S", "%V", "%U", "%O"]);
    expect(printfSpecifiers("%Sの攻撃！%V%Uのダメージ、%Oに命中")).toEqual([]);

    expect(printfSpecifiers("%s: %02d / %2d / %1.2f / %10s")).toEqual(["%s", "%02d", "%2d", "%1.2f", "%10s"]);
    expect(positionalPlaceholders("%s: %02d / %2d / %1.2f / %10s")).toEqual([]);
    expect(positionalPlaceholders("達成率 100% / %10")).toEqual([]);

    expect(isPureSymbolOrNumber("%1")).toBe(true);
    expect(isPureSymbolOrNumber("%S %V")).toBe(true);
    expect(isPureSymbolOrNumber("\\c[1]%1\\c[0]", ["\\c[1]", "\\c[0]"])).toBe(true);
    expect(isPureSymbolOrNumber("%1の攻撃")).toBe(false);
    expect(isPureSymbolOrNumber("\\r[漢字,かんじ]")).toBe(false);
    expect(isPureSymbolOrNumber("\\r[……,…]")).toBe(true);
  });

  it("validates positional placeholders by multiset equality while keeping printf ordered", () => {
    const source = createVnTranslationDocument({
      engine: "rpgmaker-mv",
      sourceDigest: "a".repeat(64),
      extractedAt: "2026-12-26T00:00:00Z",
      speakers: {},
      files: [{
        path: "data/System.json",
        entries: [
          {id: "1", kind: "ui", original: "%2に%1を装備した", translation: "", origHash: shortOriginalHash("%2に%1を装備した")},
          {id: "2", kind: "ui", original: "%1は%2を手に入れた！", translation: "", origHash: shortOriginalHash("%1は%2を手に入れた！")},
          {id: "3", kind: "ui", original: "%Sは%Oに%V%Uのダメージ！", translation: "", origHash: shortOriginalHash("%Sは%Oに%V%Uのダメージ！")},
          {id: "4", kind: "ui", original: "%1は%1を回復した", translation: "", origHash: shortOriginalHash("%1は%1を回復した")},
          {id: "5", kind: "ui", original: "%s:%d", translation: "", origHash: shortOriginalHash("%s:%d")},
        ],
      }],
    });

    const merged = mergeTranslationWithSource(source, {
      "%2に%1を装備した": "为%2装备了%1",
      "%1は%2を手に入れた！": "获得了%2，%1！",
      "%Sは%Oに%V%Uのダメージ！": "对％Ｏ造成了％Ｖ％Ｕ伤害，来自％Ｓ！",
      "%1は%1を回復した": "%1恢复了%2",
      "%s:%d": "%d:%s",
    });

    expect(merged.report.translatedEntries).toBe(3);
    expect(merged.report.autoFixedEntries).toBe(1);
    expect(merged.document.files[0]!.entries.map(entry => entry.translation)).toEqual([
      "为%2装备了%1",
      "获得了%2，%1！",
      "对%O造成了%V%U伤害，来自%S！",
      "",
      "",
    ]);
    expect(merged.issues.map(issue => ({id: issue.id, code: issue.code}))).toEqual([
      {id: "4", code: "FORMAT_MISMATCH_FALLBACK"},
      {id: "5", code: "FORMAT_MISMATCH_FALLBACK"},
    ]);
  });

  it("auto-repairs fullwidth positional placeholders and tokenizes/detokenizes reordered tokens", () => {
    const repaired = autoRepairTranslation("%1が%2と%9を入手(%S/%V/%U/%O)", undefined, "％１获得了％２和％９(％Ｓ/％Ｖ/％Ｕ/％Ｏ)");
    expect(repaired).toEqual({text: "%1获得了%2和%9(%S/%V/%U/%O)", autoFixed: true});

    const tok = tokenizeProtectedText("%1は%2を装備した");
    expect(tok.tokenized).toBe("⟦T1⟧は⟦T2⟧を装備した");
    expect(tok.tokenMap).toEqual({"⟦T1⟧": "%1", "⟦T2⟧": "%2"});

    const detok = detokenizeProtectedText("%1は%2を装備した", undefined, "为⟦T2⟧装备了【T1】");
    expect(detok.text).toBe("为%2装备了%1");
    expect(detok.detokenized).toBe(true);
    expect(detok.fuzzyFixed).toBe(true);
  });

  it("detects RPG Maker, WOLF, and BGI backslash control codes without prefix shadowing", () => {
    expect(detectProtectedTags("\\c[1]赤い文字\\c[0]")).toEqual(["\\c[1]", "\\c[0]"]);
    expect(detectProtectedTags("\\C[1]赤\\N[1]\\V[2]")).toEqual(["\\C[1]", "\\N[1]", "\\V[2]"]);
    expect(detectProtectedTags("\\cself[5]と\\s[0]と\\udb[0:1:2]と\\font[1]と\\f[20]")).toEqual([
      "\\cself[5]", "\\s[0]", "\\udb[0:1:2]", "\\font[1]", "\\f[20]",
    ]);
    expect(detectProtectedTags("@1\nこんにちは\\r[漢字,かんじ]")).toEqual(["@1"]);
    expect(detectProtectedTags("\\n<勇者>「\\PX[10]\\PY[20]\\FS[18]\\AF[1]\\PF[2]\\G\\$\\.\\|\\!\\>\\<\\^\\{\\}」")).toEqual([
      "\\n<勇者>", "\\PX[10]", "\\PY[20]", "\\FS[18]", "\\AF[1]", "\\PF[2]", "\\G", "\\$", "\\.", "\\|", "\\!", "\\>", "\\<", "\\^", "\\{", "\\}",
    ]);
    expect(detectProtectedTags("<L>左<C>中<R>右<TITLE><TITLE_PLUS><SOFT>\\A+\\A-\\sh+\\sh-\\E\\e\\N\\udb[\\s[0]:\\cself[5]:0]")).toEqual([
      "<L>", "<C>", "<R>", "<TITLE>", "<TITLE_PLUS>", "<SOFT>", "\\A+", "\\A-", "\\sh+", "\\sh-", "\\E", "\\e", "\\N", "\\udb[\\s[0]:\\cself[5]:0]",
    ]);
    expect(detectProtectedTags("\\c12;BGI色\\cd;\\$100;\\fll\\fss\\n")).toEqual([
      "\\c12;", "\\cd;", "\\$100;", "\\fll", "\\fss", "\\n",
    ]);
  });

  it("guards standalone flat-kv RPG/WOLF packs including rare CJK, mixed ASCII, and broken tags", () => {
    const validated = validateStandaloneTranslationPack({
      "%2に%1を装備した": "为％２装备了％１ (HP+50%)",
      "\\C[1]鬱と齉と𠮷\\C[0]": "\\C[1]郁、齉与𠮷 (Rare CJK)\\C[0]",
      "\\cself[5]の鍵を開けた": "打开了门",
      "@1\nこんにちは\\r[漢字,かんじ]": "@1\n你好汉字",
      "失われた%1": "丢失了目标",
    }, "wolf");

    expect(validated.report.inputMode).toBe("flat-kv");
    expect(validated.report.translatedEntries).toBe(3);
    expect(validated.report.autoFixedEntries).toBe(1);
    expect(validated.issues.map(issue => issue.code)).toEqual([
      "TAG_MISMATCH_FALLBACK",
      "FORMAT_MISMATCH_FALLBACK",
    ]);

    const compiled = compileRetromTextHook(validated.document);
    expect(compiled).not.toBeNull();
    expect(compiled!.json.byId).toEqual({});
    expect(compiled!.json.byText).toEqual({
      "%2に%1を装備した": "为%2装备了%1 (HP+50%)",
      "\\C[1]鬱と齉と𠮷\\C[0]": "\\C[1]郁、齉与𠮷 (Rare CJK)\\C[0]",
      "@1\nこんにちは\\r[漢字,かんじ]": "@1\n你好汉字",
    });
    expect(decodeRetromTextHookBinary(compiled!.binary)).toEqual(compiled!.json);

    // Structured single-file non-dictionary.json documents still preserve byId
    const structuredDoc = createVnTranslationDocument({
      engine: "wolf",
      sourceDigest: "b".repeat(64),
      extractedAt: "2026-12-26T00:00:00Z",
      speakers: {},
      files: [{
        path: "Data/Map001.mps",
        entries: [{id: "E1:1", kind: "dialogue", original: "こんにちは", translation: "你好", origHash: shortOriginalHash("こんにちは")}],
      }],
    });
    const structuredCompiled = compileRetromTextHook(structuredDoc);
    expect(structuredCompiled!.json.byId).toEqual({"E1:1": "你好"});
    expect(structuredCompiled!.json.byText).toEqual({"こんにちは": "你好"});
    expect(structuredCompiled!.json.extCjk).toBe(false);
  });

  it("sets TEXT_HOOK_FLAG_EXT_CJK only when translated strings contain characters outside built-in WQY BMP coverage", () => {
    // Normal SC + rare BMP URO (U+4E00..U+9FA5) + CJK punct + mixed ASCII + non-CJK emoji stay covered by WQY
    const bmpOnlyText = "鬱齉龍々〇ヶ 骨直门广复「『【】』」……—— (HP+50% ASCII 一龥 😀)";
    expect(needsExtendedCjkFont(bmpOnlyText)).toBe(false);

    const bmpDoc = createVnTranslationDocument({
      engine: "rpgmaker-2000",
      sourceDigest: "c".repeat(64),
      extractedAt: "2026-12-26T00:00:00Z",
      speakers: {"アレックス": "亚历克斯"},
      files: [{
        path: "RPG_RT.ldb",
        entries: [{
          id: "1",
          kind: "dialogue",
          // Original contains Ext-B, but translated value is strictly BMP -> must NOT trigger extCjk!
          original: "𠮷野家の冒険",
          translation: bmpOnlyText,
          origHash: shortOriginalHash("𠮷野家の冒険"),
        }],
      }],
    });
    const bmpCompiled = compileRetromTextHook(bmpDoc)!;
    expect(bmpCompiled.json.extCjk).toBe(false);
    expect(new DataView(bmpCompiled.binary.buffer, bmpCompiled.binary.byteOffset, bmpCompiled.binary.byteLength).getUint32(12, true))
      .toBe(TEXT_HOOK_FLAG_FONT_PRIORITY);
    expect(retromTextHookFontPriority(bmpCompiled.binary)).toBe(true);
    expect(retromTextHookNeedsExtCjk(bmpCompiled.binary)).toBe(false);
    expect(decodeRetromTextHookBinary(bmpCompiled.binary).extCjk).toBe(false);

    // Extended CJK ranges: Ext-A (0x3400..0x4DBF), late URO (0x9FA6..0x9FFF), Compat (0xF900..0xFAFF), Ext-B+ (0x20000..0x3FFFF)
    const extCases = [
      {label: "Ext-A start", text: "测试㐀字"},
      {label: "Ext-A end", text: "测试䶿字"},
      {label: "Late URO", text: "测试龦字"},
      {label: "CJK Compat", text: "测试豈字"},
      {label: "Ext-B 𠮷", text: "测试𠮷字"},
      {label: "Ext-B 𠮟", text: "测试𠮟字"},
      {label: "Compat Supplement", text: "测试丽字"},
      {label: "Ext-G", text: "测试𰀀字"},
    ];
    for (const tc of extCases) {
      expect(needsExtendedCjkFont(tc.text), tc.label).toBe(true);
      const doc = createVnTranslationDocument({
        engine: "rpgmaker-vx-ace",
        sourceDigest: "d".repeat(64),
        extractedAt: "2026-12-26T00:00:00Z",
        speakers: {},
        files: [{
          path: "Data/Map001.rvdata2",
          entries: [{id: "1", kind: "dialogue", original: "テスト", translation: tc.text, origHash: shortOriginalHash("テスト")}],
        }],
      });
      const compiled = compileRetromTextHook(doc)!;
      expect(compiled.json.extCjk, tc.label).toBe(true);
      const flags = new DataView(compiled.binary.buffer, compiled.binary.byteOffset, compiled.binary.byteLength).getUint32(12, true);
      expect(flags, tc.label).toBe(TEXT_HOOK_FLAG_FONT_PRIORITY | TEXT_HOOK_FLAG_EXT_CJK);
      expect(retromTextHookFontPriority(compiled.binary), tc.label).toBe(true);
      expect(retromTextHookNeedsExtCjk(compiled.binary), tc.label).toBe(true);
      expect(decodeRetromTextHookBinary(compiled.binary), tc.label).toEqual(compiled.json);
    }

    // Speaker-only extended CJK also sets TEXT_HOOK_FLAG_EXT_CJK
    const speakerExtDoc = createVnTranslationDocument({
      engine: "rpgmaker-xp",
      sourceDigest: "e".repeat(64),
      extractedAt: "2026-12-26T00:00:00Z",
      speakers: {"ヨシダ": "𠮷田"},
      files: [],
    });
    const speakerCompiled = compileRetromTextHook(speakerExtDoc)!;
    expect(speakerCompiled.json.extCjk).toBe(true);
    expect(retromTextHookNeedsExtCjk(speakerCompiled.binary)).toBe(true);

    // Backwards compatibility: encoding without extCjk produces flags === 1 and decodes extCjk: false
    const legacyBinary = encodeRetromTextHookBinary({
      version: 1,
      fontPriority: true,
      speakers: {},
      byId: {},
      byText: {"New Game": "开始游戏"},
    });
    expect(new DataView(legacyBinary.buffer).getUint32(12, true)).toBe(1);
    expect(retromTextHookNeedsExtCjk(legacyBinary)).toBe(false);
    expect(decodeRetromTextHookBinary(legacyBinary).extCjk).toBe(false);
    expect(wrapPrecompiledRetromTextHook(legacyBinary).json.extCjk).toBe(false);

    // fontPriority=false with extCjk=true produces flags === 2
    const extOnlyBinary = encodeRetromTextHookBinary({
      version: 1,
      fontPriority: false,
      extCjk: true,
      speakers: {},
      byId: {},
      byText: {"New Game": "𠮷开始"},
    });
    expect(new DataView(extOnlyBinary.buffer).getUint32(12, true)).toBe(TEXT_HOOK_FLAG_EXT_CJK);
    expect(retromTextHookFontPriority(extOnlyBinary)).toBe(false);
    expect(retromTextHookNeedsExtCjk(extOnlyBinary)).toBe(true);
    expect(wrapPrecompiledRetromTextHook(extOnlyBinary).json).toMatchObject({fontPriority: false, extCjk: true});
  });

  it("emits optional translation ROM_BLOB for all RPG Maker targets and WOLF without altering romHash", () => {
    const translation = {logicalKey: "translations/zh.rthk", sizeBytes: 1024, sha256: "e".repeat(64)};
    const rpgCases = [
      {targetId: "rpgmaker-2000", engine: "RPG2000", entryFile: "RPG_RT.ldb", files: ["RPG_RT.ldb", "RPG_RT.lmt"], overlay: false},
      {targetId: "rpgmaker-2003", engine: "RPG2003", entryFile: "RPG_RT.ldb", files: ["RPG_RT.ldb", "RPG_RT.lmt"], overlay: false},
      {targetId: "rpgmaker-xp", engine: "RPGXP", entryFile: "Game.ini", files: ["Game.ini", "Data/Scripts.rxdata"], overlay: false},
      {targetId: "rpgmaker-vx", engine: "RPGVX", entryFile: "Game.ini", files: ["Game.ini", "Data/Scripts.rvdata"], overlay: false},
      {targetId: "rpgmaker-vx-ace", engine: "RPGVXACE", entryFile: "Game.ini", files: ["Game.ini", "Data/Scripts.rvdata2"], overlay: false},
      {targetId: "rpgmaker-mv", engine: "RPGMV", entryFile: "www/index.html", files: ["www/index.html", "www/js/rpg_core.js", "www/data/System.json", "www/.retrom/patches/mtool/mtool-translation.json"], overlay: true},
      {targetId: "rpgmaker-mz", engine: "RPGMZ", entryFile: "index.html", files: ["index.html", "js/rmmz_core.js", "data/System.json", ".retrom/patches/mtool/mtool-translation.json"], overlay: true},
    ] as const;

    for (const tc of rpgCases) {
      const files = tc.files.map(f => ({logicalKey: f, name: f.split("/").at(-1)!, sizeBytes: 64, sha256: "4".repeat(64)}));
      const content = {kind: "RPG_MAKER_PROJECT", engine: tc.engine, entryFile: tc.entryFile};
      const base = {
        directory: {platformId: "rpgmaker", defaultCoreId: "rpgmaker", allowedCoreIds: ["rpgmaker"]},
        config: {content},
        files,
        fingerprints: {[`retrom-runtime/${tc.targetId}`]: "f".repeat(64)},
      };
      const plain = prepareRuntime(base);
      const translated = prepareRuntime({...base, translation});
      expect(translated.romHash, tc.targetId).toBe(plain.romHash);
      expect(translated.resources.find(r => r.role === "translation"), tc.targetId).toEqual({
        role: "translation", kind: "ROM_BLOB", ordinal: 0, files: [translation.logicalKey],
      });
      if (tc.overlay) {
        const overlaid = prepareRuntime({
          ...base,
          config: {content, cores: {rpgmaker: {options: {overlayRoot: ".retrom/patches/mtool"}}}},
          translation,
        });
        expect(overlaid.resources.find(r => r.role === "translation"), `${tc.targetId}:overlay`).toBeUndefined();
      }
    }

    const wolfFiles = [
      {logicalKey: "Game.exe", name: "Game.exe", sizeBytes: 64, sha256: "5".repeat(64)},
      {logicalKey: "Data/BasicData/Game.dat", name: "Game.dat", sizeBytes: 64, sha256: "6".repeat(64)},
      {logicalKey: ".retrom/patches/chs/Data/BasicData/Game.dat", name: "Game.dat", sizeBytes: 64, sha256: "7".repeat(64)},
    ];
    const wolfBase = {
      directory: {platformId: "wolf", defaultCoreId: "wolf_web", allowedCoreIds: ["wolf_web"]},
      config: {content: {kind: "WOLF_PROJECT"}, cores: {wolf_web: {options: {textEncoding: "auto"}}}},
      files: wolfFiles,
      fingerprints: {"retrom-runtime/wolf": "f".repeat(64)},
    };
    const wolfPlain = prepareRuntime(wolfBase);
    const wolfTranslated = prepareRuntime({...wolfBase, translation});
    expect(wolfTranslated.romHash).toBe(wolfPlain.romHash);
    expect(wolfTranslated.resources.find(r => r.role === "translation")).toEqual({
      role: "translation", kind: "ROM_BLOB", ordinal: 0, files: [translation.logicalKey],
    });
    const wolfOverlaid = prepareRuntime({
      ...wolfBase,
      config: {content: {kind: "WOLF_PROJECT"}, cores: {wolf_web: {options: {textEncoding: "gbk", overlayRoot: ".retrom/patches/chs"}}}},
      translation,
    });
    expect(wolfOverlaid.resources.find(r => r.role === "translation")).toBeUndefined();
  });
});
