import {describe, expect, it, vi} from "vitest";
import {decodeRpgCheckpoint, encodeRpgCheckpoint} from "../checkpoint.js";
import {RpgGameSaves} from "../rpgmaker/game-saves.js";
import {encodeRetromTextHookBinary} from "../translation/text-hook.js";
import {createRpgWebSaves} from "./game-saves.js";
import {NativeContentFiles} from "./content-files.js";
import {
  installRpgTranslationOverlay,
  parseRpgTranslationOverlay,
  prioritizeScFontFace,
  translateRpgSpeaker,
  translateRpgText,
  type RpgTranslationGlobal,
} from "./translation-overlay.js";
import {rangePolicy} from "../provider/content-policies.js";
import type {ContentSessionAccess} from "../provider/content-inputs.js";
import type {ProgressContentReader} from "../content-io/range-reader.js";

const policy = rangePolicy("ASYNC", 64 * 1024 * 1024);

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

describe("RPG Maker MTool translation overlay", () => {
  it("translates exact, trimmed, escape-segmented, and multiline RPG Maker strings", () => {
    const overlay = parseRpgTranslationOverlay(new TextEncoder().encode(JSON.stringify({
      "ニューゲーム": "开始游戏",
      "セリアの中で理性と本能の狭間で揺れ動く。": "塞莉娅在理性与本能之间摇摆不定。",
      "「なっ！恥ずかしいよ…っ…！」": "「什！好害羞啊……！……！」",
      "【リゼ】": "【莉泽】",
      "「ザリガニ釣りに行ってくるんじゃなかったの？\n\u3000忘れ物？」": "「你不是说去钓小龙虾了吗？\n\u3000忘东西了？」",
      "はぁはぁ……ありがとう、助かったよ。": "哈……哈……谢谢，得救了。",
      "これだと費用は": "这样的话费用就是",
      "になるね。": "呢。",
      "強化するかい？": "要强化吗？",
      "「ひっ……いやぁ……！」": "「呀……不要啊……！」",
      "\\C[6]シドゥ\\C[0]\\": "\\C[6]西杜\\C[0]\\",
      "！\u3000今すぐ生徒指導室に来なさい」": "！  现在立刻到学生指导室来。」",
      "生徒": "学生",
      "「はいってます」": "「我进来了。」",
      "今は使用できません": "现在无法使用",
      "unchanged": "unchanged",
    })).buffer)!;
    const dict = overlay.dict;
    expect(overlay.speakers.size).toBe(0);
    expect(overlay.fontPriority).toBe(false);

    expect(dict.has("unchanged")).toBe(false);
    expect(translateRpgText("ニューゲーム", dict)).toBe("开始游戏");
    expect(translateRpgText("セリアの中で理性と本能の狭間で揺れ動く。\u3000", dict))
      .toBe("塞莉娅在理性与本能之间摇摆不定。\u3000");
    expect(translateRpgText("【\\C[6]\\N[1]\\C[0]】「なっ！恥ずかしいよ…っ…！」", dict))
      .toBe("【\\C[6]\\N[1]\\C[0]】「什！好害羞啊……！……！」");
    expect(translateRpgText("【\\C[6]\\N[1]\\C[0]\\】「ひっ……いやぁ……！」\n\n\n", dict))
      .toBe("【\\C[6]\\N[1]\\C[0]\\】「呀……不要啊……！」\n\n\n");
    expect(translateRpgText("【\\C[6]シドゥ\\C[0]\\】「\\N[1]！\u3000今すぐ生徒指導室に来なさい」", dict))
      .toBe("【\\C[6]西杜\\C[0]\\】「\\N[1]！  现在立刻到学生指导室来。」");
    expect(translateRpgText("【生徒】「はいってます」", dict))
      .toBe("【学生】「我进来了。」");
    expect(translateRpgText("■\n\\ac今は使用できません", dict))
      .toBe("■\n\\ac现在无法使用");
    expect(translateRpgText("【リゼ】\n\\SE[magao]「ザリガニ釣りに行ってくるんじゃなかったの？\n\u3000忘れ物？」", dict))
      .toBe("【莉泽】\n\\SE[magao]「你不是说去钓小龙虾了吗？\n\u3000忘东西了？」");
    expect(translateRpgText("はぁはぁ……ありがとう、助かったよ。\\|\\^", dict))
      .toBe("哈……哈……谢谢，得救了。\\|\\^");
    expect(translateRpgText("これだと費用は \\C[17]\\V[918]\\G\\C[0] になるね。\n強化するかい？\n\\$", dict))
      .toBe("这样的话费用就是 \\C[17]\\V[918]\\G\\C[0] 呢。\n要强化吗？\n\\$");
  });

  it("rejects malformed translation overlay payloads", () => {
    expect(parseRpgTranslationOverlay(null)).toBeNull();
    expect(() => parseRpgTranslationOverlay(new ArrayBuffer(0))).toThrow("RPG_TRANSLATION_OVERLAY_INVALID");
    expect(() => parseRpgTranslationOverlay(new TextEncoder().encode("[]").buffer)).toThrow("RPG_TRANSLATION_OVERLAY_INVALID");
    expect(() => parseRpgTranslationOverlay(new TextEncoder().encode(JSON.stringify({a: 123})).buffer)).toThrow("RPG_TRANSLATION_OVERLAY_INVALID");
    expect(() => parseRpgTranslationOverlay(new TextEncoder().encode("RTXTTHK1broken").buffer)).toThrow("RPG_TRANSLATION_OVERLAY_INVALID");
  });

  it("decodes RTXTTHK1 binaries, prioritizes speakers, translates old-save actor names, and prepends SC fonts", () => {
    const binary = encodeRetromTextHookBinary({
      version: 1,
      fontPriority: true,
      speakers: {
        "リゼ": "莉泽",
        "ハロルド": "哈罗德",
        "シドゥ": "西杜",
      },
      byId: {},
      byText: {
        "リゼ": "里泽（文本表不应覆盖说话人表）",
        "リード": "里德",
        "「こんにちは」": "「你好，HP恢复50% (Potion+1)」",
        "鬱と齉と𠮷": "郁、齉与𠮷",
      },
    });
    const overlay = parseRpgTranslationOverlay(binary.slice().buffer)!;
    expect(overlay.fontPriority).toBe(true);
    expect(overlay.speakers.get("リゼ")).toBe("莉泽");
    expect(overlay.dict.get("鬱と齉と𠮷")).toBe("郁、齉与𠮷");

    // Speaker table wins over byText in speaker lookups and 【...】 prefixes
    expect(translateRpgSpeaker("リゼ", overlay.dict, overlay.speakers)).toBe("莉泽");
    expect(translateRpgSpeaker("【リゼ】", overlay.dict, overlay.speakers)).toBe("【莉泽】");
    expect(translateRpgSpeaker("リード", overlay.dict, overlay.speakers)).toBe("里德");
    expect(translateRpgText("【リゼ】「こんにちは」", overlay.dict, overlay.speakers))
      .toBe("【莉泽】「你好，HP恢复50% (Potion+1)」");
    expect(translateRpgText("【\\C[6]シドゥ\\C[0]】「こんにちは」", overlay.dict, overlay.speakers))
      .toBe("【\\C[6]西杜\\C[0]】「你好，HP恢复50% (Potion+1)」");

    // Font priority prepends SC font stack before GameFont / rmmz-mainfont without breaking numeric/icon fonts
    expect(prioritizeScFontFace("GameFont")).toMatch(/^"Noto Sans SC", .+, GameFont$/u);
    expect(prioritizeScFontFace("rmmz-mainfont, Verdana, sans-serif")).toMatch(/^"Noto Sans SC", .+, rmmz-mainfont, Verdana, sans-serif$/u);
    expect(prioritizeScFontFace("rmmz-numberfont, rmmz-mainfont")).toBe("rmmz-numberfont, rmmz-mainfont");
    expect(prioritizeScFontFace("CustomIconFont")).toBe("CustomIconFont");
    const alreadyPrioritized = prioritizeScFontFace("GameFont");
    expect(prioritizeScFontFace(alreadyPrioritized)).toBe(alreadyPrioritized);

    // Runtime hooks: actorName/partyMemberName read-only translation for old JP saves + SC font hooks
    const savedActor = {_name: "ハロルド"};
    const savedPartyMember = {_name: "リード"};
    const globalObj = {
      DataManager: {onLoad: vi.fn()},
      Game_Message: {
        prototype: {
          _speaker: "",
          setSpeakerName(name: string) {this._speaker = name;},
        },
      },
      Game_System: {
        prototype: {
          mainFontFace() {return "rmmz-mainfont, Verdana, sans-serif";},
        },
      },
      Window_NameBox: {
        prototype: {
          _name: "",
          setName(name: string) {this._name = name;},
        },
      },
      Window_Base: {
        prototype: {
          actorName(n: number) {return n === 1 ? savedActor._name : "";},
          partyMemberName(n: number) {return n === 1 ? savedPartyMember._name : "";},
          standardFontFace() {return "GameFont";},
          convertEscapeCharacters(text: string) {return text;},
        },
      },
      Bitmap: {
        prototype: {
          fontFace: "GameFont",
          fontItalic: false,
          fontSize: 28,
          _makeFontNameText() {
            return `${this.fontItalic ? "Italic " : ""}${this.fontSize}px ${this.fontFace}`;
          },
        },
      },
      Graphics: {
        isFontLoaded: vi.fn((name: string) => name === "GameFont"),
      },
    };

    const restore = installRpgTranslationOverlay(globalObj as unknown as RpgTranslationGlobal, overlay);
    // Speakers + idempotency (MZ passes Game_Message speaker into Window_NameBox.setName)
    globalObj.Game_Message.prototype.setSpeakerName("リゼ");
    expect(globalObj.Game_Message.prototype._speaker).toBe("莉泽");
    globalObj.Window_NameBox.prototype.setName(globalObj.Game_Message.prototype._speaker);
    expect(globalObj.Window_NameBox.prototype._name).toBe("莉泽");

    // Read-only old-save actorName & partyMemberName
    expect(globalObj.Window_Base.prototype.actorName(1)).toBe("哈罗德");
    expect(globalObj.Window_Base.prototype.partyMemberName(1)).toBe("里德");
    expect(globalObj.Window_Base.prototype.actorName(99)).toBe("");
    expect(savedActor._name).toBe("ハロルド");
    expect(savedPartyMember._name).toBe("リード");

    // SC font priority (PREPEND) on MV, MZ, and Bitmap._makeFontNameText
    expect(globalObj.Window_Base.prototype.standardFontFace()).toMatch(/^"Noto Sans SC", .+, GameFont$/u);
    expect(globalObj.Game_System.prototype.mainFontFace()).toMatch(/^"Noto Sans SC", .+, rmmz-mainfont, Verdana, sans-serif$/u);
    expect(globalObj.Bitmap.prototype._makeFontNameText()).toMatch(/^28px "Noto Sans SC", .+, GameFont$/u);
    const italicMzBitmap = Object.assign(Object.create(globalObj.Bitmap.prototype), {
      fontFace: "rmmz-mainfont, sans-serif",
      fontItalic: true,
      fontSize: 24,
    });
    expect(italicMzBitmap._makeFontNameText()).toMatch(/^Italic 24px "Noto Sans SC", .+, rmmz-mainfont, sans-serif$/u);
    const numberBitmap = Object.assign(Object.create(globalObj.Bitmap.prototype), {
      fontFace: "rmmz-numberfont, rmmz-mainfont",
      fontItalic: false,
      fontSize: 20,
    });
    expect(numberBitmap._makeFontNameText()).toBe("20px rmmz-numberfont, rmmz-mainfont");
    // Graphics.isFontLoaded('GameFont') remains untouched
    expect(globalObj.Graphics.isFontLoaded("GameFont")).toBe(true);

    restore();
    expect(globalObj.Window_Base.prototype.standardFontFace()).toBe("GameFont");
    expect(globalObj.Game_System.prototype.mainFontFace()).toBe("rmmz-mainfont, Verdana, sans-serif");
    expect(globalObj.Bitmap.prototype._makeFontNameText()).toBe("28px GameFont");
    expect(globalObj.Window_Base.prototype.actorName(1)).toBe("ハロルド");
  });

  it("prevents double-translation (A -> B, B -> C) across DataManager.onLoad and drawText/drawTextEx", () => {
    const binary = encodeRetromTextHookBinary({
      version: 1,
      fontPriority: true,
      speakers: {
        "リゼ": "莉泽B",
        "莉泽B": "二次说话人污染C",
      },
      byId: {},
      byText: {
        "コンティニュー": "继续进度B",
        "继续进度B": "二次污染错误C",
      },
    });
    const overlay = parseRpgTranslationOverlay(binary.slice().buffer)!;
    const drawn: string[] = [];
    const globalObj = {
      DataManager: {onLoad: vi.fn()},
      Game_Message: {
        prototype: {
          _speaker: "",
          setSpeakerName(name: string) {this._speaker = name;},
        },
      },
      Window_NameBox: {
        prototype: {
          _name: "",
          setName(name: string) {this._name = name;},
        },
      },
      Window_Base: {
        prototype: {
          drawText(text: string) {drawn.push(text);},
          convertEscapeCharacters(text: string) {return text;},
        },
      },
      $dataSystem: {
        gameTitle: "Test",
        currencyUnit: "G",
        terms: {commands: ["ニューゲーム", "コンティニュー"], messages: {}},
      },
    };
    const restore = installRpgTranslationOverlay(globalObj as unknown as RpgTranslationGlobal, overlay);
    try {
      globalObj.DataManager.onLoad(globalObj.$dataSystem);
      expect(globalObj.$dataSystem.terms.commands[1]).toBe("继续进度B");

      // Re-rendering the already-translated command via drawText (exact & whitespace-padded) must NOT re-translate to C
      globalObj.Window_Base.prototype.drawText(globalObj.$dataSystem.terms.commands[1]);
      globalObj.Window_Base.prototype.drawText(`  ${globalObj.$dataSystem.terms.commands[1]}  `);
      expect(drawn).toEqual(["继续进度B", "  继续进度B  "]);

      // Same idempotency for speakers passed from Game_Message -> Window_NameBox
      globalObj.Game_Message.prototype.setSpeakerName("リゼ");
      expect(globalObj.Game_Message.prototype._speaker).toBe("莉泽B");
      globalObj.Window_NameBox.prototype.setName(globalObj.Game_Message.prototype._speaker);
      expect(globalObj.Window_NameBox.prototype._name).toBe("莉泽B");
    } finally {
      restore();
    }
  });

  it("translates per-line exact entries containing inline escape codes in multi-line dialogue before cross-line escape splitting", () => {
    const dict = new Map([
      ["今日は昇格試験の日だってのに", "今天可是晋升考试的日子啊"],
      ["遅れたら、失格になるぞ！", "迟到了就会取消资格哦！"],
      ["もう先に行こうぜ、\\c[1]\\n[2]\\c[0]！", "我们先走吧，\\c[1]\\n[2]\\c[0]！"],
      ["うん、\\c[1]\\n[3]\\c[0]は先に行ってて。", "嗯，\\c[1]\\n[3]\\c[0]你先过去吧。"],
      ["準備できたらすぐに行くから。", "我准备好就立刻过来。"],
      ["ほら、道具袋も確認しないと。", "呐，道具袋也得确认一下。"],
    ]);

    expect(translateRpgText(
      "今日は昇格試験の日だってのに\n遅れたら、失格になるぞ！\nもう先に行こうぜ、\\c[1]\\n[2]\\c[0]！",
      dict,
    )).toBe("今天可是晋升考试的日子啊\n迟到了就会取消资格哦！\n我们先走吧，\\c[1]\\n[2]\\c[0]！");

    expect(translateRpgText(
      "うん、\\c[1]\\n[3]\\c[0]は先に行ってて。\n準備できたらすぐに行くから。\nほら、道具袋も確認しないと。",
      dict,
    )).toBe("嗯，\\c[1]\\n[3]\\c[0]你先过去吧。\n我准备好就立刻过来。\n呐，道具袋也得确认一下。");
  });

  it("keeps UTF-16 surrogate pairs intact in MV processNormalCharacter and includes Linux SC fallback fonts", () => {
    expect(prioritizeScFontFace("GameFont")).toContain('"WenQuanYi Micro Hei", "Droid Sans Fallback", GameFont');

    const drawnChars: Array<{text: string; x: number; y: number; maxWidth: number; height: number}> = [];
    const bmpCalls: string[] = [];
    const globalObj = {
      Window_Base: {
        prototype: {
          textWidth(ch: string) {return ch === "𠮷" ? 28 : 24;},
          contents: {
            drawText(text: string, x: number, y: number, maxWidth: number, height: number) {
              drawnChars.push({text, x, y, maxWidth, height});
            },
          },
          processNormalCharacter(textState: {text: string; index: number; x: number; y: number; height: number}) {
            const c = textState.text[textState.index++];
            bmpCalls.push(c);
            const w = this.textWidth(c);
            this.contents.drawText(c, textState.x, textState.y, w * 2, textState.height);
            textState.x += w;
          },
        },
      },
    };
    const restore = installRpgTranslationOverlay(
      globalObj as unknown as RpgTranslationGlobal,
      {dict: new Map([["吉野家", "𠮷野家"]]), speakers: new Map(), fontPriority: true},
    );
    try {
      const state = {text: "𠮷野家", index: 0, x: 0, y: 10, height: 36};
      while (state.index < state.text.length) {
        globalObj.Window_Base.prototype.processNormalCharacter(state);
      }
      expect(drawnChars).toEqual([
        {text: "𠮷", x: 0, y: 10, maxWidth: 56, height: 36},
        {text: "野", x: 28, y: 10, maxWidth: 48, height: 36},
        {text: "家", x: 52, y: 10, maxWidth: 48, height: 36},
      ]);
      expect(bmpCalls).toEqual(["野", "家"]);
      expect(state.x).toBe(76);
    } finally {
      restore();
    }
  });

  it("translates only display fields without mutating note, event names, or scripts", () => {
    const dict = new Map([
      ["魔法学園", "魔法学园"],
      ["ニューゲーム", "开始游戏"],
      ["ポーション", "药水"],
      ["HPを回復する", "恢复HP"],
      ["危険なタグ", "不应被修改"],
      ["宿屋", "旅店"],
      ["【リゼ】", "【莉泽】"],
      ["こんにちは\n世界", "你好\n世界"],
      ["はい", "是"],
    ]);
    const drawn: string[] = [];
    const drawnEx: string[] = [];
    const globalObj = {
      DataManager: {onLoad: vi.fn()},
      Game_Message: {
        prototype: {
          _texts: ["こんにちは", "世界"],
          _speaker: "",
          _choices: [] as string[],
          allText() {return this._texts.join("\n");},
          setSpeakerName(name: string) {this._speaker = name;},
          setChoices(choices: string[]) {this._choices = choices;},
        },
      },
      Window_NameBox: {
        prototype: {
          _name: "",
          setName(name: string) {this._name = name;},
        },
      },
      Window_Base: {
        prototype: {
          convertEscapeCharacters(text: string) {return text;},
          drawText(text: string) {drawn.push(text);},
          drawTextEx(text: string) {
            drawnEx.push(text);
            this.drawText(text);
          },
        },
      },
      $dataSystem: {gameTitle: "魔法学園", currencyUnit: "G", terms: {commands: ["ニューゲーム"], messages: {}}},
      $dataItems: [null, {id: 1, name: "ポーション", description: "HPを回復する", note: "<tag:危険なタグ>"}],
      $dataMap: {displayName: "宿屋", note: "危険なタグ", events: [null, {id: 1, name: "危険なタグ"}]},
    };

    const restore = installRpgTranslationOverlay(globalObj as unknown as RpgTranslationGlobal, dict);
    globalObj.DataManager.onLoad(globalObj.$dataSystem);
    globalObj.DataManager.onLoad(globalObj.$dataItems);
    globalObj.DataManager.onLoad(globalObj.$dataMap);

    expect(globalObj.$dataSystem.gameTitle).toBe("魔法学园");
    expect(globalObj.$dataSystem.terms.commands[0]).toBe("开始游戏");
    expect(globalObj.$dataItems[1]!.name).toBe("药水");
    expect(globalObj.$dataItems[1]!.description).toBe("恢复HP");
    expect(globalObj.$dataItems[1]!.note).toBe("<tag:危険なタグ>");
    expect(globalObj.$dataMap.displayName).toBe("旅店");
    expect(globalObj.$dataMap.note).toBe("危険なタグ");
    expect(globalObj.$dataMap.events[1]!.name).toBe("危険なタグ");

    expect(globalObj.Game_Message.prototype.allText()).toBe("你好\n世界");
    globalObj.Game_Message.prototype.setSpeakerName("【リゼ】");
    expect(globalObj.Game_Message.prototype._speaker).toBe("【莉泽】");
    globalObj.Game_Message.prototype.setChoices(["はい"]);
    expect(globalObj.Game_Message.prototype._choices).toEqual(["是"]);

    globalObj.Window_NameBox.prototype.setName("【リゼ】");
    expect(globalObj.Window_NameBox.prototype._name).toBe("【莉泽】");
    expect(globalObj.Window_Base.prototype.convertEscapeCharacters("こんにちは\n世界")).toBe("你好\n世界");
    globalObj.Window_Base.prototype.drawText("ニューゲーム");
    globalObj.Window_Base.prototype.drawTextEx("ポーション");
    expect(drawn).toEqual(["开始游戏", "药水"]);
    expect(drawnEx).toEqual(["药水"]);

    restore();
  });

  it("keeps translation overlay invisible in original mode and loads it only when overlayRoot is active", async () => {
    const dictBytes = new TextEncoder().encode(JSON.stringify({"戦う": "战斗"}));
    const htmlBytes = new TextEncoder().encode("<html></html>");
    const indexPayload = {
      schemaVersion: 1,
      files: [
        {path: "www/index.html", sizeBytes: htmlBytes.byteLength, url: "https://game.test/www/index.html", mediaType: "text/html"},
        {
          path: "www/.retrom/patches/mtool/mtool-translation.json",
          sizeBytes: dictBytes.byteLength,
          url: "https://game.test/dict.json",
          mediaType: "application/json",
        },
      ],
    };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify(indexPayload), {
      status: 200,
      headers: {"content-type": "application/json"},
    }));
    const resource = {
      role: "game" as const,
      ordinal: 0,
      kind: "NATIVE_WEB" as const,
      entryUrl: "https://game.test/www/index.html",
      entryFile: "www/index.html",
      contentDigest: "c".repeat(64),
      indexUrl: "https://game.test/index.json",
      origin: "https://isolated.test",
      bridgeUrl: "https://game.test/bridge.js",
    };
    try {
      const originalFiles = new NativeContentFiles(memorySession({
        "https://game.test/www/index.html": htmlBytes,
        "https://game.test/dict.json": dictBytes,
      }), policy);
      await originalFiles.load(resource, false, null);
      expect(await originalFiles.prepareRpgTranslationOverlay()).toBeNull();
      expect((await originalFiles.request({type: "STAT", path: "www/mtool-translation.json"})).status).toBe(404);
      await originalFiles.close();

      const patchedFiles = new NativeContentFiles(memorySession({
        "https://game.test/www/index.html": htmlBytes,
        "https://game.test/dict.json": dictBytes,
      }), policy);
      await patchedFiles.load(resource, false, ".retrom/patches/mtool");
      const loaded = await patchedFiles.prepareRpgTranslationOverlay();
      expect(loaded).not.toBeNull();
      expect(JSON.parse(new TextDecoder().decode(new Uint8Array(loaded!)))).toEqual({"戦う": "战斗"});
      await patchedFiles.close();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("isolates checkpoint save identity between original and patched overlayRoot", async () => {
    const entry = {
      store: "LOCAL_STORAGE" as const,
      key: "RPG File1",
      mediaType: "application/octet-stream" as const,
      data: new TextEncoder().encode("save-data"),
    };
    const originalBytes = await encodeRpgCheckpoint({engine: "RPGMV", entries: [entry]});
    const patchedBytes = await encodeRpgCheckpoint({engine: "RPGMV", overlayRoot: ".retrom/patches/mtool", entries: [entry]});

    await expect(decodeRpgCheckpoint(originalBytes, "RPGMV", null)).resolves.toMatchObject({engine: "RPGMV"});
    await expect(decodeRpgCheckpoint(patchedBytes, "RPGMV", ".retrom/patches/mtool")).resolves.toMatchObject({
      engine: "RPGMV", overlayRoot: ".retrom/patches/mtool",
    });
    // Cross-scheme restore must fail closed
    await expect(decodeRpgCheckpoint(originalBytes, "RPGMV", ".retrom/patches/mtool")).rejects.toThrow("RPG_CHECKPOINT_INVALID");
    await expect(decodeRpgCheckpoint(patchedBytes, "RPGMV", null)).rejects.toThrow("RPG_CHECKPOINT_INVALID");
    await expect(decodeRpgCheckpoint(patchedBytes, "RPGMV", ".retrom/patches/other")).rejects.toThrow("RPG_CHECKPOINT_INVALID");

    const saves = new RpgGameSaves("RPGMV", () => [entry], null, () => true, ".retrom/patches/mtool");
    const captured = await saves.capture();
    await expect(decodeRpgCheckpoint(captured.bytes, "RPGMV", ".retrom/patches/mtool")).resolves.toBeDefined();
    await expect(decodeRpgCheckpoint(captured.bytes, "RPGMV", null)).rejects.toThrow("RPG_CHECKPOINT_INVALID");

    const storageMap = new Map<string, string>();
    const fakeStorage = {
      get length() {return storageMap.size;},
      clear() {storageMap.clear();},
      key(i: number) {return [...storageMap.keys()][i] ?? null;},
      getItem(k: string) {return storageMap.get(k) ?? null;},
      setItem(k: string, v: string) {storageMap.set(k, v);},
      removeItem(k: string) {storageMap.delete(k);},
    } as Storage;
    expect(() => createRpgWebSaves({localStorage: fakeStorage}, "RPGMV", {
      engine: "RPGMV",
      entries: [{store: "LOCAL_STORAGE", key: "RPG File1", mediaType: "application/octet-stream", data: entry.data.slice().buffer}],
    }, null, ".retrom/patches/mtool")).toThrow("RPG_GAME_SAVE_INVALID");
  });
});
