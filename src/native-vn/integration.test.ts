import {expect, it} from "vitest";
import {configureRuntime} from "../runtime/configure.js";
import {prepareRuntime} from "../runtime/prepare.js";
import {runtimeCatalog} from "../runtime/catalog.js";

const file = (logicalKey: string) => ({name: logicalKey, logicalKey, sizeBytes: 128, sha256: "a".repeat(64)});
const cases = [
  {platformId: "softpal", coreId: "softpal", targetId: "softpal", kind: "SOFTPAL_PROJECT", files: ["data.pac", "voice.pac"]},
] as const;

it("retains the explicit SoftPAL sound interface in Launch options", () => {
  const directory = {platformId: "softpal", defaultCoreId: "softpal", allowedCoreIds: ["softpal"]};
  const files = [file("data.pac")];
  const config = {content: {kind: "SOFTPAL_PROJECT"}, cores: {softpal: {options: {
    language: "jp", textEncoding: "sjis", soundApi: "preloaded",
  }}}};
  const prepared = prepareRuntime({directory, config, files, fingerprints: {"retrom-runtime/softpal": "b".repeat(64)}});
  expect(prepared.targetOptions).toMatchObject({soundApi: "preloaded"});
});

it.each(cases)("prepares $platformId through the shared FILE_TREE path and native save contract", entry => {
  const directory = {platformId: entry.platformId, defaultCoreId: entry.coreId, allowedCoreIds: [entry.coreId]};
  const files = entry.files.map(file);
  const config = configureRuntime({...directory, coreIds: [entry.coreId], files});
  expect(config.content).toEqual({kind: entry.kind});
  const prepared = prepareRuntime({directory, config, files, fingerprints: {[`retrom-runtime/${entry.targetId}`]: "b".repeat(64)}});
  expect(prepared.targetId).toBe(entry.targetId);
  expect(prepared.resources[0]).toMatchObject({kind: "FILE_TREE", files: files.map(f => f.logicalKey)});
  expect(prepared.checkpoint).toMatchObject({semantics: "GAME_SAVE"});
  const catalog = runtimeCatalog();
  expect(catalog.providers.flatMap(provider => provider.targets).find(target => target.id === entry.targetId)?.capabilities)
    .toMatchObject({contentLoading: "ON_DEMAND_AND_PRELOAD", standardGamepad: true});
  expect(catalog.bindings.find(binding => binding.coreId === entry.coreId)?.storageLayout).toBe("ZIP_STORE");
});

it.each(cases)("rejects unrelated content and case collisions for $platformId", entry => {
  const directory = {platformId: entry.platformId, coreIds: [entry.coreId]};
  expect(() => configureRuntime({...directory, files: [file("readme.txt")]})).toThrow();
  expect(() => configureRuntime({...directory, files: [...entry.files, entry.files[0].toUpperCase()].map(file)})).toThrow();
});

it.each(cases)("keeps reserved preprocessing files out of the $platformId base project", entry => {
  const directory = {platformId: entry.platformId, defaultCoreId: entry.coreId, allowedCoreIds: [entry.coreId]};
  const files = [...entry.files, ".retrom/patches/example/player.exe", ".RETROM/launches/default.json"].map(file);
  const config = configureRuntime({...directory, coreIds: [entry.coreId], files: entry.files.map(file)});
  expect(() => configureRuntime({...directory, coreIds: [entry.coreId], files})).toThrow("RUNTIME_PATCH_MANIFEST_INVALID");
  const prepared = prepareRuntime({directory, config, files, fingerprints: {[`retrom-runtime/${entry.targetId}`]: "b".repeat(64)}});
  expect(prepared.resources[0]?.files).toEqual(entry.files);
  expect(() => configureRuntime({...directory, coreIds: [entry.coreId], files: [
    file("readme.txt"), file(".retrom/patches/example/data.pac"), file(".retrom/patches/example/player.exe"),
  ]})).toThrow();
});
