import {describe, expect, it} from "vitest";
import {runtimeCatalog} from "./catalog.js";
import {bindingRemoteKeyMap} from "./remote-key-map.js";

describe("runtimeCatalog remoteKeyMap declarations", () => {
  it("declares valid W3C gamepad button overrides for every binding in the catalog", () => {
    const catalog = runtimeCatalog();
    expect(catalog.bindings.length).toBeGreaterThan(0);
    for (const binding of catalog.bindings) {
      expect(binding.remoteKeyMap, `${binding.coreId}:${binding.targetId}`).toBeDefined();
      const entries = Object.entries(binding.remoteKeyMap!);
      expect(entries.length).toBeGreaterThanOrEqual(8);
      for (const [code, bit] of entries) {
        expect(code).toMatch(/^[A-Za-z0-9]+$/);
        expect(Number.isInteger(bit) && bit >= 0 && bit <= 16).toBe(true);
      }
    }
  });

  it("aligns Nintendo, arcade, specialized EmulatorJS, and retrom-runtime profiles", () => {
    const nintendo = bindingRemoteKeyMap({providerId: "emulatorjs", coreId: "fceumm", targetId: "fceumm"});
    expect([nintendo.KeyJ, nintendo.KeyK, nintendo.KeyL, nintendo.KeyI]).toEqual([1, 0, 3, 2]);

    const arcade = bindingRemoteKeyMap({providerId: "emulatorjs", coreId: "fbneo", targetId: "fbneo"});
    expect([arcade.KeyJ, arcade.KeyK, arcade.KeyL, arcade.KeyI]).toEqual([0, 1, 2, 3]);

    const n64 = bindingRemoteKeyMap({providerId: "emulatorjs", coreId: "mupen64plus_next", targetId: "mupen64plus_next"});
    expect([n64.KeyJ, n64.KeyK, n64.KeyL, n64.KeyI]).toEqual([0, 2, 1, 3]);

    const md = bindingRemoteKeyMap({providerId: "emulatorjs", coreId: "genesis_plus_gx", targetId: "genesis_plus_gx_cd"});
    expect([md.KeyJ, md.KeyK, md.KeyL, md.KeyI]).toEqual([1, 5, 0, 3]);

    const pc88 = bindingRemoteKeyMap({providerId: "emulatorjs", coreId: "quasi88", targetId: "quasi88"});
    expect([pc88.KeyJ, pc88.KeyK, pc88.KeyL, pc88.KeyI, pc88.Digit1]).toEqual([1, 9, 3, 2, 0]);

    const nx = bindingRemoteKeyMap({providerId: "retrom-runtime", coreId: "nxengine", targetId: "nxengine"});
    expect([nx.Enter, nx.Space, nx.Escape]).toEqual([0, 0, 8]);

    const butterscotch = bindingRemoteKeyMap({providerId: "retrom-runtime", coreId: "butterscotch", targetId: "butterscotch-gamemaker"});
    expect([butterscotch.Enter, butterscotch.Space, butterscotch.Escape]).toEqual([0, 0, 1]);

    const ruffle = bindingRemoteKeyMap({providerId: "retrom-runtime", coreId: "ruffle", targetId: "flash-ruffle"});
    expect([ruffle.Space, ruffle.Escape, ruffle.Enter]).toEqual([0, 1, undefined]);
  });
});
