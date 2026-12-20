import {describe, expect, it} from "vitest";
import {configureRuntime} from "../../runtime/configure.js";
import {prepareRuntime} from "../../runtime/prepare.js";
import {createRetromDefaultControls, emulatorControlScheme} from "./default-controls.js";
import {emulatorJsProviderDefinition} from "./catalog.js";

const digest = (fill: string) => fill.repeat(64);
const directory = {platformId: "lavax", defaultCoreId: "lavaxemu", allowedCoreIds: ["lavaxemu"]};
const fingerprints = {"emulatorjs/lavaxemu": digest("a")};

describe("LavaX (LavaXEmu) runtime", () => {
  it("maps directions, native A confirm (Enter) and native B cancel (Escape) one-to-one", () => {
    expect(emulatorControlScheme("lavaxemu", "4.2.3")).toBe("snes");
    const controls = createRetromDefaultControls("lavaxemu")[0];
    expect(controls).toMatchObject({
      8: {value: "k", value2: "BUTTON_1"}, 0: {value: "j", value2: "BUTTON_2"},
      4: {value: "w", value2: "DPAD_UP"}, 5: {value: "s", value2: "DPAD_DOWN"},
      6: {value: "a", value2: "DPAD_LEFT"}, 7: {value: "d", value2: "DPAD_RIGHT"},
    });
    const mapped = Object.values(controls).flatMap(control => control.value2 ? [control.value2] : []);
    expect(new Set(mapped).size).toBe(mapped.length);
  });

  it("declares LavaXEmu with keyboard input enabled and an independent instant checkpoint format", () => {
    const target = emulatorJsProviderDefinition.targets.find(entry => entry.id === "lavaxemu");
    expect(target).toMatchObject({
      adapterId: "emulatorjs-lavaxemu",
      implementation: {
        runtimeCore: "lavaxemu",
        contentKinds: ["SINGLE_FILE"],
        defaultOptions: {keyboardInput: "enabled"},
      },
    });
    const adapter = emulatorJsProviderDefinition.adapters.find(entry => entry.id === "emulatorjs-lavaxemu");
    expect(adapter?.capabilities.standardGamepad).toBe(true);
    expect(adapter?.capabilities.checkpoint).toBe(true);
    expect(adapter?.checkpoint).toEqual({
      semantics: "INSTANT",
      readFormats: ["lavaxemu-state-v1-storage-v1"],
      writeFormat: "lavaxemu-state-v1-storage-v1",
    });
  });

  it("prepares single .lav/.pac programs without companion resources", () => {
    const files = [{logicalKey: "game.lav", name: "game.lav", sizeBytes: 2048, sha256: digest("1")}];
    const config = configureRuntime({platformId: "lavax", coreIds: ["lavaxemu"], files});
    const prepared = prepareRuntime({directory, config, files, fingerprints});
    expect(prepared.targetId).toBe("lavaxemu");
    expect(prepared.resources).toEqual([{role: "game", kind: "ROM_BLOB", ordinal: 0, entryFile: "game.lav", files: ["game.lav"]}]);
  });

  it("attaches LavaData/GVMdata/root companion files as game-files with relative virtual paths", () => {
    const files = [
      {logicalKey: "DQM2.lav", name: "DQM2.lav", sizeBytes: 48508, sha256: digest("2")},
      {logicalKey: "LavaData/DQM2.dat", name: "DQM2.dat", sizeBytes: 556393, sha256: digest("3")},
    ];
    const config = configureRuntime({platformId: "lavax", coreIds: ["lavaxemu"], files});
    const prepared = prepareRuntime({directory, config, files, fingerprints});
    expect(prepared.resources).toEqual([
      {role: "game", kind: "ROM_BLOB", ordinal: 0, entryFile: "DQM2.lav", files: ["DQM2.lav"]},
      {
        role: "game-files",
        kind: "EXTERNAL_FILE_SET",
        ordinal: 0,
        files: ["LavaData/DQM2.dat"],
        paths: {"LavaData/DQM2.dat": "LavaData/DQM2.dat"},
      },
    ]);
  });
});
