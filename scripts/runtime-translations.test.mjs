import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {gzipSync} from "node:zlib";
import {exportTranslationDelta, exportTranslationSource, extractText, validateTranslation} from "./runtime-translations.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function buildSoftpalTextDat() {
  const header = Buffer.from("$TEXT_LIST__");
  const count = Buffer.alloc(4);
  count.writeUInt32LE(2, 0);
  const rec = (id, text) => {
    const idBuf = Buffer.alloc(4);
    idBuf.writeUInt32LE(id, 0);
    return Buffer.concat([idBuf, Buffer.from(text, "utf8"), Buffer.from([0])]);
  };
  return Buffer.concat([header, count, rec(0, "【リゼ】"), rec(1, "おはよう<br>世界")]);
}

test("extract-text and validate-translation round-trip for SoftPAL and TyranoScript (including gzip upload)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "retrom-vn-trans-test-"));
  try {
    // 1. SoftPAL loose TEXT.DAT
    const textDatBytes = buildSoftpalTextDat();
    const textDatPath = join(dir, "TEXT.DAT");
    await writeFile(textDatPath, textDatBytes);
    const softpalOut = join(dir, "softpal-source.json");
    const softpalFile = {logicalKey: "data/TEXT.DAT", name: "data/TEXT.DAT", sizeBytes: textDatBytes.length, sha256: sha256(textDatBytes)};
    const extracted = await extractText({
      platformId: "softpal",
      coreId: "softpal",
      config: {content: {kind: "SOFTPAL_PROJECT"}},
      files: [softpalFile],
      locators: {"data/TEXT.DAT": {path: textDatPath, offset: 0, sizeBytes: textDatBytes.length}},
      outputPath: softpalOut,
    });
    assert.equal(extracted.engine, "softpal");
    assert.equal(extracted.stats.entries, 2);
    assert.equal(extracted.stats.speakers, 1);

    // Validate gzipped upload with translated entries
    const sourceDoc = JSON.parse(await readFile(softpalOut, "utf8"));
    sourceDoc.speakers["リゼ"] = "莉泽";
    sourceDoc.files[0].entries[1].translation = "早安<br>世界";
    const uploadGzPath = join(dir, "upload.json.gz");
    await writeFile(uploadGzPath, gzipSync(Buffer.from(JSON.stringify(sourceDoc), "utf8")));
    const validatedOut = join(dir, "validated.json");
    const validated = await validateTranslation({
      sourcePath: softpalOut,
      uploadPath: uploadGzPath,
      outputPath: validatedOut,
    });
    assert.equal(validated.report.translatedEntries, 1);
    assert.equal(validated.report.translatedSpeakers, 1);
    assert.equal(validated.report.warningCount, 0);

    // Export P2 tokenized source + P0 delta + P0 incremental patch + P1 inline edit
    const tokenizedOut = join(dir, "softpal-tokenized.json");
    const tokenized = await exportTranslationSource({sourcePath: softpalOut, outputPath: tokenizedOut, tokenized: true});
    assert.equal(tokenized.tokenized, true);
    const tokenizedDoc = JSON.parse(await readFile(tokenizedOut, "utf8"));
    assert.equal(tokenizedDoc.files[0].entries[1].original, "おはよう⟦T1⟧世界");

    const brokenUpload = JSON.parse(JSON.stringify(tokenizedDoc));
    brokenUpload.files[0].entries[1].translation = "早安世界";
    const brokenPath = join(dir, "broken.json");
    await writeFile(brokenPath, JSON.stringify(brokenUpload));
    const brokenOut = join(dir, "broken-validated.json");
    const brokenRes = await validateTranslation({sourcePath: softpalOut, uploadPath: brokenPath, outputPath: brokenOut});
    assert.equal(brokenRes.issues.length, 1);

    const deltaOut = join(dir, "delta.json");
    const deltaRes = await exportTranslationDelta({
      sourcePath: softpalOut,
      translationPath: brokenOut,
      existingIssues: brokenRes.issues,
      scope: "issues",
      tokenized: true,
      outputPath: deltaOut,
    });
    assert.equal(deltaRes.issueCount, 1);

    const fixedOut = join(dir, "fixed-validated.json");
    const fixedRes = await validateTranslation({
      sourcePath: softpalOut,
      basePath: brokenOut,
      existingIssues: brokenRes.issues,
      inlineEdits: [{file: "data/TEXT.DAT", id: "1", translation: "早安<br>世界"}],
      outputPath: fixedOut,
    });
    assert.equal(fixedRes.issues.length, 0);
    assert.equal(fixedRes.report.translatedEntries, 1);

    // 2. TyranoScript scenario extraction
    const htmlBytes = Buffer.from("<html></html>");
    const ksBytes = Buffer.from("[chara_new name=\"akane\" jname=\"あかね\"]\n#akane\nこんにちは[p]\n[glink text=\"はい\" target=\"*a\"]\n", "utf8");
    const htmlPath = join(dir, "index.html");
    const ksPath = join(dir, "scene1.ks");
    await writeFile(htmlPath, htmlBytes);
    await writeFile(ksPath, ksBytes);
    const tyranoOut = join(dir, "tyrano-source.json");
    const tyranoExtracted = await extractText({
      platformId: "tyranoscript",
      coreId: "tyranoscript",
      config: {content: {kind: "TYRANOSCRIPT_PROJECT", entryFile: "index.html"}},
      files: [
        {logicalKey: "index.html", name: "index.html", sizeBytes: htmlBytes.length, sha256: sha256(htmlBytes)},
        {logicalKey: "data/scenario/scene1.ks", name: "data/scenario/scene1.ks", sizeBytes: ksBytes.length, sha256: sha256(ksBytes)},
      ],
      locators: {
        "index.html": {path: htmlPath, offset: 0, sizeBytes: htmlBytes.length},
        "data/scenario/scene1.ks": {path: ksPath, offset: 0, sizeBytes: ksBytes.length},
      },
      outputPath: tyranoOut,
    });
    assert.equal(tyranoExtracted.engine, "tyranoscript");
    assert.equal(tyranoExtracted.stats.files, 1);
    assert.equal(tyranoExtracted.stats.entries, 3);
    assert.equal(tyranoExtracted.stats.speakers, 1);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});
