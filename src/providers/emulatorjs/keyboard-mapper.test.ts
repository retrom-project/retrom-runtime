import {afterEach, describe, expect, it, vi} from "vitest";
import type {EjsInstance} from "./emulator-instance.js";
import {EmulatorKeyboardMapper} from "./keyboard-mapper.js";

function dispatchKey(type: "keydown" | "keyup", code: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent(type, {code, key: code, bubbles: true, cancelable: true, ...init});
  window.dispatchEvent(event);
  return event;
}

describe("EmulatorKeyboardMapper", () => {
  let mapper: EmulatorKeyboardMapper | null = null;

  afterEach(() => {
    mapper?.stop();
    mapper = null;
  });

  it("dispatches P1-P4 bindings including multi-key hold and analog scale", () => {
    const simulateInput = vi.fn();
    const controls = {
      0: {0: {value: 74}, 8: {value: 75}},
      1: {0: {value: 97}},
    };
    const instance = {
      gameManager: {simulateInput},
      controls,
    } as unknown as EjsInstance;

    mapper = new EmulatorKeyboardMapper(() => instance, () => true);
    mapper.configureCore("snes9x", "game.sfc");
    mapper.bind(window);
    mapper.setInputMapping({
      ports: {
        0: {keyboard: {south: ["KeyP", "Space"], lstick_right: ["KeyD"]}},
        1: {keyboard: {south: ["Numpad1"]}},
      },
    });
    expect(controls[0][0].value).toBe(0);

    dispatchKey("keydown", "KeyP");
    expect(simulateInput).toHaveBeenLastCalledWith(0, 8, 1);

    dispatchKey("keydown", "Space");
    dispatchKey("keyup", "KeyP");
    // Still held by Space -> must not release yet
    expect(simulateInput).not.toHaveBeenCalledWith(0, 8, 0);

    dispatchKey("keyup", "Space");
    expect(simulateInput).toHaveBeenLastCalledWith(0, 8, 0);

    dispatchKey("keydown", "KeyD");
    expect(simulateInput).toHaveBeenLastCalledWith(0, 16, 0x7fff);
    dispatchKey("keyup", "KeyD");
    expect(simulateInput).toHaveBeenLastCalledWith(0, 16, 0);

    dispatchKey("keydown", "Numpad1");
    expect(simulateInput).toHaveBeenLastCalledWith(1, 8, 1);
    dispatchKey("keyup", "Numpad1");
    expect(simulateInput).toHaveBeenLastCalledWith(1, 8, 0);

    mapper.setInputMapping(null);
    expect(controls[0][0].value).toBe(74);
  });

  it("releases held keys on hot-remap, remote port handoff, and computer keyboard mode", () => {
    const simulateInput = vi.fn();
    let keyboardInput = "disabled";
    const instance = {
      gameManager: {simulateInput},
      getSettingValue: (name: string) => (name === "keyboardInput" ? keyboardInput : undefined),
    } as unknown as EjsInstance;

    mapper = new EmulatorKeyboardMapper(() => instance, () => true);
    mapper.configureCore("fceumm", "game.nes");
    mapper.bind(window);
    mapper.setInputMapping({
      ports: {
        0: {keyboard: {south: ["KeyJ"]}},
        1: {keyboard: {south: ["Numpad1"]}},
      },
    });

    dispatchKey("keydown", "Numpad1");
    expect(simulateInput).toHaveBeenLastCalledWith(1, 8, 1);

    mapper.setRemoteOwnedPorts([1]);
    expect(simulateInput).toHaveBeenLastCalledWith(1, 8, 0);

    simulateInput.mockClear();
    dispatchKey("keydown", "Numpad1");
    expect(simulateInput).not.toHaveBeenCalled();

    keyboardInput = "enabled";
    const rawEvent = dispatchKey("keydown", "KeyJ");
    expect(rawEvent.defaultPrevented).toBe(false);
    expect(simulateInput).not.toHaveBeenCalled();
  });
});
