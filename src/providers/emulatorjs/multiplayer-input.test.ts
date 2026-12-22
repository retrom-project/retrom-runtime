import {describe, expect, it, vi} from "vitest";
import {EmulatorMultiplayerInput} from "./multiplayer-input.js";

describe("EmulatorMultiplayerInput", () => {
  it("maps standard gamepad buttons and analog sticks per core and diffs updates", () => {
    const simulate = vi.fn();
    // fceumm uses Nintendo letter mapping: BUTTON_1 (bit 0) -> slot 8, START (bit 9) -> slot 3, DPAD_RIGHT (bit 15) -> slot 7
    const input = new EmulatorMultiplayerInput("fceumm", "game.nes", () => simulate, 4);

    input.setPortGamepadState(1, {buttonsMask: (1 << 0) | (1 << 9) | (1 << 15), axes: [0.5, 0, 0, 0]});
    expect(simulate).toHaveBeenCalledWith(1, 8, 1);
    expect(simulate).toHaveBeenCalledWith(1, 3, 1);
    expect(simulate).toHaveBeenCalledWith(1, 7, 1);
    expect(simulate).toHaveBeenCalledWith(1, 16, Math.round(0.5 * 0x7fff));
    const callCountAfterFirst = simulate.mock.calls.length;

    // Identical state produces zero redundant simulateInput calls.
    input.setPortGamepadState(1, {buttonsMask: (1 << 0) | (1 << 9) | (1 << 15), axes: [0.5, 0, 0, 0]});
    expect(simulate.mock.calls.length).toBe(callCountAfterFirst);

    // Releasing port zeroes all previously pressed slots.
    input.releasePort(1);
    expect(simulate).toHaveBeenCalledWith(1, 8, 0);
    expect(simulate).toHaveBeenCalledWith(1, 3, 0);
    expect(simulate).toHaveBeenCalledWith(1, 7, 0);
    expect(simulate).toHaveBeenCalledWith(1, 16, 0);
  });

  it("uses core-specific positional mapping for arcade cores and never writes hotkey slots", () => {
    const simulate = vi.fn();
    const input = new EmulatorMultiplayerInput("fbneo", "sf2.zip", () => simulate, 4);

    // All 17 buttons pressed + full axes
    input.setPortGamepadState(2, {buttonsMask: 0x1ffff, axes: [1, -1, 1, -1]});
    // fbneo positional: BUTTON_1 (bit 0) -> slot 0, BUTTON_2 (bit 1) -> slot 8
    expect(simulate).toHaveBeenCalledWith(2, 0, 1);
    expect(simulate).toHaveBeenCalledWith(2, 8, 1);
    for (const [, slot] of simulate.mock.calls) {
      expect(slot).toBeGreaterThanOrEqual(0);
      expect(slot).toBeLessThanOrEqual(23);
    }
  });
});
