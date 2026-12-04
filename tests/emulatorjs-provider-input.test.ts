// @vitest-environment node

import {createHash} from "node:crypto";
import {mkdtemp, mkdir, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import {afterEach, describe, expect, it, vi} from "vitest";

import {materializeEmulatorJsProviderInput} from "../scripts/emulatorjs-provider-input.mjs";

const temporaryRoots: string[] = [];
afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((path) => rm(path, {force: true, recursive: true})));
});

describe("EmulatorJS Provider input materializer", () => {
  it("downloads a standalone core and its licenses without asking the frontend or an unused core for it", async () => {
    const root = await temporaryRoot();
    const frontend = Buffer.from("frontend archive"), core = Buffer.from("core archive"), unused = Buffer.from("unused archive");
    const loader = Buffer.from("loader\n"), coreData = Buffer.from("core bytes\n"), report = Buffer.from("core report\n");
    const license = Buffer.from("core license\n"), frontendLicense = Buffer.from("frontend license\n");
    const member = (path: string, bytes: Buffer) => ({path, sha256: sha256(bytes), sizeBytes: bytes.length});
    const archive = (name: string, bytes: Buffer) => ({name, url: `https://example.invalid/${name}`,
      sha256: sha256(bytes), sizeBytes: bytes.length});
    const component = {id: "core-one", releaseId: "1.0.0", archive: archive("core-one.7z", core),
      repository: "https://example.invalid/core", tag: "v1.0.0", commit: "b".repeat(40),
      licenseRoots: ["licenses/core-one"], members: [member("data/core.data", coreData),
        member("data/report.json", report), member("licenses/core-one/LICENSE", license)]};
    const fetchBytes = vi.fn(async (url: string) => {
      if (url.endsWith("frontend.7z")) {return frontend;}
      if (url.endsWith("core-one.7z")) {return core;}
      throw new Error(`unexpected download: ${url}`);
    });
    const extractArchive = vi.fn(async (path: string, destination: string, selections: string[]) => {
      if (path.endsWith("frontend.7z")) {
        expect(selections).toEqual(["LICENSE", "data/loader.js"]);
        await write(join(destination, "LICENSE"), frontendLicense);
        await write(join(destination, "data/loader.js"), loader);
      } else {
        expect(path).toContain("core-one.7z");
        expect(selections).toEqual(["data/core.data", "data/report.json", "licenses/core-one"]);
        await write(join(destination, "data/core.data"), coreData);
        await write(join(destination, "data/report.json"), report);
        await write(join(destination, "licenses/core-one/LICENSE"), license);
      }
    });
    const input = {cacheRoot: join(root, "downloads"), outputRoot: join(root, "input"), fetchBytes, extractArchive,
      catalog: {schemaVersion: 1, overrides: [], releases: [{id: "1.0.0", archive: archive("frontend.7z", frontend),
        repository: "https://example.invalid/frontend", tag: "v1.0.0", commit: "a".repeat(40), licenseRoots: ["LICENSE"],
        members: [member("data/loader.js", loader), member("LICENSE", frontendLicense)]}],
      components: [component, {...component, id: "unused", archive: archive("unused.7z", unused), licenseRoots: [],
        members: [member("data/unused.data", unused)]}]},
      definition: {targets: [{assetPaths: ["assets/1.0.0/data/core.data", "assets/1.0.0/data/report.json", "assets/1.0.0/data/loader.js"],
        implementation: {coreAssetPath: "assets/1.0.0/data/core.data", coreSha256: sha256(coreData), coreSizeBytes: coreData.length,
          release: "1.0.0", runtimeCore: "core-one"}}]}};
    await materializeEmulatorJsProviderInput(input);
    expect(await readFile(join(input.outputRoot, "1.0.0/data/core.data"))).toEqual(coreData);
    expect(await readFile(join(input.outputRoot, "1.0.0/licenses/core-one/LICENSE"))).toEqual(license);
    expect(fetchBytes).toHaveBeenCalledTimes(2);
    expect(extractArchive).toHaveBeenCalledTimes(2);
    await materializeEmulatorJsProviderInput(input);
    expect(fetchBytes).toHaveBeenCalledTimes(2);
    await expect(materializeEmulatorJsProviderInput({...input, outputRoot: join(root, "bad-license"),
      extractArchive: async (path: string, destination: string, selections: string[]) => {
        await extractArchive(path, destination, selections);
        if (path.endsWith("core-one.7z")) {await write(join(destination, "licenses/core-one/LICENSE"), "wrong license\n");}
      }})).rejects.toThrow("EMULATORJS_PROVIDER_MEMBER_INVALID");
    await expect(materializeEmulatorJsProviderInput({...input, catalog: {...input.catalog,
      components: [component, {...component, id: "duplicate"}]}, outputRoot: join(root, "duplicate-member")}))
      .rejects.toThrow("EMULATORJS_PROVIDER_INPUT_CONFIG_INVALID");
    await expect(materializeEmulatorJsProviderInput({...input, catalog: {...input.catalog,
      releases: input.catalog.releases.map(release => ({...release, members: undefined}))},
    outputRoot: join(root, "unpartitioned-frontend")})).rejects.toThrow("EMULATORJS_PROVIDER_INPUT_CONFIG_INVALID");
  });

  it("verifies pinned downloads, selects only declared files and reuses a verified cache", async () => {
    const root = await temporaryRoot();
    const archive = Buffer.from("pinned archive");
    const override = Buffer.from("override core");
    const fetchBytes = vi.fn(async (url: string) => url.endsWith("override.data") ? override : archive);
    const extractArchive = vi.fn(async (_archive: string, destination: string, selections: string[]) => {
      expect(selections).toEqual(["LICENSE", "data/core.data", "data/loader.js"]);
      await write(join(destination, "LICENSE"), "license\n");
      await write(join(destination, "data/core.data"), "archive core\n");
      await write(join(destination, "data/loader.js"), "loader\n");
    });
    const input = {
      cacheRoot: join(root, "downloads"),
      catalog: {
        overrides: [{
          destination: "1.0.0/data/core.data", runtimeCore: "core",
          sha256: sha256(override), sizeBytes: override.byteLength,
          sourceRelease: "0.9.0", url: "https://example.invalid/override.data",
        }],
        releases: [{
          archive: {name: "runtime.7z", sha256: sha256(archive), sizeBytes: archive.byteLength,
            url: "https://example.invalid/runtime.7z"},
          commit: "a".repeat(40), id: "1.0.0", licenseRoots: ["LICENSE"],
          repository: "https://example.invalid/runtime", tag: "v1.0.0",
        }],
        schemaVersion: 1,
      },
      definition: {targets: [{assetPaths: ["assets/1.0.0/data/core.data", "assets/1.0.0/data/loader.js"], implementation: {
        coreAssetPath: "assets/1.0.0/data/core.data", coreSha256: sha256(override),
        coreSizeBytes: override.byteLength, release: "1.0.0", runtimeCore: "core",
      }}]},
      extractArchive,
      fetchBytes,
      outputRoot: join(root, "input"),
    };

    await materializeEmulatorJsProviderInput(input);
    await materializeEmulatorJsProviderInput(input);
    await materializeEmulatorJsProviderInput({
      ...input,
      definition: {targets: [{
        ...input.definition.targets[0],
        implementation: {...input.definition.targets[0]!.implementation, runtimeCore: "renamed-core"},
      }]},
    });
    await materializeEmulatorJsProviderInput({
      ...input,
      catalog: {...input.catalog, releases: [{...input.catalog.releases[0], commit: "b".repeat(40)}]},
    });

    expect(fetchBytes).toHaveBeenCalledTimes(2);
    expect(extractArchive).toHaveBeenCalledTimes(3);
  });
});

async function write(path: string, value: string | Buffer) {
  await mkdir(dirname(path), {recursive: true});
  await writeFile(path, value);
}
async function temporaryRoot() {
  const root = await mkdtemp(join(tmpdir(), "emulatorjs-provider-input-"));
  temporaryRoots.push(root);
  return root;
}
function sha256(value: Uint8Array) {return createHash("sha256").update(value).digest("hex");}
