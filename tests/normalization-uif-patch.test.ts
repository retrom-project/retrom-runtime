import {createHash} from "node:crypto";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {describe, expect, it} from "vitest";
import {configureRuntime, prepareRuntime} from "../src/runtime/index.js";
import {hostLaunchOptions} from "../scripts/runtime-kirikiri-patches.mjs";
import {configureHostInput} from "../scripts/runtime-host-input.mjs";
import {runNormalization} from "../scripts/normalization/pipeline.mjs";
import {normalizers} from "../scripts/normalization/registry.mjs";
import {buildCp932CodepageTable, parseUifCharacterSubstitution, UIF_CODEPAGE_BYTES} from "../scripts/normalization/uif-codepage.mjs";
import {uifPatch} from "../scripts/normalization/uif-patch.mjs";

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

describe("uif-codepage helper", () => {
  it("builds a valid 131072-byte CP932 table with UIF substitutions and ASCII identity", () => {
    const raw = Buffer.from(JSON.stringify({
      character_substitution: {
        enable: true,
        source_characters: "鐔倣過這",
        target_characters: "呃仿过这",
      },
    }), "utf8");
    const parsed = parseUifCharacterSubstitution(raw);
    expect(parsed).toEqual({sources: ["鐔", "倣", "過", "這"], targets: ["呃", "仿", "过", "这"]});
    const table = buildCp932CodepageTable(parsed!.sources, parsed!.targets);
    expect(table.length).toBe(UIF_CODEPAGE_BYTES);
    for (let i = 0; i < 128; i++) {
      expect(table.readUInt16LE(i * 2)).toBe(i);
    }
    // Shift-JIS for 鐔 is 0xE85C, 過 is 0x89DF
    expect(table.readUInt16LE(0xe85c * 2)).toBe("呃".charCodeAt(0));
    expect(table.readUInt16LE(0x89df * 2)).toBe("过".charCodeAt(0));
    // Unmapped surrogate range must be absent
    for (let i = 0; i < 65536; i++) {
      const u = table.readUInt16LE(i * 2);
      expect(u < 0xd800 || u > 0xdfff).toBe(true);
    }
  });
});

describe("uif-char-sub normalization plugin", () => {
  it("is registered for catsystem2 and ai5win in resource phase", () => {
    expect(normalizers.some(plugin => plugin.id === "uif-char-sub" && plugin.platforms.includes("catsystem2") && plugin.platforms.includes("ai5win"))).toBe(true);
    expect(uifPatch.phase).toBe("resource");
  });

  it("normalizes split-root CatSystem2 (setup/ base + root update03.int + uif_config.json) into verified CATSYSTEM2_RESOURCE_PATCH", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-uif-cs2-"));
    try {
      const filesMap: Record<string, Buffer> = {
        "cs21.exe": Buffer.from("MZ-root"),
        "update03.int": Buffer.from("KIF\0patch-data"),
        "uif_config.json": Buffer.from(JSON.stringify({
          character_substitution: {enable: true, source_characters: "堯這", target_characters: "啊这"},
        }), "utf8"),
        "setup/cs2.exe": Buffer.from("MZ-setup"),
        "setup/kcs.int": Buffer.from("KIF\0kcs-data"),
        "setup/scene.int": Buffer.from("KIF\0scene-data"),
      };
      const files = [];
      const locators: Record<string, {path: string; offset: number; sizeBytes: number}> = {};
      for (const [key, data] of Object.entries(filesMap)) {
        const disk = join(work, "src", key);
        await import("node:fs/promises").then(fs => fs.mkdir(join(disk, ".."), {recursive: true}));
        await writeFile(disk, data);
        files.push({logicalKey: key, name: key, sizeBytes: data.length, sha256: sha256(data)});
        locators[key] = {path: disk, offset: 0, sizeBytes: data.length};
      }
      const outDir = join(work, "out");
      const res = await runNormalization({platformId: "catsystem2", files, locators, outputRoot: outDir}, normalizers);
      expect(res.normalization?.verifiedEntries).toBe(2);
      const outFiles = res.files.map(({logicalKey, name, sizeBytes, sha256: h}) => ({logicalKey, name, sizeBytes, sha256: h}));
      const outLocators = {
        ...locators,
        ...Object.fromEntries(res.files.filter(f => f.path).map(f => [f.logicalKey, {path: f.path!, offset: 0, sizeBytes: f.sizeBytes}])),
      };
      const configuredInput = await configureHostInput({
        platformId: "catsystem2",
        coreIds: ["catsystem2_web"],
        files: outFiles,
        locators: outLocators,
      });
      const config = configureRuntime(configuredInput);
      expect(config.cores?.catsystem2_web?.options).toEqual({
        textEncoding: "cp932",
        overlayRoot: ".retrom/patches/uif-char-sub",
        textCodepagePath: ".retrom/patches/uif-char-sub/metadata/text-codepage.bin",
      });
      const launches = await hostLaunchOptions({
        platformId: "catsystem2",
        config,
        files: outFiles,
        locators: outLocators,
      });
      expect(launches.items.map(item => item.id)).toEqual(["original", "setup/.retrom/patches/uif-char-sub"]);
      expect(launches.selectedId).toBe("setup/.retrom/patches/uif-char-sub");
      const prepared = prepareRuntime({
        directory: {platformId: "catsystem2", defaultCoreId: "catsystem2_web", allowedCoreIds: ["catsystem2_web"]},
        config,
        files: outFiles,
        fingerprints: {"retrom-runtime/catsystem2": "f".repeat(64)},
      });
      expect(prepared.resources[0].files).toContain("setup/kcs.int");
      expect(prepared.resources[0].files).toContain("setup/.retrom/patches/uif-char-sub/update03.int");
      expect(prepared.resources[0].files).toContain("setup/.retrom/patches/uif-char-sub/metadata/text-codepage.bin");
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });

  it("normalizes AI5WIN uif_config.json + bundled font into verified AI5WIN_RESOURCE_PATCH", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-uif-ai5-"));
    try {
      const filesMap: Record<string, Buffer> = {
        "AI5WIN.INI": Buffer.from("[Common]\nTitle=Test\n"),
        "MES.ARC": Buffer.from("ARC-data"),
        "custom.ttf": Buffer.from("\x00\x01\x00\x00font-bytes"),
        "uif_config.json": Buffer.from(JSON.stringify({
          character_substitution: {enable: true, source_characters: "過復", target_characters: "过复"},
        }), "utf8"),
      };
      const files = [];
      const locators: Record<string, {path: string; offset: number; sizeBytes: number}> = {};
      for (const [key, data] of Object.entries(filesMap)) {
        const disk = join(work, key);
        await writeFile(disk, data);
        files.push({logicalKey: key, name: key, sizeBytes: data.length, sha256: sha256(data)});
        locators[key] = {path: disk, offset: 0, sizeBytes: data.length};
      }
      const outDir = join(work, "out");
      const res = await runNormalization({platformId: "ai5win", files, locators, outputRoot: outDir}, normalizers);
      expect(res.normalization?.verifiedEntries).toBe(2);
      const outFiles = res.files.map(({logicalKey, name, sizeBytes, sha256: h}) => ({logicalKey, name, sizeBytes, sha256: h}));
      const outLocators = {
        ...locators,
        ...Object.fromEntries(res.files.filter(f => f.path).map(f => [f.logicalKey, {path: f.path!, offset: 0, sizeBytes: f.sizeBytes}])),
      };
      const configuredInput = await configureHostInput({
        platformId: "ai5win",
        coreIds: ["ai5"],
        files: outFiles,
        locators: outLocators,
      });
      const config = configureRuntime(configuredInput);
      expect(config.cores?.ai5?.options).toEqual({
        textEncoding: "sjis",
        overlayRoot: ".retrom/patches/uif-char-sub",
        overlayFontPath: ".retrom/patches/uif-char-sub/custom.ttf",
        textCodepagePath: ".retrom/patches/uif-char-sub/metadata/text-codepage.bin",
      });
      const codepageEntry = res.files.find(f => f.logicalKey === ".retrom/patches/uif-char-sub/metadata/text-codepage.bin");
      expect((await readFile(codepageEntry!.path!)).length).toBe(UIF_CODEPAGE_BYTES);
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });
});
