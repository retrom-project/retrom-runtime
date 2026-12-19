import {describe, it} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import {normalizeContent} from "./runtime-normalize-content.mjs";
import {configureRuntime, isKirikiriPatchManifest, prepareRuntime, projectLaunchOptions} from "../dist/runtime/index.js";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function sampleSystemJson() {
  return JSON.stringify({
    gameTitle: "魔法学園のテスト",
    currencyUnit: "G",
    terms: {
      basic: ["レベル", "Lv", "HP", "HP", "MP", "MP", "TP", "TP", "経験値", "EXP"],
      commands: [
        "戦う", "逃げる", "攻撃", "防御", "アイテム", "スキル", "装備", "ステータス",
        "並び替え", "セーブ", "ゲーム終了", "オプション", "武器", "防具", "大事なもの",
        "装備", "最強装備", "全て外す", "ニューゲーム", "コンティニュー", null, "タイトルへ",
        "やめる", null, "購入する", "売却する",
      ],
      params: ["最大HP", "最大MP", "攻撃力", "防御力"],
      messages: {alwaysDash: "常時ダッシュ", commandRemember: "コマンド記憶", bgmVolume: "BGM 音量"},
    },
  });
}

function sampleMtoolDict(extra = {}) {
  const dict = {
    "魔法学園のテスト": "魔法学园测试",
    "戦う": "战斗",
    "逃げる": "逃跑",
    "攻撃": "攻击",
    "防御": "防御",
    "アイテム": "道具",
    "スキル": "技能",
    "装備": "装备",
    "ステータス": "状态",
    "並び替え": "整队",
    "セーブ": "存档",
    "ゲーム終了": "结束游戏",
    "オプション": "选项",
    "武器": "武器",
    "防具": "防具",
    "大事なもの": "重要物品",
    "最強装備": "最强装备",
    "全て外す": "全部卸下",
    "ニューゲーム": "开始游戏",
    "コンティニュー": "继续游戏",
    "タイトルへ": "回到标题",
    "やめる": "取消",
    "購入する": "购买",
    "売却する": "出售",
    "常時ダッシュ": "始终冲刺",
    "コマンド記憶": "记住指令",
    "同じ文字列": "同じ文字列",
    ...extra,
  };
  for (let index = 1; index <= 40; index++) {
    dict[`テスト会話メッセージ${index}`] = `测试对话文本内容第${index}条，包含足够的中文字符用于语言识别`;
  }
  return JSON.stringify(dict);
}

async function createFixture(entries) {
  const root = await mkdtemp(join(tmpdir(), "retrom-mtool-test-"));
  const sourceRoot = join(root, "src");
  const outputRoot = join(root, "out");
  await mkdir(sourceRoot, {recursive: true});
  const files = [];
  const locators = {};
  for (const [logicalKey, content] of Object.entries(entries)) {
    const abs = join(sourceRoot, logicalKey);
    await mkdir(dirname(abs), {recursive: true});
    const bytes = typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content);
    await writeFile(abs, bytes);
    files.push({logicalKey, name: logicalKey, sizeBytes: bytes.length, sha256: sha256(bytes)});
    locators[logicalKey] = {path: abs, offset: 0, sizeBytes: bytes.length};
  }
  return {root, outputRoot, files, locators};
}

async function collectManifestEvidence(normalizedFiles) {
  const evidence = {};
  for (const file of normalizedFiles) {
    if (isKirikiriPatchManifest(file.logicalKey)) {
      evidence[file.logicalKey] = {text: await readFile(file.path, "utf8")};
    }
  }
  return evidence;
}

const mvFingerprint = {"retrom-runtime/rpgmaker-mv": "a".repeat(64)};
const mzFingerprint = {"retrom-runtime/rpgmaker-mz": "b".repeat(64)};

describe("rpgmaker-mtool normalizer", () => {
  it("detects RPGMZ root MTool JSON, writes canonical .retrom patch, and auto-selects it", async () => {
    const fixture = await createFixture({
      "index.html": "<html></html>",
      "js/rmmz_core.js": "// mz",
      "data/System.json": sampleSystemJson(),
      "翻译文件.json": sampleMtoolDict(),
    });
    try {
      const result = await normalizeContent({
        platformId: "rpgmaker",
        files: fixture.files,
        locators: fixture.locators,
        outputRoot: fixture.outputRoot,
      });
      assert.ok(result.normalization);
      const manifestEntry = result.files.find(file => file.logicalKey === ".retrom/launches/mtool.json");
      const dictEntry = result.files.find(file => file.logicalKey === ".retrom/patches/mtool/mtool-translation.json");
      assert.ok(manifestEntry, "expected .retrom/launches/mtool.json");
      assert.ok(dictEntry, "expected .retrom/patches/mtool/mtool-translation.json");
      assert.ok(result.files.some(file => file.logicalKey === "翻译文件.json"), "original MTool JSON must stay preserved");

      const cleanedDict = JSON.parse(await readFile(dictEntry.path, "utf8"));
      assert.equal(cleanedDict["ニューゲーム"], "开始游戏");
      assert.equal(Object.hasOwn(cleanedDict, "同じ文字列"), false, "identity entries must be stripped");

      const evidence = await collectManifestEvidence(result.files);
      const runtimeFiles = result.files.map(({logicalKey, name, sizeBytes, sha256: hash}) => ({logicalKey, name, sizeBytes, sha256: hash}));
      const config = configureRuntime({platformId: "rpgmaker", coreIds: ["rpgmaker"], files: runtimeFiles, evidence});
      assert.deepEqual(config, {
        content: {kind: "RPG_MAKER_PROJECT", entryFile: "index.html", engine: "RPGMZ"},
        cores: {rpgmaker: {options: {overlayRoot: ".retrom/patches/mtool"}}},
      });

      const launches = projectLaunchOptions({files: runtimeFiles, evidence, configuration: config});
      assert.equal(launches.selectedId, ".retrom/patches/mtool");
      assert.deepEqual(launches.items.map(item => [item.id, item.label]), [
        ["original", "原版资源"],
        [".retrom/patches/mtool", "中文翻译补丁（MTool）"],
      ]);

      const preparedPatched = prepareRuntime({
        directory: {platformId: "rpgmaker", defaultCoreId: "rpgmaker", allowedCoreIds: ["rpgmaker"]},
        config,
        files: runtimeFiles,
        fingerprints: mzFingerprint,
      });
      assert.equal(preparedPatched.targetOptions.overlayRoot, ".retrom/patches/mtool");
      assert.ok(preparedPatched.resources[0].files.includes(".retrom/patches/mtool/mtool-translation.json"));

      const preparedOriginal = prepareRuntime({
        directory: {platformId: "rpgmaker", defaultCoreId: "rpgmaker", allowedCoreIds: ["rpgmaker"]},
        config: launches.items[0].configuration,
        files: runtimeFiles,
        fingerprints: mzFingerprint,
      });
      assert.deepEqual(preparedOriginal.targetOptions, {});
      assert.equal(preparedOriginal.resources[0].files.some(path => path.includes(".retrom/")), false);
    } finally {
      await rm(fixture.root, {recursive: true, force: true});
    }
  });

  it("detects RPGMV MTool JSON placed beside www/ and emits under www/.retrom/", async () => {
    const commentedDict = sampleMtoolDict({"http://example.com": "https://example.com/zh"})
      .replace(/^\{/u, "{\n/// translator note\n/* block note */\n")
      .replace(/\}$/u, ",\n}");
    const fixture = await createFixture({
      "gameUC.json": commentedDict,
      "www/index.html": "<html></html>",
      "www/js/rpg_core.js": "// mv",
      "www/data/System.json": sampleSystemJson(),
    });
    try {
      const result = await normalizeContent({
        platformId: "rpgmaker",
        files: fixture.files,
        locators: fixture.locators,
        outputRoot: fixture.outputRoot,
      });
      assert.ok(result.normalization);
      const manifestEntry = result.files.find(file => file.logicalKey === "www/.retrom/launches/mtool.json");
      const dictEntry = result.files.find(file => file.logicalKey === "www/.retrom/patches/mtool/mtool-translation.json");
      assert.ok(manifestEntry && dictEntry);
      const manifestObj = JSON.parse(await readFile(manifestEntry.path, "utf8"));
      assert.equal(manifestObj.overlayRoot, "www/.retrom/patches/mtool");
      assert.equal(Object.hasOwn(manifestObj, "sourceFiles"), false, "parent-dir source file should be omitted from project-scoped sourceFiles");

      const evidence = await collectManifestEvidence(result.files);
      const runtimeFiles = result.files.map(({logicalKey, name, sizeBytes, sha256: hash}) => ({logicalKey, name, sizeBytes, sha256: hash}));
      const config = configureRuntime({platformId: "rpgmaker", coreIds: ["rpgmaker"], files: runtimeFiles, evidence});
      assert.deepEqual(config, {
        content: {kind: "RPG_MAKER_PROJECT", entryFile: "www/index.html", engine: "RPGMV"},
        cores: {rpgmaker: {options: {overlayRoot: ".retrom/patches/mtool"}}},
      });
      const prepared = prepareRuntime({
        directory: {platformId: "rpgmaker", defaultCoreId: "rpgmaker", allowedCoreIds: ["rpgmaker"]},
        config,
        files: runtimeFiles,
        fingerprints: mvFingerprint,
      });
      assert.equal(prepared.targetOptions.overlayRoot, ".retrom/patches/mtool");
      assert.ok(prepared.resources[0].files.includes("www/.retrom/patches/mtool/mtool-translation.json"));
    } finally {
      await rm(fixture.root, {recursive: true, force: true});
    }
  });

  it("ignores non-MTool JSON files and keeps ordinary RPGMV/MZ projects untouched", async () => {
    const untranslated = Object.fromEntries(Array.from({length: 60}, (_, i) => [`key_${i}`, `key_${i}`]));
    const unrelated = Object.fromEntries(Array.from({length: 80}, (_, i) => [`other_${i}`, `值_${i}`]));
    const fixture = await createFixture({
      "index.html": "<html></html>",
      "js/rmmz_core.js": "// mz",
      "data/System.json": sampleSystemJson(),
      "package.json": JSON.stringify({name: "game", main: "index.html", scripts: {a: "b"}}),
      "config.json": JSON.stringify({nested: {a: 1}, list: [1, 2, 3]}),
      "untranslated.json": JSON.stringify(untranslated),
      "unrelated.json": JSON.stringify(unrelated),
    });
    try {
      const result = await normalizeContent({
        platformId: "rpgmaker",
        files: fixture.files,
        locators: fixture.locators,
        outputRoot: fixture.outputRoot,
      });
      assert.equal(result.normalization, undefined);
      const runtimeFiles = fixture.files;
      const config = configureRuntime({platformId: "rpgmaker", coreIds: ["rpgmaker"], files: runtimeFiles});
      assert.deepEqual(config, {content: {kind: "RPG_MAKER_PROJECT", entryFile: "index.html", engine: "RPGMZ"}});
      assert.deepEqual(projectLaunchOptions({files: runtimeFiles, configuration: config}), {items: [], selectedId: ""});
    } finally {
      await rm(fixture.root, {recursive: true, force: true});
    }
  });

  it("requires explicit launch selection when multiple MTool dictionaries exist", async () => {
    const fixture = await createFixture({
      "index.html": "<html></html>",
      "js/rmmz_core.js": "// mz",
      "data/System.json": sampleSystemJson(),
      "chs_v1.json": sampleMtoolDict({"差分": "版本一"}),
      "chs_v2.json": sampleMtoolDict({"差分": "版本二"}),
    });
    try {
      const result = await normalizeContent({
        platformId: "rpgmaker",
        files: fixture.files,
        locators: fixture.locators,
        outputRoot: fixture.outputRoot,
      });
      assert.ok(result.normalization);
      const manifests = result.files.filter(file => isKirikiriPatchManifest(file.logicalKey));
      assert.equal(manifests.length, 2);
      const evidence = await collectManifestEvidence(result.files);
      const runtimeFiles = result.files.map(({logicalKey, name, sizeBytes, sha256: hash}) => ({logicalKey, name, sizeBytes, sha256: hash}));
      assert.throws(
        () => configureRuntime({platformId: "rpgmaker", coreIds: ["rpgmaker"], files: runtimeFiles, evidence}),
        error => error?.code === "RUNTIME_LAUNCH_REQUIRED",
      );
      const launches = projectLaunchOptions({
        files: runtimeFiles,
        evidence,
        configuration: {content: {kind: "RPG_MAKER_PROJECT", entryFile: "index.html", engine: "RPGMZ"}},
      });
      assert.equal(launches.items.length, 3);
      assert.equal(launches.selectedId, "original");
    } finally {
      await rm(fixture.root, {recursive: true, force: true});
    }
  });

  it("fails closed on orphan overlay files without a verified manifest", async () => {
    const dictBytes = Buffer.from(JSON.stringify({"戦う": "战斗"}));
    const files = [
      {logicalKey: "index.html", name: "index.html", sizeBytes: 13, sha256: sha256(Buffer.from("<html></html>"))},
      {logicalKey: "js/rmmz_core.js", name: "js/rmmz_core.js", sizeBytes: 5, sha256: sha256(Buffer.from("// mz"))},
      {logicalKey: ".retrom/patches/mtool/mtool-translation.json", name: ".retrom/patches/mtool/mtool-translation.json", sizeBytes: dictBytes.length, sha256: sha256(dictBytes)},
    ];
    assert.throws(
      () => configureRuntime({platformId: "rpgmaker", coreIds: ["rpgmaker"], files}),
      error => error?.code === "RUNTIME_PATCH_MANIFEST_INVALID",
    );
  });
});
