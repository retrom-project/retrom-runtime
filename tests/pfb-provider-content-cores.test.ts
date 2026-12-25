// @vitest-environment node
import {createHash} from "node:crypto";
import {mkdtemp, mkdir, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect, it} from "vitest";
import {applyRebuiltArcadeDATPairs, pfbCoreInputOverrides, readPFBProviderCoreFiles, requireBaseContentPairs} from "../scripts/pfb-provider-cores.mjs";
import {prepareHostInput} from "../scripts/runtime-host-input.mjs";
import {prepareRuntime} from "../src/runtime/prepare.js";
import {emulatorJsSourceCatalog} from "../src/providers/emulatorjs/source-catalog.js";
import {emulatorJsCoreInputs} from "../scripts/emulatorjs-core-candidate.mjs";

it("loads the full owned Azahar candidate and rejects a missing public base asset or changed bytes", async () => {
  const root = await mkdtemp(join(tmpdir(), "pfb-content-core-"));
  try {
    const directory = join(root, "candidate"); await mkdir(directory);
    const source = emulatorJsCoreInputs(emulatorJsSourceCatalog, {azahar: directory}, true).developmentCores.find(source => source.id === "azahar")!;
    const files = [], index: Record<string, {sha256: string; sizeBytes: number}> = {};
    for (const file of source.files) {
      const bytes = Buffer.from(`owned ${file.filename}`), sha256 = createHash("sha256").update(bytes).digest("hex");
      await writeFile(join(directory, file.filename), bytes);
      files.push({filename: file.filename, sizeBytes: bytes.length, sha256});
      index[file.output.includes("/licenses/") ? `licenses/emulatorjs/${file.output}` : `assets/${file.output}`] = {sha256, sizeBytes: bytes.length};
    }
    await writeFile(join(directory, "retrom-core-candidate.json"), JSON.stringify({
      schemaVersion: 1, kind: "RETROM_CORE_CANDIDATE_V1", coreId: source.id, repository: source.repository,
      adapterAbi: source.adapterAbi, branch: "feat/test", commit: "a".repeat(40), dirty: true,
      sourceTreeSha256: "b".repeat(64), files,
    }));
    await writeFile(join(root, "core-inputs.json"), JSON.stringify({schemaVersion: 1, cores: [{id: source.id, directory}]}));
    expect((await readPFBProviderCoreFiles(root, "emulatorjs", root, index)).map(file => file.path).sort()).toEqual(Object.keys(index).sort());
    const missing = {...index}; delete missing["assets/4.2.3/data/cores/reports/azahar.json"];
    await expect(readPFBProviderCoreFiles(root, "emulatorjs", root, missing)).rejects.toThrow("PFB_PROVIDER_CORE_INPUT_INVALID");
    await writeFile(join(directory, "azahar-thread-wasm.data"), "tampered");
    await expect(readPFBProviderCoreFiles(root, "emulatorjs", root, index)).rejects.toThrow("EMULATORJS_CORE_CANDIDATE_INVALID");
  } finally {await rm(root, {recursive: true, force: true});}
});

it("keeps a base DAT and cartridge catalog paired with their exact core bytes", () => {
  const core = {path: "assets/core.data", sha256: "a".repeat(64)};
  const catalog = {path: "assets/requirements.json", sha256: "b".repeat(64)};
  const targets = [{contentRequirements: {kind: "FLYCAST_CARTRIDGE" as const, platform: "naomi" as const, core, catalog}},
    {arcadeDAT: {format: "ARCADE_XML" as const, core, asset: catalog, provenance: {path: "assets/pair.json", sha256: "c".repeat(64)}}}];
  expect(() => requireBaseContentPairs(targets, [core, catalog])).not.toThrow();
  for (const reference of [core, catalog, targets[1]!.arcadeDAT!.provenance]) {
    expect(() => requireBaseContentPairs(targets, [{...reference, sha256: "f".repeat(64)}]))
      .toThrow("PFB_PROVIDER_CONTENT_PAIR_REQUIRES_BASE_UPDATE");
  }
});

it("derives pfbCoreInputOverrides from core wasm and report files", () => {
  const coreSha = "1".repeat(64), reportSha = "2".repeat(64), threadSha = "3".repeat(64), threadReport = "4".repeat(64);
  expect(pfbCoreInputOverrides([
    {path: "assets/4.2.3/data/cores/fbneo-wasm.data", sha256: coreSha, sizeBytes: 9_196_292},
    {path: "assets/4.2.3/data/cores/reports/fbneo.json", sha256: reportSha, sizeBytes: 117},
    {path: "assets/4.2.3/data/cores/azahar-thread-wasm.data", sha256: threadSha, sizeBytes: 4_035_286},
    {path: "assets/4.2.3/data/cores/reports/azahar.json", sha256: threadReport, sizeBytes: 120},
    {path: "assets/4.2.3/data/cores/fbneo-arcade.dat", sha256: "5".repeat(64), sizeBytes: 100},
    {path: "assets/pcsx2/pcsx2-wasm.data", sha256: "6".repeat(64), sizeBytes: 4_000_000},
  ])).toEqual({
    fbneo: {sha256: coreSha, sizeBytes: 9_196_292, artifactSetSha256: reportSha},
    azahar: {sha256: threadSha, sizeBytes: 4_035_286, artifactSetSha256: threadReport},
  });
  expect(() => pfbCoreInputOverrides([
    {path: "assets/4.2.3/data/cores/supermodel-wasm.data", sha256: coreSha, sizeBytes: 1_365_425},
  ])).toThrow("PFB_PROVIDER_CORE_INPUT_INVALID:report");
});

it("updates arcadeDAT core and provenance only when the DAT matches and provenance verifies the pair", () => {
  const datSha = "a".repeat(64), oldCoreSha = "b".repeat(64), oldPairSha = "c".repeat(64);
  const newCoreSha = "d".repeat(64), untouchedCoreSha = "e".repeat(64);
  const targets = [
    {
      id: "fbneo",
      arcadeDAT: {
        format: "ARCADE_XML" as const,
        asset: {path: "assets/4.2.3/data/cores/fbneo-arcade.dat", sha256: datSha},
        core: {path: "assets/4.2.3/data/cores/fbneo-wasm.data", sha256: oldCoreSha},
        provenance: {path: "assets/4.2.3/data/cores/fbneo-content-pair.json", sha256: oldPairSha},
      },
    },
    {
      id: "fbalpha",
      arcadeDAT: {
        format: "ARCADE_XML" as const,
        asset: {path: "assets/4.2.3/data/cores/fbalpha-arcade.dat", sha256: "1".repeat(64)},
        core: {path: "assets/4.2.3/data/cores/fbalpha-wasm.data", sha256: untouchedCoreSha},
        provenance: {path: "assets/4.2.3/data/cores/fbalpha-content-pair.json", sha256: "2".repeat(64)},
      },
    },
  ];
  const validPair = Buffer.from(JSON.stringify({
    kind: "CORE_DAT_PAIR", schemaVersion: 1,
    core: {filename: "fbneo-wasm.data", sha256: newCoreSha},
    dat: {filename: "fbneo-arcade.dat", sha256: datSha},
  }));
  const validPairSha = createHash("sha256").update(validPair).digest("hex");
  const updated = applyRebuiltArcadeDATPairs(targets, [
    {path: "assets/4.2.3/data/cores/fbneo-arcade.dat", sha256: datSha, contents: Buffer.from("dat")},
    {path: "assets/4.2.3/data/cores/fbneo-wasm.data", sha256: newCoreSha, contents: Buffer.from("core")},
    {path: "assets/4.2.3/data/cores/fbneo-content-pair.json", sha256: validPairSha, contents: validPair},
  ]);
  expect(updated[0]!.arcadeDAT).toEqual({
    format: "ARCADE_XML",
    asset: {path: "assets/4.2.3/data/cores/fbneo-arcade.dat", sha256: datSha},
    core: {path: "assets/4.2.3/data/cores/fbneo-wasm.data", sha256: newCoreSha},
    provenance: {path: "assets/4.2.3/data/cores/fbneo-content-pair.json", sha256: validPairSha},
  });
  expect(updated[1]).toBe(targets[1]);

  expect(() => applyRebuiltArcadeDATPairs(targets, [
    {path: "assets/4.2.3/data/cores/fbneo-arcade.dat", sha256: "9".repeat(64), contents: Buffer.from("changed")},
    {path: "assets/4.2.3/data/cores/fbneo-wasm.data", sha256: newCoreSha, contents: Buffer.from("core")},
    {path: "assets/4.2.3/data/cores/fbneo-content-pair.json", sha256: validPairSha, contents: validPair},
  ])).toThrow("RUNTIME_CORE_ARCADE_DAT_MISMATCH");

  expect(() => applyRebuiltArcadeDATPairs(targets, [
    {path: "assets/4.2.3/data/cores/fbneo-wasm.data", sha256: newCoreSha, contents: Buffer.from("core")},
  ])).toThrow("RUNTIME_CORE_ARCADE_DAT_PAIR_INVALID");

  const wrongCorePair = Buffer.from(JSON.stringify({
    kind: "CORE_DAT_PAIR", schemaVersion: 1,
    core: {filename: "fbneo-wasm.data", sha256: oldCoreSha},
    dat: {filename: "fbneo-arcade.dat", sha256: datSha},
  }));
  expect(() => applyRebuiltArcadeDATPairs(targets, [
    {path: "assets/4.2.3/data/cores/fbneo-wasm.data", sha256: newCoreSha, contents: Buffer.from("core")},
    {path: "assets/4.2.3/data/cores/fbneo-content-pair.json", sha256: "8".repeat(64), contents: wrongCorePair},
  ])).toThrow("RUNTIME_CORE_ARCADE_DAT_PAIR_INVALID");
});

it("loads development fork candidates for historical EmulatorJS components and switches mednafen_psx_hw to single-thread WASM", async () => {
  const root = await mkdtemp(join(tmpdir(), "pfb-dev-fork-"));
  try {
    const psxDir = join(root, "mednafen_psx_hw");
    await mkdir(psxDir);
    const wasmBytes = Buffer.from("single-thread-psx-core");
    const licenseBytes = Buffer.from("GPLv2");
    const sourceBytes = Buffer.from("source-tar-gz");
    const files = [
      {filename: "COPYING", sizeBytes: licenseBytes.length, sha256: createHash("sha256").update(licenseBytes).digest("hex")},
      {filename: "mednafen_psx_hw-wasm.data", sizeBytes: wasmBytes.length, sha256: createHash("sha256").update(wasmBytes).digest("hex")},
      {filename: "source.tar.gz", sizeBytes: sourceBytes.length, sha256: createHash("sha256").update(sourceBytes).digest("hex")},
    ];
    await writeFile(join(psxDir, "COPYING"), licenseBytes);
    await writeFile(join(psxDir, "mednafen_psx_hw-wasm.data"), wasmBytes);
    await writeFile(join(psxDir, "source.tar.gz"), sourceBytes);
    const descriptorBytes = Buffer.from(JSON.stringify({
      schemaVersion: 1, kind: "RETROM_CORE_CANDIDATE_V1", coreId: "mednafen_psx_hw",
      repository: "https://github.com/retrom-project/beetle-psx-libretro",
      adapterAbi: "emulatorjs-state-v1", branch: "feat/on-demand-range", commit: "c".repeat(40),
      dirty: false, sourceTreeSha256: "d".repeat(64), files,
    }));
    await writeFile(join(psxDir, "retrom-core-candidate.json"), descriptorBytes);
    await writeFile(join(root, "core-inputs.json"), JSON.stringify({
      schemaVersion: 1, cores: [{id: "mednafen_psx_hw", directory: psxDir}],
    }));
    const baseIndex: Record<string, {sha256: string; sizeBytes: number}> = {
      "assets/4.2.3/data/cores/mednafen_psx_hw-thread-wasm.data": {sha256: "0".repeat(64), sizeBytes: 1273844},
      "assets/4.2.3/data/cores/reports/mednafen_psx_hw.json": {sha256: "1".repeat(64), sizeBytes: 152},
    };
    const staged = await readPFBProviderCoreFiles(root, "emulatorjs", join(root, "stage"), baseIndex);
    const wasmFile = staged.find(file => file.path === "assets/4.2.3/data/cores/mednafen_psx_hw-wasm.data");
    const reportFile = staged.find(file => file.path === "assets/4.2.3/data/cores/reports/mednafen_psx_hw.json");
    expect(wasmFile?.switchesFromThreaded).toBe(true);
    expect(reportFile).toBeDefined();
    const overrides = pfbCoreInputOverrides(staged.map(file => ({
      path: file.path,
      sizeBytes: file.contents.length,
      sha256: createHash("sha256").update(file.contents).digest("hex"),
      switchesFromThreaded: file.switchesFromThreaded,
    })));
    expect(overrides.mednafen_psx_hw).toEqual({
      sha256: createHash("sha256").update(wasmBytes).digest("hex"),
      sizeBytes: wasmBytes.length,
      artifactSetSha256: createHash("sha256").update(descriptorBytes).digest("hex"),
      asset: "assets/4.2.3/data/cores/mednafen_psx_hw-wasm.data",
      requiresThreads: false,
      artifactFlavor: "OVERRIDE",
    });

    // Verify prepareHostInput + prepareRuntime honors dev-provider.json target capabilities when matched
    const bundleSha = "e".repeat(64);
    const devFingerprint = "f".repeat(64);
    const installDir = join(root, "providers", "installed", "emulatorjs", bundleSha);
    const devDir = join(root, "providers", "dev", "providers", "emulatorjs");
    await mkdir(installDir, {recursive: true});
    await mkdir(devDir, {recursive: true});
    await writeFile(join(devDir, "dev-provider.json"), JSON.stringify({
      schemaVersion: 1,
      providerId: "emulatorjs",
      baseBundleSha256: bundleSha,
      targetFingerprints: {"mednafen-psx-hw": devFingerprint},
      providerManifest: {
        targets: [{
          id: "mednafen-psx-hw",
          capabilities: {
            pause: true, checkpoint: true, screenshot: true, volume: true, videoModes: ["original", "pixel"],
            nativeSettings: true, requiresThreads: true,
          },
        }],
      },
    }));
    const gamePath = join(root, "game.chd");
    const gameBytes = Buffer.from("chd-stub");
    await writeFile(gamePath, gameBytes);
    const gameSha = createHash("sha256").update(gameBytes).digest("hex");
    const baseReq = {
      directory: {platformId: "psx", defaultCoreId: "pcsx_rearmed", allowedCoreIds: ["pcsx_rearmed", "mednafen_psx_hw"]},
      coreId: "mednafen_psx_hw",
      config: {content: {kind: "SINGLE_FILE", entryFile: "game.chd"}},
      files: [{logicalKey: "game.chd", name: "game.chd", sha256: gameSha, sizeBytes: gameBytes.length}],
      locators: {"game.chd": {path: gamePath, offset: 0, sizeBytes: gameBytes.length}},
      providerRoots: {emulatorjs: installDir},
      fingerprints: {"emulatorjs/mednafen-psx-hw": devFingerprint},
    };
    const matched = prepareRuntime(await prepareHostInput(baseReq));
    expect(matched.capabilities.requiresThreads).toBe(true);
    const mismatched = prepareRuntime(await prepareHostInput({
      ...baseReq,
      fingerprints: {"emulatorjs/mednafen-psx-hw": "1".repeat(64)},
    }));
    expect(mismatched.capabilities.requiresThreads).toBe(false);
  } finally {await rm(root, {recursive: true, force: true});}
});
