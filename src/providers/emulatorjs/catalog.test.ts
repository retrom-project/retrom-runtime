import {describe, expect, it} from "vitest";

import {BLOCK_BYTES} from "../../content-io/source.js";
import {MAX_FETCH_BYTES} from "../../content-io/fetch-policy.js";
import {contentLimits} from "../../content-io/limits.js";
import {arcadeZipFetchPolicy, discRangeFetchPolicy, supermodelZipFetchPolicy} from "../../provider/content-policies.js";
import {asyncRangeCore, emulatorJsDisableCue, workerReadBridgeCore} from "./disc-mount.js";
import {projectProviderManifest} from "../../provider/manifest.js";
import {validateProviderManifest} from "../../provider/contract.js";
import {emulatorJsProviderDefinition} from "./catalog.js";

describe("EmulatorJS Provider declarations", () => {
  it("selects separate Atari 8-bit and XEGS machines from one verified core", () => {
    const standard = emulatorJsProviderDefinition.targets.find((target) => target.id === "atari800");
    const xegs = emulatorJsProviderDefinition.targets.find((target) => target.id === "atari800-xegs");
    expect(standard?.implementation).toMatchObject({runtimeCore: "atari800",
      defaultOptions: {atari800_system: "800XL (64K)", atari800_os_xl: "AltirraOS"}});
    expect(xegs?.implementation).toMatchObject({runtimeCore: "atari800",
      defaultOptions: {atari800_system: "XEGS", atari800_os_xl: "AltirraOS"}});
    expect(xegs?.implementation.coreSha256).toBe(standard?.implementation.coreSha256);
  });

  it("declares NeoCD with upstream load options and bounded single-disc storage", () => {
    const target = emulatorJsProviderDefinition.targets.find((entry) => entry.id === "neocd")!;
    expect(target.inputs.find(input => input.role === "game")?.kind).toBe("SEEKABLE_BLOB");
    expect(target.implementation).toMatchObject({runtimeCore: "neocd", contentKinds: ["SINGLE_FILE"],
      defaultOptions: {neocd_region: "Japan", neocd_cdspeedhack: "On", neocd_loadskip: "On"}});
    const manifest = projectProviderManifest(emulatorJsProviderDefinition).targets.find((entry) => entry.id === "neocd")!;
    expect(manifest.checkpoint?.writeFormat).toBe("emulatorjs-state-v1-storage-v1");
    expect(manifest.capabilities).toMatchObject({standardGamepad: true, pause: true, screenshot: true, requiresThreads: false});
  });

  it("gives Flycast a bounded, distinct instant checkpoint contract and single-disc target", () => {
    const manifest = projectProviderManifest(emulatorJsProviderDefinition);
    const target = manifest.targets.find((entry) => entry.id === "flycast")!;
    const declaration = emulatorJsProviderDefinition.targets.find((entry) => entry.id === "flycast")!;
    expect(declaration.inputs.find(input => input.role === "game")?.kind).toBe("SEEKABLE_BLOB");
    expect(declaration.contentIO.game).toMatchObject({mode: "RANGE", bridge: "ASYNC", result: "READER"});
    expect(target.checkpoint).toEqual({maxBytes: 268435456, semantics: "INSTANT",
      readFormats: ["flycast-state-v1-storage-v1"], writeFormat: "flycast-state-v1-storage-v1"});
    expect(target.capabilities).toMatchObject({standardGamepad: true, pause: true, screenshot: true, requiresThreads: false});
  });
  it("declares separate arcade targets backed by the same Flycast bytes", () => {
    const dreamcast = emulatorJsProviderDefinition.targets.find((entry) => entry.id === "flycast")!;
    for (const id of ["flycast-naomi", "flycast-naomi2", "flycast-atomiswave"]) {
      const target = emulatorJsProviderDefinition.targets.find((entry) => entry.id === id);
      expect(target?.implementation).toMatchObject({
        runtimeCore: "flycast", coreSha256: dreamcast.implementation.coreSha256,
        contentKinds: ["SINGLE_FILE"],
      });
      expect(target?.adapterId).toBe("emulatorjs-flycast");
      expect(target?.inputs.find(input => input.role === "game")?.kind).toBe("SEEKABLE_BLOB");
      expect(target?.contentIO.game).toMatchObject({mode: "RANGE", bridge: "ASYNC", result: "READER"});
    }
  });
  it("limits PSP output and writes compressed states while retaining raw saves", () => {
    const manifest = projectProviderManifest(emulatorJsProviderDefinition);
    expect(manifest.targets.find((target) => target.id === "ppsspp")?.checkpoint).toMatchObject({
      writeFormat: "emulatorjs-state-v1-storage-v1", readFormats: ["emulatorjs-state-v1-storage-v1"],
    });
    expect(emulatorJsProviderDefinition.targets.find((target) => target.id === "ppsspp")?.implementation)
      .toMatchObject({outputSizeLimit: {width: 960, height: 544}});
    const pspAssets = emulatorJsProviderDefinition.targets.find((target) => target.id === "ppsspp")!.assetPaths;
    expect(pspAssets).toContain("assets/4.2.3/data/cores/ppsspp-assets.zip");
    expect(pspAssets).toContain("assets/4.2.3/data/compression/extractzip.js");
    for (const target of manifest.targets.filter((target) =>
      !target.id.startsWith("flycast") && !["ppsspp", "bsnes", "gam4980", "lavaxemu", "lutro", "daphne"].includes(target.id))) {
      expect(target.checkpoint?.writeFormat).toBe("emulatorjs-state-v1-storage-v1");
    }
  });
  it("declares Lutro native game saves with a separate bounded format", () => {
    const target = projectProviderManifest(emulatorJsProviderDefinition).targets.find(entry => entry.id === "lutro")!;
    expect(target.checkpoint).toEqual({maxBytes: 16 * 1024 * 1024, semantics: "GAME_SAVE",
      readFormats: ["lutro-native-v1-storage-v1"], writeFormat: "lutro-native-v1-storage-v1"});
  });
  it("uses last declaration wins for exactly seventy-six current core targets", () => {
    const manifest = projectProviderManifest(emulatorJsProviderDefinition);
    expect(validateProviderManifest(manifest)).toBe(manifest);
    expect(manifest.providerId).toBe("emulatorjs");
    expect(manifest.providerVersion).toBe("0.0.0-dev");
    expect(manifest.targets).toHaveLength(77);
    expect(new Set(manifest.targets.map((target) => target.id)).size).toBe(77);
    for (const targetId of ["dosbox-pure", "genesis-plus-gx-wide", "azahar", "freeintv"]) {
      const target = emulatorJsProviderDefinition.targets.find((entry) => entry.id === targetId);
      expect(target?.implementation.release).toBe("4.2.3");
    }
    expect(emulatorJsProviderDefinition.targets.find((entry) => entry.id === "dosbox-pure")?.implementation)
      .toMatchObject({artifactFlavor: "THREAD_WASM", runtimeCore: "dosbox_pure"});
  });

  it("adds the eight EmulatorJS 4.2.3 cores as single-file targets", () => {
    const targetIds = [
      "fuse", "gearcoleco", "prboom", "puae", "vice-x128", "vice-x64sc", "vice-xvic", "virtualjaguar",
    ];
    for (const targetId of targetIds) {
      const target = emulatorJsProviderDefinition.targets.find((entry) => entry.id === targetId);
      expect(target, targetId).toBeDefined();
      expect(target?.implementation).toMatchObject({
        artifactFlavor: targetId === "puae" ? "THREAD_WASM" : ["vice-xvic", "virtualjaguar"].includes(targetId) ? "OVERRIDE" : "WASM",
        contentKinds: ["SINGLE_FILE"], release: "4.2.3",
      });
      expect(target?.requiresThreads, targetId).toBe(targetId === "puae");
    }
    expect(emulatorJsProviderDefinition.targets.find((entry) => entry.id === "fuse")?.implementation.defaultOptions)
      .toMatchObject({keyboardInput: "enabled"});
  });

  it("keeps runtime selection private while publishing exact frame and thread contracts", () => {
    const manifest = projectProviderManifest(emulatorJsProviderDefinition);
    expect(manifest.targets.every((target) => target.capabilities.frameMode === "SAME_ORIGIN_BLANK"))
      .toBe(true);
    expect(manifest.targets.find((target) => target.id === "azahar")?.capabilities.requiresThreads).toBe(true);
    expect(manifest.targets.find((target) => target.id === "fceumm")?.capabilities.requiresThreads).toBe(false);
    expect(JSON.stringify(manifest)).not.toContain("runtimeCore");
    expect(JSON.stringify(manifest)).not.toContain("artifactFlavor");
    expect(JSON.stringify(manifest)).not.toContain("adapterId");
  });

  it("preserves core-specific options, startup actions and content-resource lanes", () => {
    const ppsspp = emulatorJsProviderDefinition.targets.find((target) => target.id === "ppsspp");
    const yabause = emulatorJsProviderDefinition.targets.find((target) => target.id === "yabause");
    expect(ppsspp?.implementation.startupActions).toHaveLength(2);
    expect(yabause?.implementation.contentKinds).toEqual(["SINGLE_FILE"]);
    expect(yabause?.inputs.map((input) => input.kind)).toEqual([
      "SEEKABLE_BLOB", "BIOS_BUNDLE", "EXTERNAL_FILE_SET",
      "EXTERNAL_FILE_SET", "EXTERNAL_FILE_SET",
    ]);
  });

  it.each([
    "same-cdi", "pcsx-rearmed", "mednafen-psx-hw", "yabause", "opera",
    "mednafen-pce", "mednafen-pcfx", "azahar", "desmume", "desmume2015", "puae",
  ])("declares %s with seekable on-demand Range game + game-files inputs and adaptive fetchPolicy", (id) => {
    const target = emulatorJsProviderDefinition.targets.find(entry => entry.id === id)!;
    const manifest = projectProviderManifest(emulatorJsProviderDefinition).targets.find(entry => entry.id === id)!;
    expect(target.inputs.find(input => input.role === "game")?.kind).toBe("SEEKABLE_BLOB");
    for (const role of ["game", "game-files"] as const) {
      expect(target.contentIO[role]).toEqual({
        mode: "RANGE", bridge: "ASYNC", result: "READER",
        maxFileBytes: id === "azahar" && role === "game" ? contentLimits.largeRom : contentLimits.signedDisc,
        workspace: "NONE", writes: "DENY", contentLengthPolicy: "EXACT_IF_PRESENT",
      });
    }
    expect(target.fetchPolicy).toEqual(discRangeFetchPolicy);
    expect(manifest.capabilities.contentLoading).toBe("ON_DEMAND_AND_PRELOAD");
    expect(asyncRangeCore(target.implementation.runtimeCore)).toBe(true);
    expect(workerReadBridgeCore(target.implementation.runtimeCore)).toBe(target.requiresThreads);
  });

  it("pins cdimagecache disabled on mednafen_pce and mednafen_pcfx and disables synthetic cue on mednafen_psx_hw", () => {
    expect(emulatorJsProviderDefinition.targets.find(entry => entry.id === "mednafen-pce")?.implementation.defaultOptions)
      .toMatchObject({pce_cdimagecache: "disabled"});
    expect(emulatorJsProviderDefinition.targets.find(entry => entry.id === "mednafen-pcfx")?.implementation.defaultOptions)
      .toMatchObject({pcfx_cdimagecache: "disabled"});
    expect(emulatorJsDisableCue("mednafen_psx_hw")).toBe(true);
  });

  it.each(["azahar", "fbneo", "fbalpha"])("requires a native content receipt for %s", (id) => {
    const target = emulatorJsProviderDefinition.targets.find(target => target.id === id);
    expect(target?.implementation.contentAcceptance).toBe("CORE_RESULT_V1");
  });

  it.each(["fbneo", "supermodel"])("declares %s with seekable Range ZIP inputs and expected arcade fetchPolicy", (id) => {
    const target = emulatorJsProviderDefinition.targets.find(entry => entry.id === id)!;
    const manifest = projectProviderManifest(emulatorJsProviderDefinition).targets.find(entry => entry.id === id)!;
    expect(target.inputs.find(input => input.role === "game")?.kind).toBe("SEEKABLE_BLOB");
    for (const role of ["game", "parent", "external"] as const) {
      expect(target.contentIO[role]).toEqual({
        mode: "RANGE", bridge: "ASYNC", result: "READER", maxFileBytes: contentLimits.signedDisc,
        workspace: "NONE", writes: "DENY", contentLengthPolicy: "EXACT_IF_PRESENT",
      });
    }
    if (id === "supermodel") {
      expect(target.fetchPolicy).toEqual(supermodelZipFetchPolicy);
      expect(target.fetchPolicy).toEqual({smallFileThresholdBytes: 4 * BLOCK_BYTES, networkWindowBytes: MAX_FETCH_BYTES});
    } else {
      expect(target.fetchPolicy).toEqual(arcadeZipFetchPolicy);
      expect(target.fetchPolicy).toEqual({smallFileThresholdBytes: 4 * BLOCK_BYTES, networkWindowBytes: BLOCK_BYTES});
    }
    expect(manifest.capabilities.contentLoading).toBe("ON_DEMAND_AND_PRELOAD");
    expect(JSON.stringify(manifest)).not.toContain("fetchPolicy");
  });

  it("keeps non-migrated EmulatorJS arcade cores on eager ROM_BLOB loading without arcade fetchPolicy", () => {
    for (const id of ["fbalpha", "mame2003", "mame2003-plus"]) {
      const target = emulatorJsProviderDefinition.targets.find(entry => entry.id === id)!;
      expect(target.inputs.find(input => input.role === "game")?.kind).toBe("ROM_BLOB");
      expect(target.contentIO.game).toMatchObject({mode: "EAGER", result: "BYTES"});
      expect(target.contentIO.parent).toMatchObject({mode: "EAGER", result: "BLOB"});
      expect(target.contentIO.external).toMatchObject({mode: "EAGER", result: "BLOB"});
      expect(target.fetchPolicy).toBeUndefined();
    }
  });

  it("declares the core compatibility report that EmulatorJS loads at runtime", () => {
    for (const target of emulatorJsProviderDefinition.targets) {
      const {release, runtimeCore} = target.implementation;
      expect(target.assetPaths).toContain(`assets/${release}/data/cores/reports/${runtimeCore}.json`);
    }
  });

});
it("omits absent optional DAT declarations from canonical Provider build input", () => {
  const targets = emulatorJsProviderDefinition.targets;
  for (const target of targets) {
    expect(Object.values(target)).not.toContain(undefined);
    if (["fbalpha", "fbneo", "mame2003", "mame2003-plus"].includes(target.id)) {
      expect(target).toHaveProperty("romSetSelection");
    } else {
      expect(target).not.toHaveProperty("romSetSelection");
    }
  }
});
