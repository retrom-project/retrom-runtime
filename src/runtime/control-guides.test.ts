import {describe, expect, it} from "vitest";
import {runtimeCatalog} from "./catalog.js";
import type {ControlGuideVariant} from "./control-guides.js";

function assertValidVariant(variant: ControlGuideVariant, label: string) {
  expect(variant.summary.trim().length, `${label}: summary`).toBeGreaterThan(0);
  expect(variant.schemes.length, `${label}: schemes`).toBeGreaterThan(0);
  const devices = new Set(variant.schemes.map((scheme) => scheme.device));
  expect(devices.size, `${label}: unique devices`).toBe(variant.schemes.length);
  for (const scheme of variant.schemes) {
    expect(scheme.label.trim().length, `${label}/${scheme.device}: label`).toBeGreaterThan(0);
    expect(scheme.groups.length, `${label}/${scheme.device}: groups`).toBeGreaterThan(0);
    for (const group of scheme.groups) {
      expect(group.title.trim().length, `${label}/${scheme.device}: group title`).toBeGreaterThan(0);
      expect(group.bindings.length, `${label}/${scheme.device}: bindings`).toBeGreaterThan(0);
      for (const entry of group.bindings) {
        expect(entry.action.trim().length, `${label}/${scheme.device}: action`).toBeGreaterThan(0);
        expect(entry.keys.length, `${label}/${scheme.device}/${entry.action}: keys`).toBeGreaterThan(0);
      }
    }
  }
}

describe("runtimeCatalog controlGuide declarations", () => {
  const catalog = runtimeCatalog();

  it("provides a valid controlGuide for every declared runtime binding", () => {
    expect(catalog.bindings.length).toBeGreaterThan(0);
    for (const binding of catalog.bindings) {
      expect(binding.controlGuide, `${binding.coreId}:${binding.targetId}`).toBeDefined();
      const guide = binding.controlGuide!;
      assertValidVariant(guide, `${binding.coreId}:${binding.targetId}`);
      for (const [platformId, override] of Object.entries(guide.byPlatform ?? {})) {
        expect(binding.platformIds, `${binding.coreId} byPlatform ${platformId}`).toContain(platformId);
        assertValidVariant(override, `${binding.coreId}:${binding.targetId}[${platformId}]`);
      }
    }
  });

  it("derives accurate NES fceumm keyboard, gamepad, and host shortcut bindings", () => {
    const fceumm = catalog.bindings.find((item) => item.coreId === "fceumm");
    expect(fceumm?.controlGuide).toBeDefined();
    const keyboard = fceumm!.controlGuide!.schemes.find((item) => item.device === "keyboard")!;
    const gamepad = fceumm!.controlGuide!.schemes.find((item) => item.device === "gamepad")!;
    const kbActions = keyboard.groups.flatMap((group) => group.bindings);
    const padActions = gamepad.groups.flatMap((group) => group.bindings);

    expect(kbActions.find((item) => item.action === "方向移动")?.keys).toEqual(["W", "A", "S", "D"]);
    expect(kbActions.find((item) => item.action.startsWith("A 键"))?.keys).toEqual(["K"]);
    expect(kbActions.find((item) => item.action.startsWith("B 键"))?.keys).toEqual(["J"]);
    expect(kbActions.find((item) => item.action.startsWith("开始"))?.keys).toEqual(["1"]);
    expect(kbActions.find((item) => item.action.startsWith("选择"))?.keys).toEqual(["5"]);

    expect(padActions.find((item) => item.action.startsWith("A 键"))?.keys).toEqual(["A / ×（下）"]);
    expect(padActions.find((item) => item.action.startsWith("B 键"))?.keys).toEqual(["B / ○（右）"]);
    expect(fceumm!.controlGuide!.hostShortcuts).toEqual([
      {action: "打开游戏菜单", keys: ["Esc"]},
      {action: "暂停 / 继续", keys: ["P"]},
    ]);
  });

  it("exposes platform-specific overrides for multi-system bindings like genesis_plus_gx and mgba", () => {
    const genesis = catalog.bindings.find((item) => item.coreId === "genesis_plus_gx" && item.targetId === "genesis-plus-gx")!;
    const mdPad = genesis.controlGuide!.schemes.find((item) => item.device === "gamepad")!.groups.flatMap((g) => g.bindings);
    const ggPad = genesis.controlGuide!.byPlatform!.gamegear.schemes
      .find((item) => item.device === "gamepad")!.groups.flatMap((g) => g.bindings);

    expect(mdPad.find((item) => item.action === "A 键")?.keys).toEqual(["A / ×（下）"]);
    expect(mdPad.find((item) => item.action === "C 键")?.keys).toEqual(["RB / R1"]);
    expect(ggPad.find((item) => item.action.startsWith("按键 1"))?.keys).toEqual(["A / ×（下）"]);
    expect(ggPad.find((item) => item.action === "C 键")).toBeUndefined();

    const mgba = catalog.bindings.find((item) => item.coreId === "mgba")!;
    expect(mgba.controlGuide!.byPlatform?.gbc).toBeDefined();
    const gbaPad = mgba.controlGuide!.schemes.find((item) => item.device === "gamepad")!.groups;
    const gbcPad = mgba.controlGuide!.byPlatform!.gbc.schemes.find((item) => item.device === "gamepad")!.groups;
    expect(gbaPad.some((group) => group.title === "肩键与摇杆")).toBe(true);
    expect(gbcPad.some((group) => group.title === "肩键与摇杆")).toBe(false);
  });

  it("matches native core input implementations such as j2me, mame_arcade, and computer targets without PAUSE shortcut", () => {
    const j2me = catalog.bindings.find((item) => item.coreId === "j2me")!;
    const j2mePad = j2me.controlGuide!.schemes.find((item) => item.device === "gamepad")!.groups.flatMap((g) => g.bindings);
    expect(j2mePad.find((item) => item.action.includes("1 / 3 / 7"))?.keys).toEqual(["Y / △（上）", "LB / L1", "RB / R1"]);

    const mame = catalog.bindings.find((item) => item.coreId === "mame_arcade")!;
    const mameKb = mame.controlGuide!.schemes.find((item) => item.device === "keyboard")!.groups.flatMap((g) => g.bindings);
    expect(mameKb.find((item) => item.action.includes("5 / 按键 6"))?.keys).toEqual(["U", "O"]);

    const jsbeeb = catalog.bindings.find((item) => item.coreId === "jsbeeb")!;
    expect(jsbeeb.controlGuide!.hostShortcuts).toEqual([{action: "打开游戏菜单", keys: ["Esc"]}]);

    const eka2l1 = catalog.bindings.find((item) => item.coreId === "eka2l1")!;
    const ekaPad = eka2l1.controlGuide!.schemes.find((item) => item.device === "gamepad")!.groups.flatMap((g) => g.bindings);
    expect(ekaPad.find((item) => item.action.includes("5 / 1 / 3"))?.keys).toEqual(["Y / △（上）", "LB / L1", "RB / R1"]);
    expect(ekaPad.find((item) => item.action.includes("* / #"))?.keys).toEqual(["Select", "Start"]);
  });
});
