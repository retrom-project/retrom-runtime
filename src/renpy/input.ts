import {captureGamepadSource} from "../provider/gamepad-filter.js";

type KeySpec = {key: string; code: string; keyCode: number};

const KEYS: Record<string, KeySpec> = {
  up: {key: "ArrowUp", code: "ArrowUp", keyCode: 38},
  down: {key: "ArrowDown", code: "ArrowDown", keyCode: 40},
  left: {key: "ArrowLeft", code: "ArrowLeft", keyCode: 37},
  right: {key: "ArrowRight", code: "ArrowRight", keyCode: 39},
  confirm: {key: "Enter", code: "Enter", keyCode: 13},
  cancel: {key: "Escape", code: "Escape", keyCode: 27},
};

export function sampleStandardGamepadKeys(pads: readonly (Gamepad | null)[]): Set<string> {
  const keys = new Set<string>();
  const pad = pads.find(p => p && p.connected && p.mapping === "standard");
  if (!pad) {return keys;}
  const [ax = 0, ay = 0] = pad.axes;
  const pressed = (idx: number) => Boolean(pad.buttons[idx]?.pressed);
  const rules: Array<[string, boolean]> = [
    ["up", pressed(12) || ay < -0.5],
    ["down", pressed(13) || ay > 0.5],
    ["left", pressed(14) || ax < -0.5],
    ["right", pressed(15) || ax > 0.5],
    ["confirm", pressed(0)],
    ["cancel", pressed(1)],
  ];
  for (const [name, active] of rules) {
    if (active) {keys.add(name);}
  }
  return keys;
}

export function installRenpyInput(frameWindow: Window, canvas: HTMLCanvasElement) {
  const readHostPads = captureGamepadSource(frameWindow);
  const nav = frameWindow.navigator;
  const origGetGamepads = nav.getGamepads;
  let restoredNav = false;

  // Mask raw browser gamepads from Emscripten SDL so each gamepad button emits
  // strictly one target input (our deterministic 1:1 keyboard navigation mapping).
  try {
    Object.defineProperty(nav, "getGamepads", {
      configurable: true,
      writable: true,
      value: () => [],
    });
  } catch { /* ignore if read-only in test harness */ }

  let suppressed = false;
  let closed = false;
  let rafId = 0;
  const held = new Set<string>();
  const controller = new AbortController();

  const dispatchKey = (name: string, type: "keydown" | "keyup") => {
    const spec = KEYS[name];
    if (!spec) {return;}
    const KeyboardCtor = (frameWindow as Window & typeof globalThis).KeyboardEvent;
    const event = new KeyboardCtor(type, {
      key: spec.key,
      code: spec.code,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(event, "keyCode", {get: () => spec.keyCode});
    Object.defineProperty(event, "which", {get: () => spec.keyCode});
    Object.defineProperty(event, "__retromSynthetic", {value: true});
    canvas.dispatchEvent(event);
  };

  const releaseAll = () => {
    for (const name of [...held]) {
      held.delete(name);
      dispatchKey(name, "keyup");
    }
  };

  const blockIfSuppressed = (event: Event) => {
    if (!suppressed) {return;}
    if ((event as Event & {__retromSynthetic?: boolean}).__retromSynthetic) {return;}
    event.stopImmediatePropagation();
    event.preventDefault();
  };

  for (const type of ["keydown", "keyup", "keypress", "pointerdown", "pointerup", "mousedown", "mouseup", "wheel"]) {
    frameWindow.addEventListener(type, blockIfSuppressed, {capture: true, signal: controller.signal});
  }
  frameWindow.addEventListener("blur", releaseAll, {signal: controller.signal});

  const poll = () => {
    if (closed) {return;}
    const next = suppressed ? new Set<string>() : sampleStandardGamepadKeys(readHostPads());
    for (const name of [...held]) {
      if (!next.has(name)) {
        held.delete(name);
        dispatchKey(name, "keyup");
      }
    }
    for (const name of next) {
      if (!held.has(name)) {
        held.add(name);
        dispatchKey(name, "keydown");
      }
    }
    rafId = frameWindow.requestAnimationFrame(poll);
  };
  rafId = frameWindow.requestAnimationFrame(poll);

  return {
    suppress(value: boolean) {
      if (value && !suppressed) {releaseAll();}
      suppressed = value;
    },
    close() {
      if (closed) {return;}
      closed = true;
      frameWindow.cancelAnimationFrame(rafId);
      releaseAll();
      controller.abort();
      if (!restoredNav) {
        restoredNav = true;
        try {
          Object.defineProperty(nav, "getGamepads", {
            configurable: true,
            writable: true,
            value: origGetGamepads,
          });
        } catch { /* ignore */ }
      }
    },
  };
}
