import "../../../tests/emulatorjs-content-fixture.js";
import {afterEach, describe, expect, it, vi} from "vitest";
import {createEmulatorJsPlayer} from "./provider-runtime.js";
import {launchEnvelope} from "../../../tests/emulatorjs-provider-fixtures.js";
import {hostFixture} from "../../../tests/provider-adapter-fixture.js";

afterEach(() => {vi.useRealTimers(); vi.unstubAllGlobals();});

describe("EmulatorJS live touch stick mode", () => {
  it("live-switches between floating and fixed stick modes without restarting", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const runtimeWindow = frame.contentWindow as Window & typeof globalThis & Record<string, unknown>;
    const player = await createEmulatorJsPlayer(launchEnvelope(), hostFixture({
      touchStickMode: "FLOATING",
      mountFrame: async () => ({contentWindow: runtimeWindow, element: frame, origin: location.origin}),
    }), {
      "assets/4.2.3/data/cores/fceumm-wasm.data": {
        sha256: "8c449fd5c36646fb0769423ed6ffa9efbdfc21fbfdc9bac7952b559d34d5b493", sizeBytes: 1054015,
      },
    });
    try {
      const mounting = player.mount(document.createElement("div"));
      await vi.waitFor(() => expect(runtimeWindow.document.querySelector("script[data-retrom-loader]")).not.toBeNull());
      const parent = runtimeWindow.document.createElement("div"); parent.className = "ejs_virtualGamepad_parent";
      const left = runtimeWindow.document.createElement("div"); left.className = "ejs_virtualGamepad_left";
      const wrap = runtimeWindow.document.createElement("div"); wrap.className = "b_dpad";
      const pad = runtimeWindow.document.createElement("div"); pad.className = "ejs_dpad_main";
      wrap.append(pad); left.append(wrap); parent.append(left); runtimeWindow.document.body.append(parent);
      runtimeWindow.EJS_emulator = {gameManager: {}};
      (runtimeWindow.EJS_ready as () => void)(); (runtimeWindow.EJS_onGameStart as () => void)();
      await mounting;

      const stick = player.getTouchStick?.();
      expect(stick?.getState()).toEqual({mode: "FLOATING"});
      await vi.waitFor(() => expect(parent.querySelector(".retrom-floating-stick-zone")).not.toBeNull());

      await stick!.setMode("FIXED");
      expect(stick!.getState()).toEqual({mode: "FIXED"});
      expect(parent.querySelector(".retrom-floating-stick-zone")).toBeNull();
      expect(player.getState()).toBe("RUNNING");

      await stick!.setMode("FLOATING");
      expect(stick!.getState()).toEqual({mode: "FLOATING"});
      expect(parent.querySelector(".retrom-floating-stick-zone")).not.toBeNull();
    } finally {await player.exit(); frame.remove();}
  });
});
