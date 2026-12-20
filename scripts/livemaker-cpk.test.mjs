import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {deflateSync} from "node:zlib";
import {
  configureRuntime,
  prepareRuntime,
  projectLaunchOptions,
} from "../dist/runtime/index.js";
import {runNormalization} from "./normalization/pipeline.mjs";
import {normalizers} from "./normalization/registry.mjs";
import {fnv1a32} from "./normalization/livemaker-cpk.mjs";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");

function buildCpk(entries, password) {
  const pwHash = fnv1a32(Buffer.from(password, "latin1"));
  const headerLen = 8 + entries.length * 44;
  const header = Buffer.alloc(headerLen);
  header.write("CPK\0", 0, "latin1");
  header.writeUInt32LE(entries.length, 4);
  const payloads = [];
  let offset = headerLen;
  entries.forEach(({name, data}, i) => {
    const raw = Buffer.from(data);
    const compressed = deflateSync(raw);
    const key = (fnv1a32(Buffer.from(name.toLowerCase(), "latin1")) ^ pwHash) >>> 0;
    const keyBytes = [key & 0xff, (key >>> 8) & 0xff, (key >>> 16) & 0xff, (key >>> 24) & 0xff];
    const enc = Buffer.allocUnsafe(compressed.length);
    for (let j = 0; j < compressed.length; j++) {
      enc[j] = compressed[j] ^ keyBytes[j & 3];
    }
    const base = 8 + i * 44;
    header.write(name, base, Math.min(31, name.length), "latin1");
    header.writeUInt32LE(offset, base + 32);
    header.writeUInt32LE(enc.length, base + 36);
    header.writeUInt32LE(raw.length, base + 40);
    payloads.push(enc);
    offset += enc.length;
  });
  return Buffer.concat([header, ...payloads]);
}

function buildMinimalPe32WithRdata(strings) {
  const rdataPayload = Buffer.concat(strings.map(s => Buffer.from(`${s}\0`, "latin1")));
  const rdataRaw = 0x200;
  const rdataLen = Math.max(0x200, Math.ceil(rdataPayload.length / 0x200) * 0x200);
  const buf = Buffer.alloc(rdataRaw + rdataLen);
  buf.write("MZ", 0, "ascii");
  buf.writeUInt32LE(0x80, 0x3c);
  buf.writeUInt32LE(0x00004550, 0x80); // PE\0\0
  buf.writeUInt16LE(0x014c, 0x84); // i386
  buf.writeUInt16LE(1, 0x86); // 1 section
  buf.writeUInt16LE(0xe0, 0x94); // SizeOfOptionalHeader (PE32)
  buf.writeUInt16LE(0x010b, 0x98); // PE32 magic
  buf.writeUInt32LE(16, 0x98 + 92); // NumberOfRvaAndSizes
  const secOff = 0x98 + 0xe0;
  buf.write(".rdata", secOff, "ascii");
  buf.writeUInt32LE(rdataPayload.length, secOff + 8); // VirtualSize
  buf.writeUInt32LE(0x1000, secOff + 12); // VirtualAddress
  buf.writeUInt32LE(rdataLen, secOff + 16); // SizeOfRawData
  buf.writeUInt32LE(rdataRaw, secOff + 20); // PointerToRawData
  buf.writeUInt32LE(0x40000040, secOff + 36); // IMAGE_SCN_CNT_INITIALIZED_DATA | IMAGE_SCN_MEM_READ
  rdataPayload.copy(buf, rdataRaw);
  return buf;
}

function fixtureDir(entries) {
  const dir = mkdtempSync(join(tmpdir(), "retrom-livemaker-cpk-"));
  const files = [], locators = {};
  for (const [logicalKey, bytes] of Object.entries(entries)) {
    const raw = Buffer.from(bytes);
    const full = join(dir, logicalKey.replaceAll("/", "_"));
    writeFileSync(full, raw);
    files.push({logicalKey, name: logicalKey.split("/").at(-1), sizeBytes: raw.length, sha256: sha(raw)});
    locators[logicalKey] = {path: full, offset: 0, sizeBytes: raw.length};
  }
  return {dir, files, locators};
}

test("livemaker-gamehook-cpk normalizer extracts codepage + text-replace + verified manifest and integrates with configure/prepare", async () => {
  const password = "syyh";
  const data2 = Buffer.from("諜请輛运顱应檢检", "utf8");
  // Shift-JIS bytes for "チェックする[=]<ideographic-space>検査<ideographic-space>[n]"
  const sjisKey = Buffer.from([0x83, 0x60, 0x83, 0x46, 0x83, 0x62, 0x83, 0x4e, 0x82, 0xb7, 0x82, 0xe9]);
  const sjisVal = Buffer.from([0x81, 0x40, 0x8c, 0x9f, 0x8d, 0xb8, 0x81, 0x40]);
  const data1 = Buffer.concat([sjisKey, Buffer.from("[=]"), sjisVal, Buffer.from("[n]")]);
  const cpk = buildCpk([{name: "data1.bin", data: data1}, {name: "data2.bin", data: data2}], password);
  const dll = buildMinimalPe32WithRdata(["syyh", "syyh_chs.CPK", "data1.bin", "data2.bin", "SimSun"]);

  const {dir, files, locators} = fixtureDir({
    "game.exe": Buffer.from("MZ-dummy-livemaker-exe"),
    "live.dll": dll,
    "syyh_CHS.CPK": cpk,
  });
  const outputRoot = join(dir, "out");
  const auditRoot = join(dir, "audit");
  try {
    const result = await runNormalization({
      platformId: "livemaker",
      files,
      locators,
      outputRoot,
      auditRoot,
    }, normalizers);

    assert.ok(result.normalization);
    const manifestKey = ".retrom/launches/syyh_CHS.json";
    const codepageKey = ".retrom/patches/syyh_CHS/metadata/text-codepage.bin";
    const replaceKey = ".retrom/patches/syyh_CHS/metadata/text-replace.json";
    const byKey = new Map(result.files.map(f => [f.logicalKey, f]));
    assert.ok(byKey.has(manifestKey));
    assert.equal(byKey.get(codepageKey)?.sizeBytes, 131072);
    assert.ok(byKey.has(replaceKey));

    const manifestText = readFileSync(byKey.get(manifestKey).path, "utf8");
    const manifest = JSON.parse(manifestText);
    assert.equal(manifest.kind, "LIVEMAKER_RESOURCE_PATCH");
    assert.equal(manifest.textEncoding, "sjis");
    assert.equal(manifest.overlayRoot, ".retrom/patches/syyh_CHS");
    assert.equal(manifest.textCodepagePath, codepageKey);

    const codepage = readFileSync(byKey.get(codepageKey).path);
    assert.equal(codepage.readUInt16LE("諜".codePointAt(0) * 2), "请".codePointAt(0));
    assert.equal(codepage.readUInt16LE("輛".codePointAt(0) * 2), "运".codePointAt(0));
    assert.equal(codepage.readUInt16LE("顱".codePointAt(0) * 2), "应".codePointAt(0));

    const replacements = JSON.parse(readFileSync(byKey.get(replaceKey).path, "utf8"));
    assert.equal(replacements["チェックする"], "\u3000検査\u3000");

    // Configure auto-selects the single verified patch
    const plainFiles = result.files.map(({logicalKey, name, sizeBytes, sha256}) => ({logicalKey, name, sizeBytes, sha256}));
    const evidence = {[manifestKey]: {text: manifestText}};
    const config = configureRuntime({platformId: "livemaker", coreIds: ["livenyan"], files: plainFiles, evidence});
    assert.deepEqual(config, {
      content: {kind: "LIVEMAKER_PROJECT"},
      cores: {
        livenyan: {
          options: {
            textEncoding: "sjis",
            overlayRoot: ".retrom/patches/syyh_CHS",
            textCodepagePath: codepageKey,
          },
        },
      },
    });

    // Launch options expose Original + Patch
    const launches = projectLaunchOptions({files: plainFiles, evidence, configuration: config});
    assert.equal(launches.items.length, 2);
    assert.equal(launches.items[0].id, "original");
    assert.equal(launches.items[1].id, ".retrom/patches/syyh_CHS");
    assert.equal(launches.selectedId, ".retrom/patches/syyh_CHS");

    // Prepare with patched config mounts active overlay only; original excludes all .retrom/
    const patchedPlan = prepareRuntime({
      directory: {platformId: "livemaker", defaultCoreId: "livenyan", allowedCoreIds: ["livenyan"]},
      config,
      files: plainFiles,
      fingerprints: {"retrom-runtime/livemaker": "a".repeat(64)},
    });
    assert.ok(patchedPlan.resources[0].files.includes(codepageKey));
    assert.ok(!patchedPlan.resources[0].files.includes(manifestKey));

    const originalPlan = prepareRuntime({
      directory: {platformId: "livemaker", defaultCoreId: "livenyan", allowedCoreIds: ["livenyan"]},
      config: launches.items[0].configuration,
      files: plainFiles,
      fingerprints: {"retrom-runtime/livemaker": "a".repeat(64)},
    });
    assert.ok(!originalPlan.resources[0].files.some(k => k.includes(".retrom/")));

    // Re-running normalization on already-normalized output is idempotent
    const nextLocators = {...locators};
    for (const f of result.files) {
      if (f.path) {nextLocators[f.logicalKey] = {path: f.path, offset: 0, sizeBytes: f.sizeBytes};}
    }
    const second = await runNormalization({
      platformId: "livemaker",
      files: plainFiles,
      locators: nextLocators,
      outputRoot: join(dir, "out2"),
      auditRoot: join(dir, "audit2"),
    }, normalizers);
    assert.equal(second.normalization, undefined);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test("ordinary LiveMaker game without CPK is untouched by normalization and has no launch schemes", async () => {
  const {dir, files, locators} = fixtureDir({
    "game.exe": Buffer.from("MZ-dummy-livemaker-exe"),
    "live.dll": Buffer.from("MZ-original-live-dll"),
  });
  try {
    const result = await runNormalization({
      platformId: "livemaker",
      files,
      locators,
      outputRoot: join(dir, "out"),
      auditRoot: join(dir, "audit"),
    }, normalizers);
    assert.equal(result.normalization, undefined);
    const config = configureRuntime({platformId: "livemaker", coreIds: ["livenyan"], files: result.files});
    assert.deepEqual(config, {
      content: {kind: "LIVEMAKER_PROJECT"},
      cores: {livenyan: {options: {textEncoding: "auto"}}},
    });
    const launches = projectLaunchOptions({files: result.files, configuration: config});
    assert.deepEqual(launches, {items: [], selectedId: ""});
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test("CPK with unrecoverable password fails closed", async () => {
  const cpk = buildCpk([{name: "data2.bin", data: Buffer.from("諜请", "utf8")}], "secret999");
  const {dir, files, locators} = fixtureDir({
    "game.exe": Buffer.from("MZ-dummy"),
    "unknown.CPK": cpk,
  });
  try {
    await assert.rejects(
      () => runNormalization({
        platformId: "livemaker",
        files,
        locators,
        outputRoot: join(dir, "out"),
        auditRoot: join(dir, "audit"),
      }, normalizers),
      /RUNTIME_LIVEMAKER_PATCH_UNSUPPORTED/,
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
