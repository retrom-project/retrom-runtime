import {createActionInputState, installGamepadPoller} from "../provider/phone-input.js";

/** Symbian TStdScanCode values expected by eka2l1_web_key(). */
export const eka2l1KeyCodes = {
  UP: 16,
  DOWN: 17,
  LEFT: 14,
  RIGHT: 15,
  FIRE: 167,
  SOFT_LEFT: 164,
  SOFT_RIGHT: 165,
  BACKSPACE: 1,
  SEND: 196,
  END: 197,
  DIGIT_0: 48,
  DIGIT_1: 49,
  DIGIT_2: 50,
  DIGIT_3: 51,
  DIGIT_4: 52,
  DIGIT_5: 53,
  DIGIT_6: 54,
  DIGIT_7: 55,
  DIGIT_8: 56,
  DIGIT_9: 57,
  STAR: 133,
  POUND: 127,
  LEFT_CTRL: 22,
} as const;

export type Eka2l1InputAction = keyof typeof eka2l1KeyCodes;

// Standard gamepad button order: 0=A, 1=B, 2=X, 3=Y, 4=LB, 5=RB, 6=LT, 7=RT, 8=Select, 9=Start, 10=L3, 11=R3, 12..15=D-pad.
// Strict 1-to-1 mapping: each standard gamepad button maps to at most one Symbian key.
const gamepadButtons: readonly (Eka2l1InputAction | null)[] = [
  "FIRE",
  "SOFT_RIGHT",
  "SOFT_LEFT",
  "DIGIT_5",
  "DIGIT_1",
  "DIGIT_3",
  "DIGIT_7",
  "DIGIT_9",
  "STAR",
  "POUND",
  null,
  null,
  "UP",
  "DOWN",
  "LEFT",
  "RIGHT",
];

const keyboardMap: Readonly<Record<string, Eka2l1InputAction>> = {
  ArrowUp: "UP",
  KeyW: "UP",
  ArrowDown: "DOWN",
  KeyS: "DOWN",
  ArrowLeft: "LEFT",
  KeyA: "LEFT",
  ArrowRight: "RIGHT",
  KeyD: "RIGHT",
  Enter: "FIRE",
  NumpadEnter: "FIRE",
  Space: "FIRE",
  KeyQ: "SOFT_LEFT",
  BracketLeft: "SOFT_LEFT",
  KeyE: "SOFT_RIGHT",
  BracketRight: "SOFT_RIGHT",
  Backspace: "BACKSPACE",
  Digit0: "DIGIT_0",
  Numpad0: "DIGIT_0",
  Digit1: "DIGIT_1",
  Numpad1: "DIGIT_1",
  Digit2: "DIGIT_2",
  Numpad2: "DIGIT_2",
  Digit3: "DIGIT_3",
  Numpad3: "DIGIT_3",
  Digit4: "DIGIT_4",
  Numpad4: "DIGIT_4",
  Digit5: "DIGIT_5",
  Numpad5: "DIGIT_5",
  Digit6: "DIGIT_6",
  Numpad6: "DIGIT_6",
  Digit7: "DIGIT_7",
  Numpad7: "DIGIT_7",
  Digit8: "DIGIT_8",
  Numpad8: "DIGIT_8",
  Digit9: "DIGIT_9",
  Numpad9: "DIGIT_9",
  Minus: "STAR",
  NumpadMultiply: "STAR",
  Equal: "POUND",
  NumpadDivide: "POUND",
  Tab: "SEND",
  ControlLeft: "LEFT_CTRL",
};

export function keyboardAction(code: string): Eka2l1InputAction | null {
  return keyboardMap[code] ?? null;
}

export function gamepadActions(pad: Gamepad | undefined): Set<Eka2l1InputAction> {
  const desired = new Set<Eka2l1InputAction>();
  if (!pad) {return desired;}
  gamepadButtons.forEach((action, index) => {
    if (action && (pad.buttons[index]?.pressed || (pad.buttons[index]?.value ?? 0) >= 0.5)) {
      desired.add(action);
    }
  });
  if ((pad.axes[0] ?? 0) <= -0.55) {desired.add("LEFT");}
  if ((pad.axes[0] ?? 0) >= 0.55) {desired.add("RIGHT");}
  if ((pad.axes[1] ?? 0) <= -0.55) {desired.add("UP");}
  if ((pad.axes[1] ?? 0) >= 0.55) {desired.add("DOWN");}
  return desired;
}

export function createEka2l1InputState(sendKey: (code: number, pressed: boolean) => void) {
  return createActionInputState<Eka2l1InputAction>((action, pressed) => {
    sendKey(eka2l1KeyCodes[action], pressed);
  });
}

export {installGamepadPoller};
