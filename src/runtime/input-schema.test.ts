import {describe, expect, it} from "vitest";
import {validInputMapping} from "../provider/input-mapping.js";
import {runtimeCatalog} from "./catalog.js";
import type {InputSchemaVariant} from "./input-schema.js";

function assertValidVariant(variant: InputSchemaVariant, label: string) {
  expect(["STANDARD_PAD", "RAW_KEYBOARD_WITH_PAD", "GAMEPAD_ONLY"], `${label}: mode`).toContain(variant.mode);
  expect([1, 2, 3, 4], `${label}: maxLocalPorts`).toContain(variant.maxLocalPorts);
  expect(variant.actions.length, `${label}: actions`).toBeGreaterThan(0);
  const actionIds = variant.actions.map((item) => item.id);
  expect(new Set(actionIds).size, `${label}: unique action ids`).toBe(actionIds.length);
  expect(validInputMapping(variant.defaults), `${label}: defaults valid`).toBe(true);
  for (let port = 0; port < variant.maxLocalPorts; port += 1) {
    const portMapping = variant.defaults.ports[port as 0 | 1 | 2 | 3];
    expect(portMapping, `${label}: port ${port}`).toBeDefined();
    for (const action of variant.actions) {
      expect(portMapping?.gamepad?.[action.id]?.length, `${label}: port ${port} gamepad ${action.id}`).toBeGreaterThan(0);
    }
  }
}

describe("runtimeCatalog inputSchema declarations", () => {
  const catalog = runtimeCatalog();

  it("provides a valid inputSchema for every declared runtime binding", () => {
    expect(catalog.bindings.length).toBeGreaterThan(0);
    for (const binding of catalog.bindings) {
      const label = `${binding.coreId}:${binding.targetId}`;
      expect(binding.inputSchema, label).toBeDefined();
      assertValidVariant(binding.inputSchema!, label);
      for (const [platformId, override] of Object.entries(binding.inputSchema!.byPlatform ?? {})) {
        expect(binding.platformIds, `${label} byPlatform ${platformId}`).toContain(platformId);
        assertValidVariant(override, `${label}[${platformId}]`);
      }
    }
  });

  it("derives accurate canonical defaults for NES, Arcade, and Mega Drive", () => {
    const fceumm = catalog.bindings.find((item) => item.coreId === "fceumm")!;
    expect(fceumm.inputSchema!.mode).toBe("STANDARD_PAD");
    expect(fceumm.inputSchema!.maxLocalPorts).toBe(4);
    expect(fceumm.inputSchema!.defaults.ports[0]?.keyboard?.south).toEqual(["KeyK"]);
    expect(fceumm.inputSchema!.defaults.ports[0]?.keyboard?.east).toEqual(["KeyJ"]);
    expect(fceumm.inputSchema!.defaults.ports[1]?.keyboard?.dpad_up).toEqual(["ArrowUp"]);
    expect(fceumm.inputSchema!.defaults.ports[1]?.keyboard?.south).toEqual(["Numpad2"]);

    const fbneo = catalog.bindings.find((item) => item.coreId === "fbneo")!;
    expect(fbneo.inputSchema!.maxLocalPorts).toBe(4);
    expect(fbneo.inputSchema!.defaults.ports[0]?.keyboard?.south).toEqual(["KeyJ"]);
    expect(fbneo.inputSchema!.defaults.ports[0]?.keyboard?.east).toEqual(["KeyK"]);

    const genesis = catalog.bindings.find((item) => item.coreId === "genesis_plus_gx" && item.targetId === "genesis-plus-gx")!;
    expect(genesis.inputSchema!.actions.find((a) => a.id === "r1")?.label).toBe("C 键");
    expect(genesis.inputSchema!.byPlatform?.gamegear.maxLocalPorts).toBe(1);
    expect(genesis.inputSchema!.byPlatform?.gamegear.actions.find((a) => a.id === "r1")).toBeUndefined();
  });

  it("marks computer passthrough cores as RAW_KEYBOARD_WITH_PAD and isolated web as GAMEPAD_ONLY", () => {
    const dos = catalog.bindings.find((item) => item.coreId === "dosbox_pure")!;
    expect(dos.inputSchema!.mode).toBe("RAW_KEYBOARD_WITH_PAD");

    const mv = catalog.bindings.find((item) => item.targetId === "rpgmaker-mv")!;
    expect(mv.inputSchema!.mode).toBe("GAMEPAD_ONLY");

    const tyrano = catalog.bindings.find((item) => item.coreId === "tyranoscript")!;
    expect(tyrano.inputSchema!.mode).toBe("GAMEPAD_ONLY");

    const openbor = catalog.bindings.find((item) => item.coreId === "openbor")!;
    expect(openbor.inputSchema!.mode).toBe("STANDARD_PAD");
    expect(openbor.inputSchema!.maxLocalPorts).toBe(4);
  });
});
