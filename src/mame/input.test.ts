import {expect, it, vi} from "vitest";
import {MameInput, arcadeKeyboardButton, installInput, keyboardKey, padState} from "./input.js";
import {createRetromDefaultControls} from "../providers/emulatorjs/default-controls.js";
function pad(buttons: number[] = [], axes = [0, 0]): Gamepad {
  return {id: "test", index: 0, mapping: "standard", connected: true, timestamp: 0, axes,
    buttons: Array.from({length: 16}, (_, i) => ({pressed: buttons.includes(i), touched: buttons.includes(i), value: buttons.includes(i) ? 1 : 0})),
    vibrationActuator: {playEffect: async () => "complete", reset: async () => "complete"}};
}
it("maps directions to analog paddles and each face/menu button to a single native input", () => {
  expect(padState([pad([14, 12, 0, 9])])).toEqual({axes: [-32767, -32767], buttons: [0], keys: [49]});
  for (const button of [0, 1, 2, 3, 8, 9]) {
    const input = padState([pad([button])]); expect(input.buttons.length + input.keys.length).toBe(1);
  }
  expect(padState([pad([], [.1, -.8])]).axes).toEqual([0, -26214]);
  expect(padState([{...pad([0]), mapping: ""}])).toEqual({axes: [0, 0], buttons: [], keys: []});
});
it("keeps keyboard and gamepad ownership independent, releases held inputs on clear", () => {
  const core = {_retrom_mame_key: vi.fn(), _retrom_mame_button: vi.fn(), _retrom_mame_axis: vi.fn()};
  const input = new MameInput(core);
  input.keyboard.add(49); input.poll([pad([9, 0, 15])]); input.poll([]);
  expect(core._retrom_mame_key.mock.calls).toEqual([[49, 1]]);
  expect(core._retrom_mame_button.mock.calls).toEqual([[0, 1], [0, 0]]);
  input.clear(); expect(core._retrom_mame_key).toHaveBeenLastCalledWith(49, 0);
  expect(core._retrom_mame_axis).toHaveBeenLastCalledWith(1, 0);
});
it("translates physical keyboard keys independently of the controller layout", () => {
  expect(keyboardKey("KeyA")).toBe(97); expect(keyboardKey("Digit1")).toBe(49);
  expect(keyboardKey("Enter")).toBe(13); expect(keyboardKey("ArrowLeft")).toBe(276);
  expect(keyboardKey("Numpad1")).toBe(257);
  expect(keyboardKey("Unknown")).toBeNull();
});
it("maps Atom directions and action to separate keyboard keys without joystick input", () => {
  expect(padState([pad([14, 12, 0])], "atom")).toEqual({axes: [0, 0], buttons: [], keys: [32, 59, 122]});
  expect(padState([pad([], [.8, .8])], "atom")).toEqual({axes: [0, 0], buttons: [], keys: [46, 120]});
});
it.each([[4, 304], [5, 305]])("maps Atom auxiliary button %i to its single modifier key %i and releases it", (button, key) => {
  const core = {_retrom_mame_key: vi.fn(), _retrom_mame_button: vi.fn(), _retrom_mame_axis: vi.fn()};
  const input = new MameInput(core, "atom");
  input.poll([pad([button])]); input.poll([]);
  expect(core._retrom_mame_key.mock.calls).toEqual([[key, 1], [key, 0]]);
  expect(core._retrom_mame_button).not.toHaveBeenCalled();
  expect(core._retrom_mame_axis).toHaveBeenLastCalledWith(1, 0);
});
it("maps PV-1000 directions, fire and start to native digital controls only", () => {
  expect(padState([pad([15, 0, 9])], "pv1000")).toEqual({axes: [0, 0], buttons: [0, 3, 7], keys: []});
  const core = {_retrom_mame_key: vi.fn(), _retrom_mame_button: vi.fn(), _retrom_mame_axis: vi.fn()};
  const input = new MameInput(core, "pv1000"); input.poll([pad([15, 0])]); input.clear();
  expect(core._retrom_mame_button.mock.calls).toEqual([[0, 1], [7, 1], [0, 0], [7, 0]]);
});
it("maps Arcade gamepad buttons (0..15) and directions identically to FBNeo RetroPad slots", () => {
  expect(padState([pad([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 15])], "mspacman", true)).toEqual({
    axes: [0, 0], keys: [], buttons: [0, 1, 2, 3, 4, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  });
  const fbneo = createRetromDefaultControls("fbneo")[0];
  const standardNames: Record<number, string> = {
    0: "BUTTON_1", 1: "BUTTON_2", 2: "BUTTON_3", 3: "BUTTON_4",
    4: "LEFT_TOP_SHOULDER", 5: "RIGHT_TOP_SHOULDER", 6: "LEFT_BOTTOM_SHOULDER", 7: "RIGHT_BOTTOM_SHOULDER",
    8: "SELECT", 9: "START", 10: "LEFT_STICK", 11: "RIGHT_STICK",
    12: "DPAD_UP", 13: "DPAD_DOWN", 14: "DPAD_LEFT", 15: "DPAD_RIGHT",
  };
  for (const [buttonIndex, name] of Object.entries(standardNames)) {
    const fbneoSlots = Object.entries(fbneo).filter(([, binding]) => binding.value2 === name).map(([slot]) => Number(slot));
    expect(padState([pad([Number(buttonIndex)])], "kof2002", true)).toEqual({axes: [0, 0], keys: [], buttons: fbneoSlots});
  }
});
it("aligns MAME Arcade keyboard bindings with FBNeo P1 RetroPad slots without leaking raw keys", () => {
  const fbneo = createRetromDefaultControls("fbneo")[0];
  const codeForValue = (value: string) => /^[a-z]$/u.test(value) ? `Key${value.toUpperCase()}` : `Digit${value}`;
  for (const [slot, binding] of Object.entries(fbneo)) {
    if (!binding.value) {continue;}
    expect(arcadeKeyboardButton(codeForValue(binding.value))).toBe(Number(slot));
  }
  expect(arcadeKeyboardButton("KeyU")).toBe(10);
  expect(arcadeKeyboardButton("KeyO")).toBe(11);
  expect(arcadeKeyboardButton("Escape")).toBeNull();
  expect(arcadeKeyboardButton("Tab")).toBeNull();
  expect(arcadeKeyboardButton("ArrowLeft")).toBeNull();
  expect(arcadeKeyboardButton("toString")).toBeNull();

  const core = {_retrom_mame_key: vi.fn(), _retrom_mame_button: vi.fn(), _retrom_mame_axis: vi.fn()};
  const installed = installInput(window, core, "kof2002", true);
  try {
    // Bound P1 arcade keys map exclusively to RetroPad buttons (no raw MAME keyboard events).
    window.dispatchEvent(new KeyboardEvent("keydown", {code: "KeyW", bubbles: true, cancelable: true}));
    window.dispatchEvent(new KeyboardEvent("keydown", {code: "KeyJ", bubbles: true, cancelable: true}));
    window.dispatchEvent(new KeyboardEvent("keydown", {code: "Digit5", bubbles: true, cancelable: true}));
    window.dispatchEvent(new KeyboardEvent("keydown", {code: "Digit1", bubbles: true, cancelable: true}));
    window.dispatchEvent(new KeyboardEvent("keydown", {code: "KeyU", bubbles: true, cancelable: true}));
    // Modified shortcuts and unbound/host keys must not trigger arcade buttons or raw keys.
    window.dispatchEvent(new KeyboardEvent("keydown", {code: "KeyD", ctrlKey: true, bubbles: true, cancelable: true}));
    window.dispatchEvent(new KeyboardEvent("keydown", {code: "Escape", bubbles: true, cancelable: true}));
    window.dispatchEvent(new KeyboardEvent("keydown", {code: "KeyP", bubbles: true, cancelable: true}));
    window.dispatchEvent(new KeyboardEvent("keydown", {code: "Tab", bubbles: true, cancelable: true}));
    installed.input.poll([]);
    expect(core._retrom_mame_key).not.toHaveBeenCalled();
    expect(core._retrom_mame_button.mock.calls).toEqual([[4, 1], [0, 1], [2, 1], [3, 1], [10, 1]]);

    // Holding keyboard Up while releasing gamepad D-pad Up keeps RetroPad Up active until keyup.
    installed.input.poll([pad([12])]);
    installed.input.poll([]);
    expect(core._retrom_mame_button).not.toHaveBeenCalledWith(4, 0);

    window.dispatchEvent(new KeyboardEvent("keyup", {code: "KeyW", bubbles: true, cancelable: true}));
    installed.input.poll([]);
    expect(core._retrom_mame_button).toHaveBeenLastCalledWith(4, 0);
  } finally {
    installed.stop();
  }
  expect(core._retrom_mame_key).not.toHaveBeenCalled();
  expect(core._retrom_mame_button).toHaveBeenCalledWith(0, 0);
  expect(core._retrom_mame_button).toHaveBeenCalledWith(2, 0);
  expect(core._retrom_mame_button).toHaveBeenCalledWith(3, 0);
  expect(core._retrom_mame_button).toHaveBeenCalledWith(10, 0);
});
it("preserves raw keyboard passthrough for non-arcade MAME computers", () => {
  const core = {_retrom_mame_key: vi.fn(), _retrom_mame_button: vi.fn(), _retrom_mame_axis: vi.fn()};
  const installed = installInput(window, core, "apple2e", false);
  try {
    window.dispatchEvent(new KeyboardEvent("keydown", {code: "KeyA", bubbles: true, cancelable: true}));
    window.dispatchEvent(new KeyboardEvent("keydown", {code: "ControlLeft", ctrlKey: true, bubbles: true, cancelable: true}));
    installed.input.poll([]);
    expect(core._retrom_mame_key.mock.calls).toEqual([[97, 1], [306, 1]]);
    expect(core._retrom_mame_button).not.toHaveBeenCalled();
  } finally {
    installed.stop();
  }
});
it("maps SG-1000 to working keyboard directions, two fire keys and hardware pause without duplicate joystick input", () => {
  expect(padState([pad([0, 1, 9, 15])], "sg1000")).toEqual({axes: [0, 0], buttons: [], keys: [49, 275, 306, 308]});
  expect(padState([pad([], [-.8, -.8])], "sg1000")).toEqual({axes: [0, 0], buttons: [], keys: [273, 276]});
  const core = {_retrom_mame_key: vi.fn(), _retrom_mame_button: vi.fn(), _retrom_mame_axis: vi.fn()};
  const input = new MameInput(core, "sg1000");
  input.poll([pad([15, 0])]); input.poll([]);
  expect(core._retrom_mame_key.mock.calls).toEqual([[275, 1], [306, 1], [275, 0], [306, 0]]);
  expect(core._retrom_mame_button).not.toHaveBeenCalled();
});
it("keeps IIe analog controls and maps Coleco keypad start separately from fire", () => {
  expect(padState([pad([0, 9, 15])], "apple2e")).toEqual({axes: [32767, 0], buttons: [0], keys: [49]});
  expect(padState([pad([0, 9, 15])], "coleco")).toEqual({axes: [0, 0], buttons: [0, 7], keys: [257]});
});
