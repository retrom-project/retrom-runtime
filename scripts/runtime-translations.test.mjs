import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {access, mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {gzipSync} from "node:zlib";
import {zipSync} from "fflate";
import {compileTranslationHook, validateTranslationPack, writeAtomicBytes} from "./runtime-translations.mjs";
import {runCli} from "./retrom-translate.mjs";
import {
  VN_TRANSLATION_MAX_BYTES,
  createVnTranslationDocument,
  decodeRetromTextHookBinary,
  shortOriginalHash,
} from "../dist/runtime/index.js";

function buildSoftpalTextDat() {
  const header = Buffer.from("$TEXT_LIST__");
  const count = Buffer.alloc(4);
  count.writeUInt32LE(3, 0);
  const rec = (id, text) => {
    const idBuf = Buffer.alloc(4);
    idBuf.writeUInt32LE(id, 0);
    return Buffer.concat([idBuf, Buffer.from(text, "utf8"), Buffer.from([0])]);
  };
  return Buffer.concat([
    header, count,
    rec(0, "……"),
    rec(1, "おはよう<br>世界"),
    rec(2, "ポーズ = %d"),
  ]);
}

test("retrom-translate CLI end-to-end: SoftPAL ZIP -> GalTransl -> build -> delta -> patch -> validate-translation-pack", async () => {
  const dir = await mkdtemp(join(tmpdir(), "retrom-translate-cli-test-"));
  try {
    // 1. Build a SoftPAL ZIP fixture
    const zipPath = join(dir, "softpal-game.zip");
    const zipBytes = zipSync({"data/TEXT.DAT": new Uint8Array(buildSoftpalTextDat())}, {level: 0});
    await writeFile(zipPath, zipBytes);

    // 2. Extract directly to GalTransl tokenized format
    const workDir = join(dir, "work");
    const extracted = await runCli(["extract", zipPath, "-o", workDir, "--format", "galtransl", "--tokenized"]);
    assert.equal(extracted.engine, "softpal");
    assert.equal(extracted.format, "galtransl");
    assert.equal(extracted.stats.entries, 2); // noise entry "……" filtered!

    // 3. Simulate imperfect GalTransl output (1 auto-repaired fuzzy bracket, 1 missing %d)
    const gtOutDir = join(workDir, "gt_output");
    await mkdir(gtOutDir, {recursive: true});
    const inputFile = extracted.files[0];
    const gtItems = JSON.parse(await readFile(inputFile, "utf8"));
    assert.equal(gtItems[0].message, "おはよう⟦T1⟧世界");
    assert.equal(gtItems[1].message, "ポーズ = ⟦T1⟧");
    await writeFile(
      join(gtOutDir, inputFile.split("/").pop()),
      JSON.stringify([
        {message: "早安【T1】世界"},
        {message: "暂停（漏了占位符）"},
      ]),
    );

    const readyV1 = join(dir, "zh-v1.json");
    const built = await runCli(["build", gtOutDir, "--meta", extracted.metaPath, "-o", readyV1]);
    assert.equal(built.report.translatedEntries, 1);
    assert.equal(built.report.autoFixedEntries, 1);
    assert.equal(built.issueCount, 1);

    // 4. Export compact delta in ParaTranz format, fix the 1 broken line, and patch
    const deltaDir = join(dir, "delta");
    const delta = await runCli(["delta", gtOutDir, "--meta", extracted.metaPath, "-o", deltaDir, "--format", "paratranz", "--scope", "issues"]);
    assert.equal(delta.stats.entries, 1);
    const ptFile = delta.files[0];
    const ptItems = JSON.parse(await readFile(ptFile, "utf8"));
    ptItems[0].translation = "暂停 = ⟦T1⟧";
    await writeFile(ptFile, JSON.stringify(ptItems));

    const readyV2 = join(dir, "zh-v2.json");
    const patched = await runCli(["patch", readyV1, ptFile, "--meta", extracted.metaPath, "-o", readyV2]);
    assert.equal(patched.report.translatedEntries, 2);
    assert.equal(patched.issueCount, 0);

    // 5. Verify standalone check & server-side validateTranslationPack (gzipped canonical + direct MTool flat-kv)
    const checked = await runCli(["check", readyV2, "--engine", "softpal"]);
    assert.equal(checked.report.translatedEntries, 2);
    assert.equal(checked.issueCount, 0);

    const gzPath = join(dir, "zh-v2.json.gz");
    await writeFile(gzPath, gzipSync(await readFile(readyV2)));
    const mountedOut = join(dir, "mounted.json");
    const mounted = await validateTranslationPack({engine: "softpal", uploadPath: gzPath, outputPath: mountedOut});
    assert.equal(mounted.report.translatedEntries, 2);
    assert.equal(mounted.report.warningCount, 0);

    // Direct MTool ManualTransFile.json upload without CLI build
    const mtoolPath = join(dir, "ManualTransFile.json");
    await writeFile(mtoolPath, JSON.stringify({"おはよう<br>世界": "早上好<br>世界"}));
    const mountedFlat = await validateTranslationPack({engine: "softpal", uploadPath: mtoolPath, outputPath: join(dir, "mounted-flat.json")});
    assert.equal(mountedFlat.report.inputMode, "flat-kv");
    assert.equal(mountedFlat.report.translatedEntries, 1);

    // Direct ParaTranz JSON array upload without CLI build
    const ptUploadPath = join(dir, "paratranz-direct.json");
    await writeFile(ptUploadPath, JSON.stringify([
      {key: "scene1.ks#1", original: "おはよう<br>世界", translation: "早上好<br>世界"},
      {key: "scene1.ks#2", original: "ポーズ = %d", translation: "暂停"},
    ]));
    const mountedPt = await validateTranslationPack({engine: "bgi", uploadPath: ptUploadPath, outputPath: join(dir, "mounted-pt.json")});
    assert.equal(mountedPt.report.inputMode, "structured");
    assert.equal(mountedPt.report.translatedEntries, 1);
    assert.equal(mountedPt.report.warningCount, 1);

    // 6. TyranoScript local directory extraction in MTool format
    const tyranoDir = join(dir, "tyrano-game");
    await mkdir(join(tyranoDir, "data/scenario"), {recursive: true});
    await writeFile(join(tyranoDir, "index.html"), "<html></html>");
    await writeFile(
      join(tyranoDir, "data/scenario/scene1.ks"),
      "[chara_new name=\"akane\" jname=\"あかね\"]\n#akane\nこんにちは[p]\n[glink text=\"はい\" target=\"*a\"]\n",
    );
    const tyranoWork = join(dir, "tyrano-work");
    const tyranoRes = await runCli(["extract", tyranoDir, "-o", tyranoWork, "--format", "mtool"]);
    assert.equal(tyranoRes.engine, "tyranoscript");
    assert.equal(tyranoRes.stats.entries, 3);
    assert.equal(tyranoRes.stats.speakers, 1);
    const mtoolDict = JSON.parse(await readFile(tyranoRes.files[0], "utf8"));
    assert.equal(mtoolDict["こんにちは"], "こんにちは");
    assert.equal(mtoolDict["あかね"], "あかね");

    // 7. Meta-free external-tool flow: external gt_input (--orig) -> build -> delta -> patch + prepare (--tokenized) + ParaTranz direct
    const extOrigDir = join(dir, "ext_gt_input");
    const extOutDir = join(dir, "ext_gt_output");
    await mkdir(extOrigDir, {recursive: true});
    await mkdir(extOutDir, {recursive: true});
    await writeFile(join(extOrigDir, "ch01.json"), JSON.stringify([
      {name: "アリス", message: "ようこそ<br>世界"},
      {message: "HP = %d"},
      {message: "……"},
    ]));
    // Test prepare: filters noise & tokenizes external dump
    const prepDir = join(dir, "ext_prepared");
    const prepared = await runCli(["prepare", extOrigDir, "--engine", "softpal", "--format", "galtransl", "--tokenized", "-o", prepDir]);
    assert.equal(prepared.stats.entries, 2); // noise "……" filtered
    const prepItems = JSON.parse(await readFile(prepared.files[0], "utf8"));
    assert.equal(prepItems[0].message, "ようこそ⟦T1⟧世界");

    // Test meta-free --orig build -> delta -> patch
    await writeFile(join(extOutDir, "ch01.json"), JSON.stringify([
      {name: "爱丽丝", message: "欢迎世界"}, // dropped <br> -> rejected
      {message: "生命 = ％ｄ"}, // auto-fixed to %d
      {message: "……"},
    ]));
    const extV1 = join(dir, "ext_v1.json");
    const extBuilt = await runCli(["build", extOutDir, "--orig", extOrigDir, "--engine", "softpal", "-o", extV1]);
    assert.equal(extBuilt.report.translatedEntries, 1);
    assert.equal(extBuilt.report.autoFixedEntries, 1);
    assert.equal(extBuilt.issueCount, 1);

    const extDeltaDir = join(dir, "ext_delta");
    const extDelta = await runCli([
      "delta", extOutDir, "--orig", extOrigDir, "--engine", "softpal",
      "--format", "paratranz", "--scope", "issues", "-o", extDeltaDir,
    ]);
    assert.equal(extDelta.stats.entries, 1);
    const extPt = JSON.parse(await readFile(extDelta.files[0], "utf8"));
    extPt[0].translation = "欢迎<br>世界";
    await writeFile(extDelta.files[0], JSON.stringify(extPt));

    const extV2 = join(dir, "ext_v2.json");
    const extPatched = await runCli([
      "patch", extV1, extDelta.files[0], "--orig", extOrigDir, "--engine", "softpal", "-o", extV2, "--strict",
    ]);
    assert.equal(extPatched.report.translatedEntries, 2);
    assert.equal(extPatched.issueCount, 0);

    // Test meta-free direct ParaTranz build (no --meta, no --orig)
    const ptDirectPath = join(dir, "direct_pt.json");
    await writeFile(ptDirectPath, JSON.stringify([
      {key: "ch01.ks#1", original: "おはよう[r]世界", translation: "早上好[r]世界"},
    ]));
    const ptBuilt = await runCli(["build", ptDirectPath, "--engine", "tyranoscript", "-o", join(dir, "pt_ready.json"), "--strict"]);
    assert.equal(ptBuilt.report.translatedEntries, 1);
    assert.equal(ptBuilt.issueCount, 0);

    // 8. Chunk split & join (compact tuple output + speaker map + partial resume)
    const chunkSrcDir = join(dir, "chunk_src");
    await mkdir(chunkSrcDir, {recursive: true});
    const twentyLines = Array.from({length: 12}, (_, i) => ({
      name: i % 2 === 0 ? "アリス" : "ボブ",
      message: i === 0 ? "ようこそ<br>世界" : `セリフ ${i}`,
    }));
    await writeFile(join(chunkSrcDir, "ch01.json"), JSON.stringify(twentyLines));
    const chunkPrep = join(dir, "chunk_prep");
    const prepped = await runCli(["prepare", chunkSrcDir, "--engine", "softpal", "--format", "galtransl", "--tokenized", "-o", chunkPrep]);
    const chunksDir = join(dir, "chunks");
    const splitRes = await runCli(["split", chunkPrep, "-o", chunksDir, "--chunk-size", "10", "--context", "2"]);
    assert.equal(splitRes.totalEntries, 12);
    assert.equal(splitRes.totalChunks, 2);
    assert.equal(splitRes.pendingChunks, 2);
    const chunk2 = JSON.parse(await readFile(join(chunksDir, "chunks/0002.json"), "utf8"));
    assert.equal(chunk2.prevContext.length, 2);
    assert.equal(chunk2.items.length, 2);

    const chunksOut = join(dir, "chunks_out");
    await mkdir(chunksOut, {recursive: true});
    // Chunk 0001 uses compact tuple array [[idx, text], ...]
    await writeFile(join(chunksOut, "0001.json"), JSON.stringify([
      [0, "欢迎⟦T1⟧世界"],
      ...Array.from({length: 9}, (_, i) => [i + 1, `台词 ${i + 1}`]),
    ]));
    // Resume check detects 1 done, 1 pending
    const splitResume = await runCli(["split", chunkPrep, "-o", chunksDir, "--chunk-size", "10", "--context", "2", "--translated", chunksOut]);
    assert.equal(splitResume.completedChunks, 1);
    assert.equal(splitResume.pendingChunks, 1);

    // Partial join succeeds with --allow-partial and preserves untranslated chunk 0002
    const speakersZh = join(dir, "speakers-zh.json");
    await writeFile(speakersZh, JSON.stringify({"アリス": "爱丽丝", "ボブ": "鲍勃"}));
    const partialOut = join(dir, "gt_partial");
    const partialJoined = await runCli(["join", chunksDir, chunksOut, "-o", partialOut, "--speakers", speakersZh, "--allow-partial"]);
    assert.equal(partialJoined.completedChunks, 1);
    assert.equal(partialJoined.missingChunks, 1);
    assert.equal(partialJoined.translatedItems, 10);

    // Finish chunk 0002 using wrapped {items: [{idx, message}]} format, then strict join -> build -> check
    await writeFile(join(chunksOut, "0002.json"), JSON.stringify({
      items: [{idx: 0, message: "台词 10"}, {idx: 1, message: "台词 11"}],
    }));
    const fullOut = join(dir, "gt_full");
    const fullJoined = await runCli(["join", chunksDir, chunksOut, "-o", fullOut, "--speakers", speakersZh]);
    assert.equal(fullJoined.completedChunks, 2);
    assert.equal(fullJoined.missingChunks, 0);
    assert.equal(fullJoined.translatedItems, 12);
    const fullBuilt = await runCli(["build", fullOut, "--meta", prepped.metaPath, "-o", join(dir, "chunk_ready.json"), "--strict"]);
    assert.equal(fullBuilt.report.translatedEntries, 12);
    assert.equal(fullBuilt.report.translatedSpeakers, 2);
    assert.equal(fullBuilt.issueCount, 0);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test("runtime-translations writes minified canonical JSON and precompiles RTXTTHK1 runtime hooks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "retrom-translations-opt-test-"));
  try {
    const softpalDoc = createVnTranslationDocument({
      engine: "softpal",
      sourceDigest: "a".repeat(64),
      extractedAt: "2026-12-25T00:00:00Z",
      speakers: {リゼ: "莉泽"},
      files: [{
        path: "data.pac/TEXT.DAT",
        entries: [{
          id: "1",
          kind: "dialogue",
          original: "おはよう<br>世界",
          translation: "早上好<br>世界",
          tags: ["<br>"],
          origHash: shortOriginalHash("おはよう<br>世界"),
        }],
      }],
    });
    const prettyBytes = Buffer.from(JSON.stringify(softpalDoc, null, 2) + "\n", "utf8");
    const uploadPath = join(dir, "upload.json");
    await writeFile(uploadPath, prettyBytes);

    // 1. validateTranslationPack writes minified canonical JSON & precompiles RTXTTHK1 for non-tyrano engines
    const outJson = join(dir, "canonical.json");
    const outHook = join(dir, "hook.rthk");
    const validated = await validateTranslationPack({
      engine: "softpal",
      uploadPath,
      outputPath: outJson,
      runtimeOutputPath: outHook,
    });
    const rawCanonical = await readFile(outJson, "utf8");
    assert.equal(rawCanonical.includes("\n"), false);
    assert.ok(Buffer.byteLength(rawCanonical, "utf8") < prettyBytes.byteLength);
    assert.equal(validated.sizeBytes, Buffer.byteLength(rawCanonical, "utf8"));
    assert.equal(validated.sha256, createHash("sha256").update(rawCanonical).digest("hex"));
    assert.ok(validated.runtime);
    assert.equal(validated.runtime.format, "rtxtthk1");
    const hookBytes = await readFile(outHook);
    assert.equal(validated.runtime.sizeBytes, hookBytes.byteLength);
    assert.equal(validated.runtime.sha256, createHash("sha256").update(hookBytes).digest("hex"));
    const decoded = decodeRetromTextHookBinary(new Uint8Array(hookBytes));
    assert.deepEqual(decoded.speakers, {リゼ: "莉泽"});
    assert.deepEqual(decoded.byText, {"おはよう<br>世界": "早上好<br>世界"});

    // 2. validateTranslationPack without runtimeOutputPath returns runtime: null
    const noRuntime = await validateTranslationPack({
      engine: "softpal",
      uploadPath,
      outputPath: join(dir, "canonical-no-hook.json"),
    });
    assert.equal(noRuntime.runtime, null);

    // 3. TyranoScript skips RTXTTHK1 precompilation and returns runtime: null
    const tyranoUpload = join(dir, "tyrano-upload.json");
    await writeFile(tyranoUpload, JSON.stringify({"こんにちは": "你好"}));
    const tyranoHook = join(dir, "tyrano.rthk");
    const tyranoValidated = await validateTranslationPack({
      engine: "tyranoscript",
      uploadPath: tyranoUpload,
      outputPath: join(dir, "tyrano-canonical.json"),
      runtimeOutputPath: tyranoHook,
    });
    assert.equal(tyranoValidated.runtime, null);
    await assert.rejects(() => access(tyranoHook));

    // 4. Empty canonical document returns runtime: null and does not emit a binary file
    const emptyDoc = createVnTranslationDocument({
      engine: "bgi",
      sourceDigest: "b".repeat(64),
      extractedAt: "2026-12-25T00:00:00Z",
      speakers: {リゼ: ""},
      files: [{
        path: "scene.txt",
        entries: [{id: "1", kind: "dialogue", original: "おはよう", translation: "", origHash: shortOriginalHash("おはよう")}],
      }],
    });
    const emptyUpload = join(dir, "empty-upload.json");
    await writeFile(emptyUpload, JSON.stringify(emptyDoc));
    const emptyHook = join(dir, "empty.rthk");
    const emptyValidated = await validateTranslationPack({
      engine: "bgi",
      uploadPath: emptyUpload,
      outputPath: join(dir, "empty-canonical.json"),
      runtimeOutputPath: emptyHook,
    });
    assert.equal(emptyValidated.runtime, null);
    await assert.rejects(() => access(emptyHook));

    // 5. Invalid relative runtimeOutputPath is rejected
    await assert.rejects(
      () => validateTranslationPack({engine: "softpal", uploadPath, outputPath: join(dir, "bad.json"), runtimeOutputPath: "relative.rthk"}),
      /RUNTIME_TRANSLATION_INPUT_INVALID/u,
    );

    // 6. compileTranslationHook compiles non-empty canonical JSON and handles empty/invalid inputs
    const compiledHookPath = join(dir, "compiled.rthk");
    const compiled = await compileTranslationHook({inputPath: outJson, outputPath: compiledHookPath});
    assert.equal(compiled.format, "rtxtthk1");
    assert.equal(compiled.sizeBytes, hookBytes.byteLength);
    assert.equal(compiled.sha256, validated.runtime.sha256);
    assert.deepEqual(await readFile(compiledHookPath), hookBytes);

    const emptyCompiledPath = join(dir, "empty-compiled.rthk");
    const emptyCompiled = await compileTranslationHook({inputPath: join(dir, "empty-canonical.json"), outputPath: emptyCompiledPath});
    assert.deepEqual(emptyCompiled, {format: null, sizeBytes: 0, sha256: ""});
    await assert.rejects(() => access(emptyCompiledPath));

    await assert.rejects(
      () => compileTranslationHook({inputPath: tyranoUpload, outputPath: join(dir, "invalid.rthk")}),
      /RUNTIME_TRANSLATION_INVALID/u,
    );
    await assert.rejects(
      () => compileTranslationHook({inputPath: "relative.json", outputPath: compiledHookPath}),
      /RUNTIME_TRANSLATION_INPUT_INVALID/u,
    );

    // 7. writeAtomicBytes enforces VN_TRANSLATION_MAX_BYTES
    await assert.rejects(
      () => writeAtomicBytes(join(dir, "oversized.rthk"), Buffer.alloc(VN_TRANSLATION_MAX_BYTES + 1)),
      /RUNTIME_TRANSLATION_TOO_LARGE/u,
    );
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});
