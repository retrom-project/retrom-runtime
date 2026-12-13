// @vitest-environment jsdom
import {describe, expect, it, vi} from "vitest";
import {createVmrpInputState, gamepadActions, keyboardAction} from "./input.js";
import {parseMidi} from "./midi.js";
import {decodeUcs2Be, encodeUcs2Be} from "./dialogs.js";
import {installPhoneTouchControls} from "../provider/phone-touch-controls.js";

describe("vmrp input, midi, and dialog helpers", () => {
  it("maps standard gamepad directions and buttons one-to-one without duplicates", () => {
    const pad = {
      connected: true,
      mapping: "standard",
      axes: [-0.8, 0.7],
      buttons: Array.from({length: 16}, (_, i) => ({pressed: i === 0 || i === 1 || i === 2, value: i <= 2 ? 1 : 0})),
    } as unknown as Gamepad;
    const actions = gamepadActions(pad);
    expect(actions.has("FIRE")).toBe(true);
    expect(actions.has("SOFT_RIGHT")).toBe(true);
    expect(actions.has("SOFT_LEFT")).toBe(true);
    expect(actions.has("LEFT")).toBe(true);
    expect(actions.has("DOWN")).toBe(true);
    expect(actions.has("RIGHT")).toBe(false);
    expect(actions.has("UP")).toBe(false);
  });

  it("maps keyboard keys and aggregates multi-source held actions cleanly", () => {
    expect(keyboardAction("ArrowUp")).toBe("UP");
    expect(keyboardAction("Enter")).toBe("FIRE");
    expect(keyboardAction("KeyQ")).toBe("SOFT_LEFT");
    expect(keyboardAction("KeyE")).toBe("SOFT_RIGHT");
    expect(keyboardAction("Escape")).toBeNull();

    const events: [string, boolean][] = [];
    const state = createVmrpInputState((a, p) => events.push([a, p]));
    state.set("keyboard", "UP", true);
    state.replace("gamepad", ["UP", "FIRE"]);
    state.set("keyboard", "UP", false);
    expect(events).toEqual([["UP", true], ["FIRE", true]]);
    state.releaseAll();
    expect(events).toEqual([["UP", true], ["FIRE", true], ["UP", false], ["FIRE", false]]);
  });

  it("round-trips UCS2-BE dialog strings and parses minimal MIDI streams", () => {
    const encoded = encodeUcs2Be("你好\nOK");
    const heap = new Uint8Array(encoded.length + 4);
    heap.set(encoded, 2);
    expect(decodeUcs2Be(heap, 2)).toBe("你好\r\nOK");

    const midiBytes = Uint8Array.of(
      0x4d, 0x54, 0x68, 0x64, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00, 0x01, 0x00, 0x60,
      0x4d, 0x54, 0x72, 0x6b, 0x00, 0x00, 0x00, 0x0c,
      0x00, 0x90, 0x3c, 0x64, 0x60, 0x80, 0x3c, 0x00, 0x00, 0xff, 0x2f, 0x00,
    );
    const parsed = parseMidi(midiBytes);
    expect(parsed?.notes).toHaveLength(1);
    expect(parsed?.notes[0].note).toBe(60);
    expect(parseMidi(Uint8Array.of(1, 2, 3))).toBeNull();
    expect(vi.fn()).toBeDefined();
  });

  it("reuses the shared phone touch joystick and 15-key mobile keypad with J2ME", () => {
    const origMatch = window.matchMedia;
    window.matchMedia = vi.fn(() => ({matches: true}) as unknown as MediaQueryList);
    const target = document.createElement("div");
    document.body.append(target);
    try {
      const touch = installPhoneTouchControls(target, window, () => undefined, () => undefined);
      expect(touch).not.toBeNull();
      expect(target.querySelectorAll("[data-j2me-action]")).toHaveLength(15);
      expect(target.querySelector(".j2me-touch-stick")).not.toBeNull();
      touch?.dispose();
    } finally {
      target.remove();
      window.matchMedia = origMatch;
    }
  });
});
