import "../../../tests/emulatorjs-content-fixture.js";
import {gunzipSync} from "fflate";
import {describe, expect, it, vi} from "vitest";
import {emulatorJsProviderDefinition} from "./catalog.js";
import {createEmulatorJsPlayer} from "./provider-runtime.js";
import {launchEnvelope} from "../../../tests/emulatorjs-provider-fixtures.js";
import {hostFixture} from "../../../tests/provider-adapter-fixture.js";
import type {EmulatorDefaultControls} from "./default-controls.js";

const coreIds = ["uzem", "81", "cap32", "crocods", "vice_xpet", "vice_xplus4", "same_cdi", "vice_x64"];
describe("remaining EmulatorJS cores", () => {
  it.each(coreIds)("mounts %s through the declared loader and preserves checkpoint bytes", async (coreId) => {
    const targetId = coreId.replaceAll("_", "-");
    const target = emulatorJsProviderDefinition.targets.find((entry) => entry.id === targetId);
    expect(target).toBeDefined();
    if (!target) {throw new Error("missing target");}
    expect(target.implementation.release).toBe("4.2.3");
    const frame = document.createElement("iframe"); document.body.append(frame);
    const runtimeWindow = frame.contentWindow as Window & Record<string, unknown>;
    runtimeWindow.Response = Response; runtimeWindow.fetch = fetch;
    const envelope = launchEnvelope(); envelope.runtime.targetId = targetId;
    const implementation = target.implementation;
    const player = await createEmulatorJsPlayer(envelope, hostFixture({
      mountFrame: vi.fn(async () => ({contentWindow: runtimeWindow, element: frame, origin: location.origin})),
    }), {[implementation.coreAssetPath]: {sha256: implementation.coreSha256, sizeBytes: implementation.coreSizeBytes}});
    try {
      const mounting = player.mount(document.createElement("div"));
      const settled = mounting.catch((error: unknown) => error);
      await vi.waitFor(() => expect(runtimeWindow.document.querySelector("script[data-retrom-loader]")).not.toBeNull());
      expect(runtimeWindow.EJS_core).toBe(coreId);
      if (["81", "cap32", "crocods", "vice_xpet", "vice_xplus4"].includes(coreId)) {
        expect(runtimeWindow.EJS_defaultOptions).toMatchObject({keyboardInput: "enabled"});
      }
      if (coreId === "81") {expect(runtimeWindow.EJS_defaultOptions).toMatchObject({"81_joypad_b": "new line"});}
      if (coreId === "vice_xpet") {
        expect(runtimeWindow.EJS_defaultOptions).toMatchObject({vice_pet_model: "4032", vice_userport_joytype: "PET"});
      }
      if (coreId === "vice_xplus4") {expect(runtimeWindow.EJS_defaultOptions).toMatchObject({vice_joyport: "1"});}
      // Caprice32 advertises M3U support; EJS otherwise wraps a single DSK
      // in a CD cue and the native core starts with no disk inserted.
      expect(runtimeWindow.EJS_disableCue).toBe(coreId === "cap32" ? true : undefined);
      expect(runtimeWindow.EJS_defaultControls).toMatchObject({0: {
        4: {value2: "DPAD_UP"}, 5: {value2: "DPAD_DOWN"},
        6: {value2: "DPAD_LEFT"}, 7: {value2: "DPAD_RIGHT"},
        0: {value2: ["uzem", "cap32", "crocods", "same_cdi"].includes(coreId) ? "BUTTON_2" : "BUTTON_1"},
        8: {value2: coreId === "same_cdi" ? "BUTTON_3" : ["uzem", "cap32", "crocods"].includes(coreId) ? "BUTTON_1" : "BUTTON_2"},
      }});
      if (coreId === "same_cdi") {
        expect(runtimeWindow.EJS_defaultControls).toMatchObject({0: {1: {value: "l", value2: "BUTTON_1"}, 9: {value: "i"}}});
        expect((runtimeWindow.EJS_defaultControls as EmulatorDefaultControls)[0][9].value2).toBeUndefined();
        expect(runtimeWindow.EJS_VirtualGamepadSettings).toEqual(expect.arrayContaining([
          expect.objectContaining({id: "native_1", text: "1", input_value: 1, left: 40, top: 80}),
          expect.objectContaining({id: "native_0", text: "2", input_value: 0, left: 81, top: 40}),
          expect.objectContaining({id: "native_8", text: "1+2", input_value: 8, left: 0, top: 40}),
        ]));
        expect(runtimeWindow.EJS_VirtualGamepadSettings).not.toEqual(expect.arrayContaining([
          expect.objectContaining({input_value: 9}),
        ]));
      }
      // A physical gamepad input must never trigger two native controls.
      // Keyboard bindings remain independent inputs to those controls.
      for (const controls of Object.values(runtimeWindow.EJS_defaultControls as EmulatorDefaultControls)) {
        const gamepadInputs = Object.values(controls).flatMap(({value2}) => value2 ? [value2] : []);
        expect(new Set(gamepadInputs).size).toBe(gamepadInputs.length);
      }
      runtimeWindow.EJS_emulator = {gameManager: {getState: () => Uint8Array.of(1, 2, 3)}};
      (runtimeWindow.EJS_ready as () => void)();
      (runtimeWindow.EJS_onGameStart as () => void)(); expect(await settled).toBeUndefined();
      expect(player.getState()).toBe("RUNNING");
      const saved = await player.checkpoint();
      expect(gunzipSync(saved.bytes)).toEqual(Uint8Array.of(1, 2, 3));
      expect(saved).toMatchObject({format: "emulatorjs-state-v1-storage-v1"});
    } finally {await player.exit(); frame.remove();}
  });
});
