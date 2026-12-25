import {expect, it} from "vitest";
import {configureRuntime} from "./configure.js";
import {prepareRuntime} from "./prepare.js";
import {contentEntryExtensions, runtimeCatalog} from "./catalog.js";

it("preserves archives declared as native single-file entries while unpacking ordinary ROM containers", () => {
  const bindings = runtimeCatalog().bindings;
  expect(bindings.find(binding => binding.coreId === "supermodel")).toMatchObject({archiveExtensions: ["zip"]});
  expect(bindings.find(binding => binding.coreId === "fceumm")).not.toHaveProperty("archiveExtensions");
  expect(bindings.find(binding => binding.coreId === "onscripter_yuri")).not.toHaveProperty("archiveExtensions");
});

it("selects original Model 3 ZIPs supported by the shipped Supermodel core", () => {
  const configure = (name: string) => configureRuntime({platformId: "model3", coreIds: ["supermodel"],
    files: [{logicalKey: name, name, sizeBytes: 1024, sha256: "a".repeat(64)}]});
  expect(configure("cartridge.zip").content).toEqual({kind: "SINGLE_FILE", entryFile: "cartridge.zip"});
  expect(configure("CARTRIDGE.ZIP").content).toEqual({kind: "SINGLE_FILE", entryFile: "CARTRIDGE.ZIP"});
  expect(() => configure("disc.chd")).toThrow("RUNTIME_ENTRY_REQUIRED");
});

it("selects standalone disc images over incidental .cue sheets on PS2 while keeping .cue priority on game-files CD cores", () => {
  const file = (name: string) => ({logicalKey: name, name, sizeBytes: 2048, sha256: "a".repeat(64)});
  expect(contentEntryExtensions("ps2", "play")).toEqual(["chd", "iso"]);
  expect(contentEntryExtensions("ps2", "pcsx2")).not.toContain("cue");
  expect(contentEntryExtensions("psx", "pcsx_rearmed")).toContain("cue");

  const ps2BinCue = [file("game.bin"), file("game.cue")];
  const ps2Config = configureRuntime({platformId: "ps2", coreIds: ["pcsx2", "play"], files: ps2BinCue});
  expect(ps2Config.content).toEqual({kind: "SINGLE_FILE", entryFile: "game.bin"});
  const preparedPcsx2 = prepareRuntime({
    directory: {platformId: "ps2", defaultCoreId: "pcsx2", allowedCoreIds: ["pcsx2", "play"]},
    config: ps2Config,
    files: ps2BinCue,
    coreId: "pcsx2",
    fingerprints: {"retrom-runtime/pcsx2-ps2": "b".repeat(64)},
  });
  expect(preparedPcsx2.resources[0]).toMatchObject({role: "game", kind: "SEEKABLE_BLOB", files: ["game.bin"]});

  const ps2IsoCue = [file("game.iso"), file("game.cue")];
  const playOnlyConfig = configureRuntime({platformId: "ps2", coreIds: ["play"], files: ps2IsoCue});
  expect(playOnlyConfig.content).toEqual({kind: "SINGLE_FILE", entryFile: "game.iso"});
  expect(() => configureRuntime({platformId: "ps2", coreIds: ["play"], files: ps2BinCue})).toThrow("RUNTIME_ENTRY_REQUIRED");

  const psxConfig = configureRuntime({platformId: "psx", coreIds: ["pcsx_rearmed", "mednafen_psx_hw"], files: ps2BinCue});
  expect(psxConfig.content).toEqual({kind: "SINGLE_FILE", entryFile: "game.cue"});
});
