import {describe, expect, it} from "vitest";
import {RuntimeGamepadFilter} from "./gamepad-filter.js";
import {RemoteGamepadOverlay} from "./remote-gamepad.js";

describe("RemoteGamepadOverlay", () => {
  it("merges remote standard gamepads into assigned ports and releases cleanly", () => {
    const overlay = new RemoteGamepadOverlay(4, () => 42);
    const filter = new RuntimeGamepadFilter(null);
    filter.setRemoteGamepads(() => overlay.snapshot());

    overlay.setPortGamepadState(1, {buttonsMask: (1 << 0) | (1 << 9), axes: [0.5, -2, 0, 1]});
    const pads = filter.filter([null, null], 100);
    expect(pads[0]).toBeNull();
    expect(pads[1]?.connected).toBe(true);
    expect(pads[1]?.mapping).toBe("standard");
    expect(pads[1]?.buttons[0]?.pressed).toBe(true);
    expect(pads[1]?.buttons[1]?.pressed).toBe(false);
    expect(pads[1]?.buttons[9]?.pressed).toBe(true);
    expect(pads[1]?.axes).toEqual([0.5, -1, 0, 1]);

    overlay.releasePort(1);
    expect(filter.filter([null, null], 200)[1]).toBeNull();
  });

  it("ignores out-of-range ports and releases all ports at once", () => {
    const overlay = new RemoteGamepadOverlay(2, () => 1);
    overlay.setPortGamepadState(-1, {buttonsMask: 1, axes: [0, 0, 0, 0]});
    overlay.setPortGamepadState(2, {buttonsMask: 1, axes: [0, 0, 0, 0]});
    overlay.setPortGamepadState(0, {buttonsMask: 1, axes: [0, 0, 0, 0]});
    overlay.setPortGamepadState(1, {buttonsMask: 2, axes: [0, 0, 0, 0]});
    expect(overlay.snapshot().filter(Boolean)).toHaveLength(2);

    overlay.releaseAll();
    expect(overlay.snapshot().every(pad => pad === null)).toBe(true);
  });
});
