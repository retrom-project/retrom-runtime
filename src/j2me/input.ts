import {createActionInputState, installGamepadPoller} from "../provider/phone-input.js";

const buttons = [
  "FIRE", "SOFT_RIGHT", "SOFT_LEFT", "DIGIT_1", "DIGIT_3", "DIGIT_7", "DIGIT_9", "DIGIT_0",
  "SOFT_RIGHT", "SOFT_LEFT", "STAR", "POUND", "UP", "DOWN", "LEFT", "RIGHT",
] as const;
export type J2meGamepadAction = typeof buttons[number];
export type J2meInputAction = J2meGamepadAction | "DIGIT_2" | "DIGIT_4" | "DIGIT_5" | "DIGIT_6" | "DIGIT_8";

/** Each source owns its held actions; releasing one source preserves the others. */
export function createJ2meInputState(send: (action: J2meInputAction, pressed: boolean) => void) {
  return createActionInputState<J2meInputAction>(send);
}

function actions(pad: Gamepad | undefined): Set<J2meGamepadAction> {
  const desired = new Set<J2meGamepadAction>();
  if (!pad) {return desired;}
  buttons.forEach((action, index) => {
    if (pad.buttons[index]?.pressed || pad.buttons[index]?.value >= .5) {desired.add(action);}
  });
  if (pad.axes[0] <= -.55) {desired.add("LEFT");}
  if (pad.axes[0] >= .55) {desired.add("RIGHT");}
  if (pad.axes[1] <= -.55) {desired.add("UP");}
  if (pad.axes[1] >= .55) {desired.add("DOWN");}
  return desired;
}

/** The Provider owns this frame's gamepad mapping; the core still owns its physical keyboard. */
export function installJ2meGamepad(
  realm: Window,
  setInput: (action: J2meGamepadAction, pressed: boolean) => void,
  active: () => boolean,
) {
  const navigator = realm.navigator;
  const descriptor = Object.getOwnPropertyDescriptor(navigator, "getGamepads");
  if (descriptor && !descriptor.configurable || typeof navigator.getGamepads !== "function") {
    throw new Error("J2ME_INPUT_UNAVAILABLE");
  }
  // Capture the already-installed Host filter, including menu suppression and reserved chords.
  const source = navigator.getGamepads.bind(navigator);
  const coreGamepads = () => [];
  Object.defineProperty(navigator, "getGamepads", {configurable: true,
    enumerable: descriptor?.enumerable ?? false, writable: true, value: coreGamepads});
  const held = new Set<J2meGamepadAction>();
  function update(desired: Set<J2meGamepadAction>) {
    for (const action of held) {
      if (!desired.has(action)) {setInput(action, false); held.delete(action);}
    }
    for (const action of desired) {
      if (!held.has(action)) {setInput(action, true); held.add(action);}
    }
  }
  return installGamepadPoller(realm, source, pad => update(actions(pad)), active, () => {
    if (navigator.getGamepads === coreGamepads) {
      if (descriptor) {Object.defineProperty(navigator, "getGamepads", descriptor);}
      else {Reflect.deleteProperty(navigator, "getGamepads");}
    }
  });
}
