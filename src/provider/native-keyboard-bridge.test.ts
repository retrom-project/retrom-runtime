import {afterEach, describe, expect, it} from "vitest";
import {NativeKeyboardBridge} from "./native-keyboard-bridge.js";

function dispatchKey(type: "keydown" | "keyup", code: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent(type, {code, key: code, bubbles: true, cancelable: true, ...init});
  window.dispatchEvent(event);
  return event;
}

describe("NativeKeyboardBridge", () => {
  let bridge: NativeKeyboardBridge | null = null;

  afterEach(() => {
    bridge?.stop();
    bridge = null;
  });

  it("synthesizes P1 and P2 virtual gamepads and intercepts overridden default keys", () => {
    bridge = new NativeKeyboardBridge(["KeyZ", "ArrowUp"]);
    bridge.bind(window);
    bridge.setInputMapping({
      ports: {
        0: {keyboard: {south: ["KeyP"], lstick_up: ["KeyW"]}},
        1: {keyboard: {east: ["Numpad2"]}},
      },
    });

    const pDown = dispatchKey("keydown", "KeyP");
    const wDown = dispatchKey("keydown", "KeyW");
    const p2Down = dispatchKey("keydown", "Numpad2");
    const oldDefault = dispatchKey("keydown", "KeyZ");
    const unrelated = dispatchKey("keydown", "KeyQ");

    expect(pDown.defaultPrevented).toBe(true);
    expect(wDown.defaultPrevented).toBe(true);
    expect(p2Down.defaultPrevented).toBe(true);
    expect(oldDefault.defaultPrevented).toBe(true);
    expect(unrelated.defaultPrevented).toBe(false);

    const pads = bridge.snapshot(100);
    expect(pads[0]?.buttons[0]?.pressed).toBe(true);
    expect(pads[0]?.axes[1]).toBe(-1);
    expect(pads[1]?.buttons[1]?.pressed).toBe(true);

    dispatchKey("keyup", "KeyP");
    const afterRelease = bridge.snapshot(120);
    expect(afterRelease[0]?.buttons[0]?.pressed).toBe(false);
    expect(afterRelease[0]?.axes[1]).toBe(-1);
  });

  it("does not intercept Escape, modifiers, editable fields, or gamepad-only mappings", () => {
    bridge = new NativeKeyboardBridge(["KeyZ"]);
    bridge.bind(window);
    bridge.setInputMapping({ports: {0: {gamepad: {south: [{kind: "button", index: 1}]}}}});

    expect(dispatchKey("keydown", "KeyZ").defaultPrevented).toBe(false);

    bridge.setInputMapping({ports: {0: {keyboard: {south: ["KeyP"]}}}});
    expect(dispatchKey("keydown", "Escape").defaultPrevented).toBe(false);
    expect(dispatchKey("keydown", "KeyP", {ctrlKey: true}).defaultPrevented).toBe(false);
  });

  it("mutes remoteOwnedPorts and clears keys on blur or suppression", () => {
    bridge = new NativeKeyboardBridge();
    bridge.bind(window);
    bridge.setInputMapping({
      ports: {
        0: {keyboard: {south: ["KeyJ"]}},
        1: {keyboard: {south: ["Numpad1"]}},
      },
    });
    bridge.setRemoteOwnedPorts([1]);
    dispatchKey("keydown", "KeyJ");
    dispatchKey("keydown", "Numpad1");

    let pads = bridge.snapshot(100);
    expect(pads[0]?.buttons[0]?.pressed).toBe(true);
    expect(pads[1]).toBeNull();

    bridge.setSuppressed(true);
    pads = bridge.snapshot(120);
    expect(pads[0]).toBeNull();

    bridge.setSuppressed(false);
    dispatchKey("keydown", "KeyJ");
    expect(bridge.snapshot(140)[0]?.buttons[0]?.pressed).toBe(true);
    window.dispatchEvent(new Event("blur"));
    expect(bridge.snapshot(160)[0]).toBeNull();
  });
});
