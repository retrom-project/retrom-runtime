// @vitest-environment node

import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { projectProviderManifest } from "../src/provider/manifest.js";
import { retromRuntimeProviderDefinition } from "../src/providers/retrom-runtime/catalog.js";
import {
  buildRetromRuntimeProviderBundle, canonicalJsonBytes,
} from "../scripts/provider-release-build.mjs";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((path) => rm(path, {force: true, recursive: true})));
});

describe("retrom-runtime Provider release build", () => {
  it("canonicalizes object keys by UTF-16 code units", () => {
    expect(canonicalJsonBytes({"\ue000": 1, "𐀀": 2}).toString())
      .toBe('{"𐀀":2,"":1}');
  });

  it("builds all declared targets with stable install profiles and fingerprints without downloading cores", async () => {
    const root = await temporaryRoot();
    const stageRoot = join(root, "stage");
    const manifest = projectProviderManifest(retromRuntimeProviderDefinition);
    await stageAssets(stageRoot, manifest.targets.flatMap((target) => target.assetPaths));
    await write(join(stageRoot, "LICENSE"), "runtime license\n");
    await write(join(stageRoot, "THIRD_PARTY_NOTICES.md"), "notices\n");
    await write(join(stageRoot, "licenses/wasm4/LICENSE.txt"), "core license\n");

    const sources = JSON.parse(await readFile(join(process.cwd(), "provider-sources.json"), "utf8")) as {
      developmentInputs?: unknown[];
    };
    const hasDevelopmentInputs = (sources.developmentInputs ?? []).length > 0;
    const candidateProfile = hasDevelopmentInputs
      ? Buffer.from(`${JSON.stringify({
        schemaVersion: 1,
        providerId: "retrom-runtime",
        components: [{
          id: "native-wasm4",
          assets: [{asset: "wasm4-retrom.mjs", format: "raw", path: "assets/wasm4/wasm4-retrom.mjs"}],
        }],
      })}\n`)
      : undefined;
    if (hasDevelopmentInputs) {
      await expect(buildRetromRuntimeProviderBundle({
        definition: retromRuntimeProviderDefinition,
        entryPoint: join(process.cwd(), "src/providers/retrom-runtime/module.ts"),
        manifest,
        outputRoot: join(root, "strict"),
        stageRoot,
      })).rejects.toThrow("COMPONENT_INDEX_STALE");
    }

    const first = await buildRetromRuntimeProviderBundle({
      definition: retromRuntimeProviderDefinition,
      entryPoint: join(process.cwd(), "src/providers/retrom-runtime/module.ts"),
      manifest,
      outputRoot: join(root, "first"),
      stageRoot,
      componentProfileBytes: candidateProfile,
    });
    const profileBytes = await readFile(join(first.bundleRoot, "component-profiles.json"));
    const second = await buildRetromRuntimeProviderBundle({
      definition: retromRuntimeProviderDefinition,
      entryPoint: join(process.cwd(), "src/providers/retrom-runtime/module.ts"),
      manifest,
      outputRoot: join(root, "second"),
      stageRoot,
      componentProfileBytes: profileBytes,
    });
    for(const name of ["worker","sync-client"]){
      const asset=await readFile(join(first.bundleRoot,`assets/content-io/${name}.mjs`),"utf8");
      expect(asset).not.toContain("fixture:");expect(asset).toContain("content-io-v1");
    }
    expect(first.bundleSha256).toBe(second.bundleSha256);
    expect(await readFile(join(first.bundleRoot, "integrity.json"))).toEqual(await readFile(join(second.bundleRoot, "integrity.json")));
    expect(profileBytes).toEqual(await readFile(join(second.bundleRoot, "component-profiles.json")));
    const profiles = JSON.parse(profileBytes.toString());
    expect(profiles).toMatchObject({schemaVersion: 1, providerId: "retrom-runtime"});
    expect(profiles.components.length).toBeGreaterThan(0);

    const provider = JSON.parse(await readFile(join(first.bundleRoot, "provider.json"), "utf8")) as {
      targets: Array<Record<string, unknown>>;
    };
    expect(provider.targets).toHaveLength(53);
    const identity = JSON.parse(await readFile(join(first.bundleRoot, "runtime-fingerprints.json"), "utf8"));
    expect(identity.providerId).toBe("retrom-runtime");
    expect(Object.keys(identity.targets).sort()).toEqual(provider.targets.map(target => target.id).sort());
    expect(identity.targets.wasm4.fingerprint).toMatch(/^[a-f0-9]{64}$/u);
    const integrity = JSON.parse(await readFile(join(first.bundleRoot, "integrity.json"), "utf8"));
    expect(integrity.files.some((file: {path: string}) => file.path === "runtime-fingerprints.json")).toBe(true);
    expect(integrity.files.find((file: {path: string}) => file.path === "component-profiles.json"))
      .toMatchObject({sizeBytes: profileBytes.length, mediaType: "application/json; charset=utf-8"});
    expect(provider.targets.some((target) => target.id === "wasm4")).toBe(true);
    expect(provider.targets.some((target) => target.id === "love2d")).toBe(true);
    expect(provider.targets.some((target) => target.id === "shiina")).toBe(true);
    expect(provider.targets.some((target) => target.id === "wolf")).toBe(true);
    expect(provider.targets.every((target) => !("adapterId" in target))).toBe(true);
    expect(await readFile(join(first.bundleRoot, "client.mjs"), "utf8")).toContain("retrom-runtime");

    // Local core candidates change bytes and fingerprints, while the stable install layout stays the same.
    await write(join(stageRoot, "runtime/wasm4/wasm4-retrom.mjs"), "different candidate core\n");
    const candidate = await buildRetromRuntimeProviderBundle({
      definition: retromRuntimeProviderDefinition,
      entryPoint: join(process.cwd(), "src/providers/retrom-runtime/module.ts"),
      manifest, outputRoot: join(root, "candidate"), stageRoot, componentProfileBytes: candidateProfile,
    });
    expect(await readFile(join(candidate.bundleRoot, "component-profiles.json"))).toEqual(profileBytes);
    expect(await readFile(join(candidate.bundleRoot, "runtime-fingerprints.json"), "utf8"))
      .not.toEqual(await readFile(join(first.bundleRoot, "runtime-fingerprints.json"), "utf8"));
    const bootstrap = await buildRetromRuntimeProviderBundle({
      definition: retromRuntimeProviderDefinition,
      entryPoint: join(process.cwd(), "src/providers/retrom-runtime/module.ts"),
      manifest, outputRoot: join(root, "bootstrap"), stageRoot, componentProfileBytes: null,
    });
    await expect(readFile(join(bootstrap.bundleRoot, "component-profiles.json")))
      .rejects.toMatchObject({code: "ENOENT"});
  }, 20_000);
});

async function stageAssets(stageRoot: string, assetPaths: string[]) {
  for (const assetPath of new Set(assetPaths)) {
    const stagePath = join(stageRoot, assetPath.replace(/^assets\//u, "runtime/"));
    await write(stagePath, `fixture:${assetPath}\n`);
  }
}

async function write(path: string, value: string) {
  await mkdir(dirname(path), {recursive: true});
  await writeFile(path, value);
}

async function temporaryRoot() {
  const root = await mkdtemp(join(tmpdir(), "retrom-provider-release-"));
  temporaryRoots.push(root);
  return root;
}
