import {describe, expect, it} from "vitest";
import {createEka2l1InputState, eka2l1KeyCodes, gamepadActions, keyboardAction} from "./input.js";

function makePad(pressed: number[], axes: number[] = [0, 0, 0, 0]): Gamepad {
  const buttons = Array.from({length: 16}, (_, i) => ({
    pressed: pressed.includes(i),
    touched: pressed.includes(i),
    value: pressed.includes(i) ? 1 : 0,
  }));
  return {axes, buttons, connected: true, id: "std", index: 0, mapping: "standard", timestamp: 0, hapticActuators: []} as unknown as Gamepad;
}

describe("eka2l1 input mapping", () => {
  it("maps standard gamepad buttons 1-to-1 with zero duplicate bindings", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 16; i++) {
      const actions = [...gamepadActions(makePad([i]))];
      expect(actions.length).toBeLessThanOrEqual(1);
      if (actions.length === 1) {
        expect(seen.has(actions[0])).toBe(false);
        seen.add(actions[0]);
      }
    }
    expect([...gamepadActions(makePad([0]))]).toEqual(["FIRE"]);
    expect([...gamepadActions(makePad([1]))]).toEqual(["SOFT_RIGHT"]);
    expect([...gamepadActions(makePad([2]))]).toEqual(["SOFT_LEFT"]);
    expect([...gamepadActions(makePad([12, 15]))].sort()).toEqual(["RIGHT", "UP"]);
    expect([...gamepadActions(makePad([], [-0.8, 0.8]))].sort()).toEqual(["DOWN", "LEFT"]);
  });

  it("maps keyboard keys and releases all held sources cleanly", () => {
    expect(keyboardAction("ArrowUp")).toBe("UP");
    expect(keyboardAction("Enter")).toBe("FIRE");
    expect(keyboardAction("KeyQ")).toBe("SOFT_LEFT");
    expect(keyboardAction("KeyE")).toBe("SOFT_RIGHT");
    expect(keyboardAction("Backspace")).toBe("BACKSPACE");
    expect(keyboardAction("ControlLeft")).toBe("LEFT_CTRL");
    expect(eka2l1KeyCodes.LEFT_CTRL).toBe(22);
    expect(keyboardAction("F12")).toBeNull();

    const events: [number, boolean][] = [];
    const state = createEka2l1InputState((code, pressed) => events.push([code, pressed]));
    state.set("keyboard", "FIRE", true);
    state.replace("gamepad", ["FIRE", "UP"]);
    state.set("keyboard", "FIRE", false);
    // FIRE stays pressed because gamepad still holds it.
    expect(events).toEqual([
      [eka2l1KeyCodes.FIRE, true],
      [eka2l1KeyCodes.UP, true],
    ]);
    state.releaseAll();
    expect(events.slice(2).sort((a, b) => a[0] - b[0])).toEqual([
      [eka2l1KeyCodes.UP, false],
      [eka2l1KeyCodes.FIRE, false],
    ]);
  });
});
