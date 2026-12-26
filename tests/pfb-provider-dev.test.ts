// @vitest-environment node

import {mkdtemp, mkdir, readFile, readdir, rm, writeFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach, describe, expect, it, vi} from "vitest";

import {buildPFBProviderDev, buildPFBProvidersDev, selectedPFBProviderDevInput} from "../scripts/pfb-provider-dev.mjs";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((path) => rm(path, {force: true, recursive: true})));
});

describe("PFB loose provider", () => {
  it("builds both installed adapters and removes a duplicate descriptor when the selected Provider changes", async () => {
    const root = await temporaryRoot(), installedRoot = join(root, "installed"), outputRoot = join(root, "dev");
    const bundle = "a".repeat(64), activePath = join(root, "active.json"), entryPoint = join(root, "entry.ts");
    const ids = ["retrom-runtime", "emulatorjs"];
    for (const providerId of ids) {
      const installation = join(installedRoot, providerId, bundle);
      await mkdir(installation, {recursive: true});
      await writeFile(join(installation, "provider.json"), JSON.stringify({providerId, providerVersion: "0.62.0",
        targets: [{id: "butterscotch", assetPaths: []}]}));
      await writeFile(join(installation, "integrity.json"), JSON.stringify({files: []}));
    }
    await writeFile(activePath, JSON.stringify({providers: ids.map(providerId => ({providerId,
      bundleSha256: bundle, installationPath: `${providerId}/${bundle}`, targets: [{id: "butterscotch", checkpoint: null}]}))}));
    await writeFile(entryPoint, "export const providerApiVersion=1;\n");
    const input = {activePath, entryPoint, installedRoot, outputRoot, assetsByProvider: {}};
    const first = await buildPFBProvidersDev({...input, providerId: "retrom-runtime"});
    expect(Object.keys(first).sort()).toEqual([...ids].sort());
    const additional = join(outputRoot, "providers", "emulatorjs", "dev-provider.json");
    expect(JSON.parse(await readFile(additional, "utf8")).providerId).toBe("emulatorjs");
    await buildPFBProvidersDev({...input, providerId: "emulatorjs"});
    expect(JSON.parse(await readFile(join(outputRoot, "dev-provider.json"), "utf8")).providerId).toBe("emulatorjs");
    expect(JSON.parse(await readFile(join(outputRoot, "providers", "retrom-runtime", "dev-provider.json"), "utf8")).providerId)
      .toBe("retrom-runtime");
    await expect(readFile(additional)).rejects.toMatchObject({code: "ENOENT"});
    await writeFile(join(outputRoot, "core-inputs.json"), JSON.stringify({schemaVersion: 1, cores: []}));
    await expect(buildPFBProvidersDev({...input, providerId: "emulatorjs"})).rejects.toThrow("PFB_PROVIDER_CORE_INPUT_INVALID");
  });
  it.each([undefined, "ARBITRARY"])("requires the declared checkpoint semantics at the active-input boundary (%s)", async (semantics) => {
    const root = await temporaryRoot(), installedRoot = join(root, "installed"), outputRoot = join(root, "dev");
    const bundle = "a".repeat(64), installation = join(installedRoot, "retrom-runtime", bundle);
    await mkdir(installation, {recursive: true});
    await mkdir(outputRoot);
    await writeFile(join(outputRoot, "dev-provider.json"), "last-valid-revision\n");
    await writeFile(join(installation, "provider.json"), JSON.stringify({providerId: "retrom-runtime", targets: []}));
    await writeFile(join(installation, "integrity.json"), JSON.stringify({files: []}));
    const activePath = join(root, "active.json"), entryPoint = join(root, "entry.ts");
    await writeFile(entryPoint, "export const providerApiVersion=1;\n");
    await writeFile(activePath, JSON.stringify({providers: [{providerId: "retrom-runtime", bundleSha256: bundle,
      installationPath: `retrom-runtime/${bundle}`, targets: [{id: "butterscotch", checkpoint: {
        writeFormat: "native-v1", readFormats: ["native-v1"], maxBytes: 1024, semantics,
      }}]}]}));
    await expect(buildPFBProviderDev({activePath, entryPoint, installedRoot, outputRoot, localAssets: []}))
      .rejects.toThrow("PFB_PROVIDER_BASE_INVALID");
    expect(await readFile(join(outputRoot, "dev-provider.json"), "utf8")).toBe("last-valid-revision\n");
  });
  it("defaults to retrom-runtime and validates an explicit persisted provider selection", async () => {
    const root = await temporaryRoot();
    expect((await selectedPFBProviderDevInput(root)).providerId).toBe("retrom-runtime");
    await writeFile(join(root, "provider-id"), "emulatorjs\n");
    expect(await selectedPFBProviderDevInput(root)).toMatchObject({
      providerId: "emulatorjs", entryPoint: expect.stringMatching(/src\/providers\/emulatorjs\/module\.ts$/u),
    });
    await writeFile(join(root, "provider-id"), "../emulatorjs\n");
    await expect(selectedPFBProviderDevInput(root)).rejects.toThrow("PFB_PROVIDER_DEV_INPUT_INVALID:provider-id");
  });
  it.each(["retrom-runtime", "emulatorjs"] as const)("[PK-04] UNIT/loose-%s [X-19] UNIT/old-base atomically publishes declared assets and preserves the last valid revision", async (providerId) => {
    const root = await temporaryRoot();
    const installedRoot = join(root, "installed");
    const outputRoot = join(root, "dev");
    const bundle = "a".repeat(64);
    const installation = join(installedRoot, providerId, bundle);
    await mkdir(join(installation, "assets/butterscotch"), {recursive: true});
    const baseAsset = "export const base=true;\n";
    await writeFile(join(installation, "assets/butterscotch/worker.mjs"), baseAsset);
    await writeFile(join(installation, "provider.json"), JSON.stringify({
      schemaVersion: 1,
      providerId,
      providerVersion: "0.16.8",
      providerApiVersion: 1,
      clientModulePath: "client.mjs",
      targets: [{id: "butterscotch", assetPaths: ["assets/butterscotch/worker.mjs"]}],
    }));
    await writeFile(join(installation, "integrity.json"), JSON.stringify({
      schemaVersion: 1,
      files: [{
        path: "assets/butterscotch/worker.mjs",
        sizeBytes: Buffer.byteLength(baseAsset),
        sha256: sha256(baseAsset),
        mediaType: "text/javascript; charset=utf-8",
      }],
    }));
    const activePath = join(root, "active.json");
    await writeFile(activePath, JSON.stringify({
      schemaVersion: 1,
      providers: [{
        providerId,
        bundleSha256: bundle,
        installationPath: `${providerId}/${bundle}`,
        targets: [{id: "butterscotch", checkpoint: null}],
      }],
    }));
    const localAsset = join(root, "worker.mjs");
    await writeFile(localAsset, "export const changed=1;\n");
    const entryPoint = join(root, "entry.ts");
    await writeFile(entryPoint, "export const providerApiVersion=1; export const assets=__RETROM_PROVIDER_ASSET_INDEX__;\n");
    const first = await buildPFBProviderDev({
      activePath, entryPoint, installedRoot, providerId,
      localAssets: [{source: localAsset, output: "runtime/butterscotch/worker.mjs"}],
      outputRoot,
    });
    await writeFile(entryPoint, "export const providerVersion=__RETROM_PROVIDER_VERSION__; export const providerApiVersion=1; export const assets=__RETROM_PROVIDER_ASSET_INDEX__;\n");
    await writeFile(localAsset, "export const changed=2;\n");
    const second = await buildPFBProviderDev({
      activePath, entryPoint, installedRoot, providerId,
      localAssets: [{source: localAsset, output: "runtime/butterscotch/worker.mjs"}],
      outputRoot,
    });
    expect(second.moduleSha256).not.toBe(first.moduleSha256);
    expect(await readFile(join(outputRoot, "files", first.moduleSha256), "utf8")).toContain("providerApiVersion");
    const descriptor = JSON.parse(await readFile(join(outputRoot, "dev-provider.json"), "utf8"));
    expect(Object.keys(descriptor).sort()).toEqual(["baseBundleSha256", "files", "providerId", "providerManifest", "schemaVersion", "targetFingerprints"]);
    expect(await readdir(outputRoot)).toEqual(["dev-provider.json", "files"]);
    expect(descriptor.baseBundleSha256).toBe(bundle);
    expect(descriptor.providerId).toBe(providerId);
    expect(descriptor.files.map((file: {path: string}) => file.path)).toEqual([
      "assets/butterscotch/worker.mjs", "client.mjs",
    ]);
    expect(await readFile(join(outputRoot, "files", descriptor.files[0].sha256), "utf8"))
      .toBe("export const changed=2;\n");
    expect(descriptor.files.every((file: object) => !Object.hasOwn(file, "contentBase64"))).toBe(true);
    const client = await readFile(join(outputRoot, "files", descriptor.files[1].sha256), "utf8");
    expect(client).toContain("providerApiVersion");
    const module = await import(`data:text/javascript;base64,${Buffer.from(client).toString("base64")}`);
    expect(module.providerApiVersion).toBe(1);
    expect(module.providerVersion).toBe("0.16.8");
    expect(client).toContain(sha256("export const changed=2;\n"));
    expect(client).not.toContain(sha256(baseAsset));
    expect(sha256(client)).toBe(second.moduleSha256);

    // A local worker cannot add an undeclared asset to an old installed base.
    const beforeInvalidAsset = await readFile(join(outputRoot, "dev-provider.json"), "utf8");
    await expect(buildPFBProviderDev({
      activePath, entryPoint, installedRoot, providerId,
      localAssets: [{source: localAsset, output: "runtime/content-io/worker.mjs"}], outputRoot,
    })).rejects.toThrow("PFB_PROVIDER_BASE_INVALID:undeclared-asset");
    expect(await readFile(join(outputRoot, "dev-provider.json"), "utf8")).toBe(beforeInvalidAsset);

    // A failed rebuild cannot replace the complete, previously working payload.
    const published = await readFile(join(outputRoot, "dev-provider.json"), "utf8");
    await writeFile(entryPoint, "export const = ;\n");
    await expect(buildPFBProviderDev({
      activePath, entryPoint, installedRoot, providerId,
      localAssets: [{source: localAsset, output: "runtime/butterscotch/worker.mjs"}],
      outputRoot,
    })).rejects.toThrow();
    expect(await readFile(join(outputRoot, "dev-provider.json"), "utf8")).toBe(published);
    expect(await readdir(outputRoot)).toEqual(["dev-provider.json", "files"]);

    await writeFile(activePath, JSON.stringify({
      schemaVersion: 1,
      providers: [{
        providerId,
        bundleSha256: bundle,
        installationPath: `${providerId}/${bundle}`,
        targets: [{
          id: "butterscotch", checkpoint: null, targetContractSha256: "b".repeat(64),
        }],
      }],
    }));
    await expect(buildPFBProviderDev({
      activePath, entryPoint, installedRoot, providerId,
      localAssets: [{source: localAsset, output: "runtime/butterscotch/worker.mjs"}],
      outputRoot,
    })).rejects.toThrow("PFB_PROVIDER_BASE_INVALID");
  });

  it("publishes dynamic code-split client chunks into dev-provider.json and files/", async () => {
    const root = await temporaryRoot();
    const installedRoot = join(root, "installed");
    const outputRoot = join(root, "dev");
    const bundle = "b".repeat(64);
    const installation = join(installedRoot, "retrom-runtime", bundle);
    await mkdir(installation, {recursive: true});
    await writeFile(join(installation, "provider.json"), JSON.stringify({
      schemaVersion: 1,
      providerId: "retrom-runtime",
      providerVersion: "0.16.8",
      providerApiVersion: 1,
      clientModulePath: "client.mjs",
      targets: [{id: "butterscotch", assetPaths: []}],
    }));
    await writeFile(join(installation, "integrity.json"), JSON.stringify({schemaVersion: 1, files: []}));
    const activePath = join(root, "active.json");
    await writeFile(activePath, JSON.stringify({
      schemaVersion: 1,
      providers: [{
        providerId: "retrom-runtime",
        bundleSha256: bundle,
        installationPath: `retrom-runtime/${bundle}`,
        targets: [{id: "butterscotch", checkpoint: null}],
      }],
    }));
    await writeFile(join(root, "lazy.ts"), "export const answer = 42;\n");
    const entryPoint = join(root, "entry.ts");
    await writeFile(entryPoint, "export const providerApiVersion = 1; export const load = () => import('./lazy.js');\n");
    await buildPFBProviderDev({activePath, entryPoint, installedRoot, providerId: "retrom-runtime", localAssets: [], outputRoot});
    const descriptor = JSON.parse(await readFile(join(outputRoot, "dev-provider.json"), "utf8"));
    const paths = descriptor.files.map((file: {path: string}) => file.path);
    expect(paths).toContain("client.mjs");
    const chunks = paths.filter((path: string) => path.startsWith("chunks/"));
    expect(chunks.length).toBe(1);
    const chunkEntry = descriptor.files.find((file: {path: string}) => file.path === chunks[0]);
    expect(await readFile(join(outputRoot, "files", chunkEntry.sha256), "utf8")).toContain("42");
  });
});

async function temporaryRoot() {
  const root = await mkdtemp(join(tmpdir(), "retrom-pfb-provider-"));
  temporaryRoots.push(root);
  return root;
}

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

vi.mock("../scripts/runtime-fingerprints.mjs", () => ({fingerprintProvider: async (definition: {targets: {id: string}[]}) =>
  Object.fromEntries(definition.targets.map(target => [target.id, {fingerprint: "a".repeat(64), inputs: []}]))}));
