import {describe, expect, it} from "vitest";
import {installRenpyInput, sampleStandardGamepadKeys} from "./input.js";

function makePad(pressed: number[], axes: number[] = [0, 0]): Gamepad {
  const buttons = Array.from({length: 16}, (_, idx) => ({
    pressed: pressed.includes(idx),
    touched: pressed.includes(idx),
    value: pressed.includes(idx) ? 1 : 0,
  }));
  return {
    id: "Standard Gamepad",
    index: 0,
    connected: true,
    mapping: "standard",
    axes,
    buttons,
    timestamp: 0,
    hapticActuators: [],
    vibrationActuator: null,
  } as unknown as Gamepad;
}

describe("Ren'Py standard gamepad input mapping", () => {
  it("maps standard gamepad directions, confirm, and cancel 1:1", () => {
    expect([...sampleStandardGamepadKeys([makePad([13, 0])])].sort()).toEqual(["confirm", "down"]);
    expect([...sampleStandardGamepadKeys([makePad([1], [-0.8, 0])])].sort()).toEqual(["cancel", "left"]);
    expect([...sampleStandardGamepadKeys([makePad([], [0, 0])])]).toEqual([]);
  });

  it("masks navigator.getGamepads from SDL and releases keys on close", () => {
    const canvas = document.createElement("canvas");
    document.body.append(canvas);
    const received: string[] = [];
    canvas.addEventListener("keydown", e => received.push(`down:${e.key}`));
    canvas.addEventListener("keyup", e => received.push(`up:${e.key}`));

    let activePads: (Gamepad | null)[] = [makePad([13, 0])];
    Object.defineProperty(window.navigator, "getGamepads", {
      configurable: true,
      writable: true,
      value: () => activePads,
    });
    let rafCb: FrameRequestCallback | undefined;
    const origRaf = window.requestAnimationFrame;
    const origCancel = window.cancelAnimationFrame;
    window.requestAnimationFrame = cb => {rafCb = cb; return 1;};
    window.cancelAnimationFrame = () => {rafCb = undefined;};

    const handle = installRenpyInput(window, canvas);
    expect(window.navigator.getGamepads()).toEqual([]);
    const step = (ts: number) => {if (rafCb) {rafCb(ts);}};
    step(16);
    expect(received).toEqual(["down:ArrowDown", "down:Enter"]);

    handle.suppress(true);
    expect(received).toEqual(["down:ArrowDown", "down:Enter", "up:ArrowDown", "up:Enter"]);

    handle.suppress(false);
    activePads = [makePad([12])];
    step(32);
    expect(received.slice(-1)).toEqual(["down:ArrowUp"]);

    handle.close();
    expect(received.slice(-1)).toEqual(["up:ArrowUp"]);
    expect(window.navigator.getGamepads()).toEqual(activePads);

    window.requestAnimationFrame = origRaf;
    window.cancelAnimationFrame = origCancel;
    canvas.remove();
  });
});
