export const MR_KEY_PRESS = 0;
export const MR_KEY_RELEASE = 1;
export const MR_MOUSE_DOWN = 2;
export const MR_MOUSE_UP = 3;
export const MR_MENU_SELECT = 4;
export const MR_MENU_RETURN = 5;
export const MR_DIALOG_EVENT = 6;
export const MR_MOUSE_MOVE = 12;

export const vmrpKeyCodes = {
  DIGIT_0: 0,
  DIGIT_1: 1,
  DIGIT_2: 2,
  DIGIT_3: 3,
  DIGIT_4: 4,
  DIGIT_5: 5,
  DIGIT_6: 6,
  DIGIT_7: 7,
  DIGIT_8: 8,
  DIGIT_9: 9,
  STAR: 10,
  POUND: 11,
  UP: 12,
  DOWN: 13,
  LEFT: 14,
  RIGHT: 15,
  SEND: 16,
  SOFT_LEFT: 17,
  SOFT_RIGHT: 18,
  FIRE: 20,
} as const;

export type VmrpInputAction = keyof typeof vmrpKeyCodes;

// Standard gamepad button order: 0=A, 1=B, 2=X, 3=Y, 4=LB, 5=RB, 6=LT, 7=RT, 8=Select, 9=Start, 10=L3, 11=R3, 12..15=D-pad.
// Each button maps to exactly one VMRP action with zero overlap across input types.
const gamepadButtons: readonly (VmrpInputAction | null)[] = [
  "FIRE",
  "SOFT_RIGHT",
  "SOFT_LEFT",
  "DIGIT_1",
  "DIGIT_3",
  "DIGIT_7",
  "DIGIT_9",
  "DIGIT_0",
  "STAR",
  "POUND",
  null,
  null,
  "UP",
  "DOWN",
  "LEFT",
  "RIGHT",
];

const keyboardMap: Readonly<Record<string, VmrpInputAction>> = {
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
};

export function keyboardAction(code: string): VmrpInputAction | null {
  return keyboardMap[code] ?? null;
}

export function gamepadActions(pad: Gamepad | undefined): Set<VmrpInputAction> {
  const desired = new Set<VmrpInputAction>();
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

/** Each input source owns its held actions; releasing one source preserves others. */
export function createVmrpInputState(send: (action: VmrpInputAction, pressed: boolean) => void) {
  const sources = new Map<string, Set<VmrpInputAction>>();
  const held = new Set<VmrpInputAction>();
  const sync = () => {
    const desired = new Set<VmrpInputAction>();
    for (const set of sources.values()) {
      for (const action of set) {desired.add(action);}
    }
    for (const action of [...held]) {
      if (!desired.has(action)) {held.delete(action); send(action, false);}
    }
    for (const action of desired) {
      if (!held.has(action)) {held.add(action); send(action, true);}
    }
  };
  return {
    replace(source: string, actions: Iterable<VmrpInputAction>) {
      const next = new Set(actions);
      if (next.size) {sources.set(source, next);} else {sources.delete(source);}
      sync();
    },
    set(source: string, action: VmrpInputAction, pressed: boolean) {
      const next = new Set(sources.get(source) ?? []);
      if (pressed) {next.add(action);} else {next.delete(action);}
      if (next.size) {sources.set(source, next);} else {sources.delete(source);}
      sync();
    },
    releaseAll() {
      sources.clear();
      sync();
    },
  };
}

export function installVmrpGamepad(
  realm: Window,
  replace: (actions: Iterable<VmrpInputAction>) => void,
  active: () => boolean,
) {
  const nav = realm.navigator;
  const source = typeof nav.getGamepads === "function" ? nav.getGamepads.bind(nav) : () => [];
  let paused = true, stopped = false, frame = 0;
  const release = () => replace([]);
  const hidden = () => {if (realm.document.hidden) {release();}};
  const tick = () => {
    if (stopped) {return;}
    const pad = !paused && active() && realm.document.hasFocus() && !realm.document.hidden
      ? Array.from(source()).find(item => item?.connected && item.mapping === "standard") ?? undefined
      : undefined;
    replace(gamepadActions(pad));
    frame = realm.requestAnimationFrame(tick);
  };
  realm.addEventListener("blur", release);
  realm.document.addEventListener("visibilitychange", hidden);
  frame = realm.requestAnimationFrame(tick);
  return {
    pause() {paused = true; release();},
    resume() {paused = false;},
    dispose() {
      if (stopped) {return;}
      stopped = true;
      realm.cancelAnimationFrame(frame);
      realm.removeEventListener("blur", release);
      realm.document.removeEventListener("visibilitychange", hidden);
      release();
    },
  };
}
