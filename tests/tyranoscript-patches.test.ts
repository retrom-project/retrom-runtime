// @vitest-environment node
import {afterEach, describe, expect, it} from "vitest";
import {createHash} from "node:crypto";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {zipSync} from "fflate";
import {normalizeContent} from "../scripts/runtime-normalize-content.mjs";
import {configureHostInput} from "../scripts/runtime-host-input.mjs";
import {hostLaunchOptions} from "../scripts/runtime-kirikiri-patches.mjs";
import {configureRuntime, prepareRuntime, tyranoScriptPatchLaunches} from "../src/runtime/index.js";
import type {RuntimeContentFile} from "../src/runtime/types.js";

const roots: string[] = [];
afterEach(async () => {await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})));});

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function stageFiles(entries: Record<string, Uint8Array | string>) {
  const root = await mkdtemp(join(tmpdir(), "retrom-tyrano-patch-test-"));
  roots.push(root);
  const files: RuntimeContentFile[] = [];
  const locators: Record<string, {path: string; offset: number; sizeBytes: number}> = {};
  let index = 0;
  for (const [logicalKey, raw] of Object.entries(entries)) {
    const bytes = typeof raw === "string" ? Buffer.from(raw, "utf8") : raw;
    const disk = join(root, `src-${index++}`);
    await writeFile(disk, bytes);
    files.push({logicalKey, name: logicalKey, sizeBytes: bytes.length, sha256: sha256(bytes)});
    locators[logicalKey] = {path: disk, offset: 0, sizeBytes: bytes.length};
  }
  return {root, files, locators, outputRoot: join(root, "normalized")};
}

describe("TyranoScript NW.js overlap, .tpatch normalization, entry detection, and patch overlays", () => {
  it("normalizes NW.js embedded ZIP with overlapping outer siblings and extracts .tpatch into .retrom/ overlay", async () => {
    const embeddedZip = zipSync({
      "index.html": Buffer.from("<html><head></head><body>base</body></html>"),
      "credits.html": Buffer.from("<html>inner-credits</html>"),
      "data/scenario/first.ks": Buffer.from("[text]original[p]"),
    });
    const tpatchZip = zipSync({
      "data/scenario/first.ks": Buffer.from("[text]中文补丁[p]"),
      "data/others/font.woff2": Buffer.from("font-bytes"),
    });
    const staged = await stageFiles({
      "game.exe": Buffer.concat([Buffer.from("MZ-nw-stub"), embeddedZip]),
      "credits.html": Buffer.from("<html>outer-credits</html>"),
      "tyranoproject.tpatch": tpatchZip,
      "readme.txt": Buffer.from("outer-readme"),
    });
    const normalized = await normalizeContent({
      platformId: "tyranoscript",
      files: staged.files,
      locators: staged.locators,
      outputRoot: staged.outputRoot,
    });
    const keys = normalized.files.map(file => file.logicalKey);
    expect(keys).toContain("index.html");
    expect(keys).toContain("credits.html");
    expect(keys).toContain("readme.txt");
    expect(keys).toContain("tyranoproject.tpatch");
    expect(keys).toContain(".retrom/patches/tyranoproject/data/scenario/first.ks");
    expect(keys).toContain(".retrom/patches/tyranoproject/data/others/font.woff2");
    expect(keys).toContain(".retrom/launches/tyranoproject.json");
    expect(normalized.normalization?.details).toContainEqual(expect.objectContaining({
      code: "CONTAINER_FILE_OVERRIDE",
      member: "credits.html",
    }));
    const creditsFile = normalized.files.find(file => file.logicalKey === "credits.html");
    expect(await readFile(creditsFile!.path!, "utf8")).toBe("<html>inner-credits</html>");

    // Build locators for the normalized result and run configure + launch-options + prepare.
    const nextLocators: Record<string, {path: string; offset: number; sizeBytes: number}> = {};
    for (const file of normalized.files) {
      nextLocators[file.logicalKey] = file.path
        ? {path: file.path, offset: 0, sizeBytes: file.sizeBytes}
        : staged.locators[file.logicalKey];
    }
    const cleanFiles: RuntimeContentFile[] = normalized.files.map(({logicalKey, name, sizeBytes, sha256: digest}) => ({
      logicalKey, name, sizeBytes, sha256: digest,
    }));
    const hostInput = await configureHostInput({
      platformId: "tyranoscript",
      coreIds: ["tyranoscript"],
      files: cleanFiles,
      locators: nextLocators,
    });
    const config = configureRuntime(hostInput);
    expect(config).toEqual({
      content: {kind: "TYRANOSCRIPT_PROJECT", entryFile: "index.html"},
      cores: {tyranoscript: {options: {overlayRoot: ".retrom/patches/tyranoproject"}}},
    });

    const launches = await hostLaunchOptions({
      platformId: "tyranoscript",
      config,
      files: cleanFiles,
      locators: nextLocators,
    });
    expect(launches.selectedId).toBe(".retrom/patches/tyranoproject");
    expect(launches.items.map(item => item.id)).toEqual(["original", ".retrom/patches/tyranoproject"]);
    expect(launches.items[0].configuration).toEqual({
      content: {kind: "TYRANOSCRIPT_PROJECT", entryFile: "index.html"},
    });

    const directory = {platformId: "tyranoscript", defaultCoreId: "tyranoscript", allowedCoreIds: ["tyranoscript"]};
    const fingerprints = {"retrom-runtime/tyranoscript": "0".repeat(64)};
    const preparedPatched = prepareRuntime({directory, config, files: cleanFiles, fingerprints});
    expect(preparedPatched.targetOptions).toEqual({overlayRoot: ".retrom/patches/tyranoproject"});
    expect(preparedPatched.resources[0].files).toContain(".retrom/patches/tyranoproject/data/scenario/first.ks");
    expect(preparedPatched.resources[0].files).not.toContain(".retrom/launches/tyranoproject.json");

    const preparedOriginal = prepareRuntime({directory, config: launches.items[0].configuration, files: cleanFiles, fingerprints});
    expect(preparedOriginal.targetOptions).toEqual({});
    expect(preparedOriginal.resources[0].files.some(key => key.includes(".retrom/"))).toBe(false);
  });

  it("rejects unsafe or corrupt .tpatch archives during normalization", async () => {
    const corrupt = await stageFiles({
      "index.html": "<html></html>",
      "bad.tpatch": "not-a-zip",
    });
    await expect(normalizeContent({
      platformId: "tyranoscript",
      files: corrupt.files,
      locators: corrupt.locators,
      outputRoot: corrupt.outputRoot,
    })).rejects.toThrow("RUNTIME_TPATCH_INVALID");

    const nestedRetrom = await stageFiles({
      "index.html": "<html></html>",
      "nested.tpatch": zipSync({".retrom/evil.txt": Buffer.from("nope")}),
    });
    await expect(normalizeContent({
      platformId: "tyranoscript",
      files: nestedRetrom.files,
      locators: nestedRetrom.locators,
      outputRoot: nestedRetrom.outputRoot,
    })).rejects.toThrow("RUNTIME_TPATCH_INVALID");
  });

  it("selects HTML entry declared in package.json main over index.html and ignores node_modules", async () => {
    const staged = await stageFiles({
      "index.html": "<html><head></head><body>jp</body></html>",
      "indexchs.html": "<html><head></head><body>chs</body></html>",
      "package.json": JSON.stringify({name: "sample", main: "app://./indexchs.html"}),
      "node_modules/pkg/package.json": JSON.stringify({name: "dep", main: "index.html"}),
      "node_modules/pkg/index.html": "<html></html>",
    });
    const hostInput = await configureHostInput({
      platformId: "tyranoscript",
      coreIds: ["tyranoscript"],
      files: staged.files,
      locators: staged.locators,
    });
    expect(configureRuntime(hostInput)).toEqual({
      content: {kind: "TYRANOSCRIPT_PROJECT", entryFile: "indexchs.html"},
    });
    // Explicit selection can still pick index.html.
    expect(configureRuntime({...hostInput, selection: {entryFile: "index.html"}})).toEqual({
      content: {kind: "TYRANOSCRIPT_PROJECT", entryFile: "index.html"},
    });
  });

  it("falls back to index.html when package.json main points to a JS file", async () => {
    const staged = await stageFiles({
      "index.html": "<html><head></head><body>app</body></html>",
      "package.json": JSON.stringify({name: "electron-app", main: "main.js"}),
      "main.js": "console.log('main');",
    });
    const hostInput = await configureHostInput({
      platformId: "tyranoscript",
      coreIds: ["tyranoscript"],
      files: staged.files,
      locators: staged.locators,
    });
    expect(configureRuntime(hostInput)).toEqual({
      content: {kind: "TYRANOSCRIPT_PROJECT", entryFile: "index.html"},
    });
  });

  it("fails closed on multiple patches or unlisted overlay resources", () => {
    const file = (logicalKey: string, content: string): RuntimeContentFile => {
      const bytes = Buffer.from(content, "utf8");
      return {logicalKey, name: logicalKey, sizeBytes: bytes.length, sha256: sha256(bytes)};
    };
    const r1 = file(".retrom/patches/a/data/a.ks", "a");
    const r2 = file(".retrom/patches/b/data/b.ks", "b");
    const m1Text = JSON.stringify({kind: "TYRANOSCRIPT_RESOURCE_PATCH", version: 1, overlayRoot: ".retrom/patches/a", resources: [{logicalKey: r1.logicalKey, sizeBytes: r1.sizeBytes, sha256: r1.sha256}]});
    const m2Text = JSON.stringify({kind: "TYRANOSCRIPT_RESOURCE_PATCH", version: 1, overlayRoot: ".retrom/patches/b", resources: [{logicalKey: r2.logicalKey, sizeBytes: r2.sizeBytes, sha256: r2.sha256}]});
    const m1 = file(".retrom/launches/a.json", m1Text);
    const m2 = file(".retrom/launches/b.json", m2Text);
    const index = file("index.html", "<html></html>");

    expect(() => configureRuntime({
      platformId: "tyranoscript",
      coreIds: ["tyranoscript"],
      files: [index, r1, r2, m1, m2],
      evidence: {[m1.logicalKey]: {text: m1Text}, [m2.logicalKey]: {text: m2Text}},
    })).toThrow("RUNTIME_LAUNCH_REQUIRED");

    const orphan = file(".retrom/patches/a/data/orphan.ks", "x");
    expect(() => tyranoScriptPatchLaunches({
      files: [index, r1, orphan, m1],
      evidence: {[m1.logicalKey]: {text: m1Text}},
      configuration: {content: {kind: "TYRANOSCRIPT_PROJECT", entryFile: "index.html"}},
    })).toThrow("RUNTIME_PATCH_MANIFEST_INVALID");
  });

  it("handles long .tpatch stems (>75 chars) without exceeding the 80-char manifest label limit", async () => {
    const longStem = "a".repeat(80);
    const staged = await stageFiles({
      "index.html": "<html></html>",
      [`${longStem}.tpatch`]: zipSync({"data/scenario/first.ks": Buffer.from("[text]hi[p]")}),
    });
    const normalized = await normalizeContent({
      platformId: "tyranoscript",
      files: staged.files,
      locators: staged.locators,
      outputRoot: staged.outputRoot,
    });
    const nextLocators: Record<string, {path: string; offset: number; sizeBytes: number}> = {};
    for (const item of normalized.files) {
      nextLocators[item.logicalKey] = item.path
        ? {path: item.path, offset: 0, sizeBytes: item.sizeBytes}
        : staged.locators[item.logicalKey];
    }
    const cleanFiles: RuntimeContentFile[] = normalized.files.map(({logicalKey, name, sizeBytes, sha256: digest}) => ({
      logicalKey, name, sizeBytes, sha256: digest,
    }));
    const hostInput = await configureHostInput({
      platformId: "tyranoscript",
      coreIds: ["tyranoscript"],
      files: cleanFiles,
      locators: nextLocators,
    });
    const config = configureRuntime(hostInput);
    expect(config).toEqual({
      content: {kind: "TYRANOSCRIPT_PROJECT", entryFile: "index.html"},
      cores: {tyranoscript: {options: {overlayRoot: `.retrom/patches/${longStem}`}}},
    });
    const launches = await hostLaunchOptions({
      platformId: "tyranoscript",
      config,
      files: cleanFiles,
      locators: nextLocators,
    });
    expect(launches.items[1]?.label).toBe(`资源补丁：${longStem}`);
  });

  it("reports RUNTIME_TPATCH_INVALID for empty .tpatch archives and rejects case-colliding .tpatch stems", async () => {
    const empty = await stageFiles({
      "index.html": "<html></html>",
      "empty.tpatch": zipSync({}),
    });
    await expect(normalizeContent({
      platformId: "tyranoscript",
      files: empty.files,
      locators: empty.locators,
      outputRoot: empty.outputRoot,
    })).rejects.toThrow("RUNTIME_TPATCH_INVALID");

    const caseDup = await stageFiles({
      "index.html": "<html></html>",
      "Patch.tpatch": zipSync({"data/a.ks": Buffer.from("a")}),
      "patch.tpatch": zipSync({"data/b.ks": Buffer.from("b")}),
    });
    await expect(normalizeContent({
      platformId: "tyranoscript",
      files: caseDup.files,
      locators: caseDup.locators,
      outputRoot: caseDup.outputRoot,
    })).rejects.toThrow("RUNTIME_NORMALIZATION_CONFLICT");
  });

  it("ignores node_modules/index.html during NW.js container probing and entry detection when file.name is basename", async () => {
    const embeddedZip = zipSync({
      "index.html": Buffer.from("<html><body>embedded</body></html>"),
      "data/scenario/first.ks": Buffer.from("[s]"),
    });
    const staged = await stageFiles({
      "game.exe": Buffer.concat([Buffer.from("MZ-nw"), embeddedZip]),
      "node_modules/pkg/index.html": "<html><body>dep</body></html>",
    });
    const normalized = await normalizeContent({
      platformId: "tyranoscript",
      files: staged.files,
      locators: staged.locators,
      outputRoot: staged.outputRoot,
    });
    expect(normalized.files.map(file => file.logicalKey)).toContain("index.html");

    // Simulate host passing basename as file.name (valid RuntimeContentFile contract).
    const basenameFiles: RuntimeContentFile[] = [
      {logicalKey: "index.html", name: "index.html", sizeBytes: 12, sha256: sha256(Buffer.from("<html></html>"))},
      {logicalKey: "node_modules/pkg/index.html", name: "index.html", sizeBytes: 12, sha256: sha256(Buffer.from("<html></html>"))},
    ];
    expect(configureRuntime({
      platformId: "tyranoscript",
      coreIds: ["tyranoscript"],
      files: basenameFiles,
    })).toEqual({
      content: {kind: "TYRANOSCRIPT_PROJECT", entryFile: "index.html"},
    });
  });
});
