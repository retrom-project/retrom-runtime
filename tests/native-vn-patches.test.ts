import {afterEach, describe, expect, it} from "vitest";
import {mkdtemp, mkdir, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import {configureRuntime} from "../src/runtime/configure.js";
import {prepareRuntime} from "../src/runtime/prepare.js";
import {projectLaunchOptions} from "../src/runtime/kirikiri-patches.js";
import {hashBytes} from "../src/runtime/identity.js";
import {configureHostInput} from "../scripts/runtime-host-input.mjs";
import {hostLaunchOptions} from "../scripts/runtime-kirikiri-patches.mjs";
import type {RuntimeContentFile} from "../src/runtime/types.js";

const dirs: string[] = [];
afterEach(async () => {await Promise.all(dirs.splice(0).map(path => rm(path, {recursive: true, force: true})));});

async function fixture(platform: "softpal", ids = ["chs"], patch: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "native-vn-overlay-")); dirs.push(root);
  const files: RuntimeContentFile[] = [], evidence: Record<string, {text: string}> = {};
  const locators: Record<string, {path: string; offset: number; sizeBytes: number}> = {};
  async function add(logicalKey: string, text: string) {
    const bytes = new TextEncoder().encode(text), path = join(root, logicalKey);
    await mkdir(dirname(path), {recursive: true}); await writeFile(path, bytes);
    const fact = {logicalKey, sizeBytes: bytes.length, sha256: hashBytes(bytes)};
    files.push({...fact, name: logicalKey.split("/").at(-1)!});
    locators[logicalKey] = {path, offset: 0, sizeBytes: bytes.length};
    return fact;
  }
  await add("data.pac", "original archive");
  for (const id of ids) {
    const overlayRoot = `.retrom/patches/${id}`;
    const resources = [await add(`${overlayRoot}/script.dat`, "localized resources"), await add(`${overlayRoot}/font.ttf`, "font")];
    const doc = {kind: "SOFTPAL_RESOURCE_PATCH", version: 1,
      overlayRoot, label: "中文补丁", textEncoding: "gbk",
      fontPath: `${overlayRoot}/font.ttf`, resources, ...patch};
    const key = `.retrom/launches/${id}.json`, text = JSON.stringify(doc);
    await add(key, text); evidence[key] = {text};
  }
  const core = "softpal";
  return {platformId: platform, coreIds: [core], core, files, evidence, locators};
}

for (const platform of ["softpal"] as const) {
  describe(platform + " patch launch contract", () => {
    it("selects the unique verified patch and preserves independent options when switching", async () => {
      const f = await fixture(platform), config = configureRuntime(await configureHostInput(f));
      const options = config.cores![f.core].options!;
      expect(options.overlayRoot).toBe(".retrom/patches/chs");
      options.soundApi = "preloaded";
      if (platform === "softpal") {options.language = "tc";}
      const projected = await hostLaunchOptions({...f, config});
      expect(projected.items.map(item => item.id)).toEqual(["original", ".retrom/patches/chs"]);
      for (const item of projected.items) {
        expect(item.configuration.cores![f.core].options!.soundApi).toBe("preloaded");
        if (platform === "softpal") {expect(item.configuration.cores![f.core].options!.language).toBe("tc");}
      }
      expect(projected.items[0].configuration.cores![f.core].options).not.toHaveProperty("overlayRoot");
      expect(options.overlayRoot).toBe(".retrom/patches/chs");
    });
    it("requires explicit choice for multiple patches and excludes all inactive metadata", async () => {
      const f = await fixture(platform, ["chs", "other"]);
      expect(() => configureRuntime(f)).toThrow("RUNTIME_LAUNCH_REQUIRED");
      const config = {content: {kind: "SOFTPAL_PROJECT"}} as const;
      const projected = projectLaunchOptions({...f, configuration: config});
      const directory = {platformId: platform, defaultCoreId: f.core, allowedCoreIds: [f.core]};
      const fingerprints = {[`retrom-runtime/${"softpal"}`]: "f".repeat(64)};
      for (const item of projected.items) {
        if (platform === "softpal") {item.configuration.cores!.softpal.options!.language = "jp";}
        const prepared = prepareRuntime({directory, files: f.files, config: item.configuration, fingerprints});
        const resources = prepared.resources[0].files;
        expect(resources.some(path => path.includes("/launches/"))).toBe(false);
        expect(resources.filter(path => path.startsWith(".retrom/"))).toEqual(item.id === "original" ? [] : [item.id + "/script.dat", item.id + "/font.ttf"]);
      }
    });
    it.each([{version: 2}, {unknown: true}, {overlayRoot: "../escape"}, {fontPath: ".retrom/patches/other/font.ttf"}])(
      "fails closed for invalid manifest %j", async patch => {
        const f = await fixture(platform, ["chs"], patch);
        expect(() => configureRuntime(f)).toThrow("RUNTIME_PATCH_MANIFEST_INVALID");
      });
    it("rejects mismatching hashes, unlisted resources, orphan roots and forged manifest evidence", async () => {
      const f = await fixture(platform), key = ".retrom/launches/chs.json";
      f.files[1] = {...f.files[1], sha256: "0".repeat(64)};
      expect(() => configureRuntime(f)).toThrow("RUNTIME_PATCH_MANIFEST_INVALID");
      const unlisted = await fixture(platform); unlisted.files.push({logicalKey: ".retrom/patches/chs/extra.dat", name: "extra.dat", sizeBytes: 1, sha256: "a".repeat(64)});
      expect(() => configureRuntime(unlisted)).toThrow("RUNTIME_PATCH_MANIFEST_INVALID");
      const orphan = await fixture(platform); orphan.files = orphan.files.filter(file => !file.logicalKey.includes("/launches/")); orphan.evidence = {};
      expect(() => configureRuntime(orphan)).toThrow("RUNTIME_PATCH_MANIFEST_INVALID");
      const forged = await fixture(platform); forged.evidence[key].text += " ";
      expect(() => configureRuntime(forged)).toThrow("RUNTIME_PATCH_MANIFEST_INVALID");
    });
    it("does not offer schemes for a project without metadata", async () => {
      const f = await fixture(platform, []), config = configureRuntime(f);
      expect(projectLaunchOptions({...f, configuration: config})).toEqual({items: [], selectedId: ""});
    });
  });
}
