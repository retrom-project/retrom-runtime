import type {CatSystem2Engine, CatSystem2Pad} from "./core.js";

const released = {pressed: false};

export function catSystem2Gamepad(navigator: Navigator): CatSystem2Pad[] {
  const pad = Array.from(navigator.getGamepads?.() ?? []).find(value => value?.connected && value.mapping === "standard");
  if (!pad) {return [];}
  const {buttons, axes} = pad;
  // Native directions have dedicated slots. Leave the corresponding raw buttons
  // empty so a single D-pad press cannot also activate a custom native button.
  return [{connected: true,
    axes: [direction(axes[0], buttons[14], buttons[15]), direction(axes[1], buttons[12], buttons[13])],
    buttons: buttons.map((button, index) => index >= 12 && index <= 15 ? released : button),
  }];
}

function direction(axis: number, negative?: GamepadButton, positive?: GamepadButton) {
  if (negative?.pressed || positive?.pressed) {return Number(!!positive?.pressed) - Number(!!negative?.pressed);}
  return axis;
}

type Devices = CatSystem2Engine["inputBindings"];

function padInput() {
  const keyboardDown = new Set<number>();
  let current: Devices | undefined;
  let routedNative = false;
  const deliver = (input: Devices, keyCode: number, down: boolean) => {
    // A player may hold the same key on a physical keyboard. The core tracks
    // callers by code while keyCode still selects the game's authored binding.
    const event = {code: `RetromGamepad${keyCode}`, keyCode, isComposing: false, repeat: false};
    if (down && !input.acceptsKeyboard(event)) {return;}
    input.keyboard(event, down);
    if (down) {keyboardDown.add(keyCode);} else {keyboardDown.delete(keyCode);}
  };
  const releaseKeyboard = () => {
    if (current) {for (const keyCode of keyboardDown) {deliver(current, keyCode, false);}}
  };
  return {
    sample(devices: Devices, pads: readonly CatSystem2Pad[]) {
      if (current !== devices) {
        releaseKeyboard();
        if (routedNative) {current?.gamepad([]);}
        current = devices; routedNative = false;
      }
      if (devices.configuration.keys.enableJoypad) {
        releaseKeyboard();
        devices.gamepad(pads); routedNative = true;
        return;
      }
      if (routedNative) {devices.gamepad([]); routedNative = false;}
      const next = padKeyboardKeys(pads[0]);
      for (const keyCode of keyboardDown) {if (!next.has(keyCode)) {deliver(devices, keyCode, false);}}
      for (const keyCode of next) {if (!keyboardDown.has(keyCode)) {deliver(devices, keyCode, true);}}
    },
    reset: () => {keyboardDown.clear(); routedNative = false;},
  };
}

function isBrowserDevToolsKey(event: KeyboardEvent) {
  return event.code === "F12" || event.key === "F12" || event.keyCode === 123;
}

function padKeyboardKeys(pad: CatSystem2Pad | undefined) {
  const keys = new Set<number>();
  if (pad) {
    const [horizontal, vertical] = pad.axes;
    if (horizontal < -0.5) {keys.add(37);}
    if (vertical < -0.5) {keys.add(38);}
    if (horizontal > 0.5) {keys.add(39);}
    if (vertical > 0.5) {keys.add(40);}
    if (pad.buttons[0]?.pressed) {keys.add(13);}
  }
  return keys;
}

export function installCatSystem2Input(frameWindow: Window, canvas: HTMLCanvasElement, engine: CatSystem2Engine) {
  const controller = new AbortController();
  const options = {signal: controller.signal};
  let suppressed = false;
  const devices = () => engine.inputBindings;
  const pad = padInput();
  const release = () => {pad.reset(); devices().releaseAll();};
  const key = (event: KeyboardEvent, down: boolean) => {
    if (suppressed || event.defaultPrevented || isBrowserDevToolsKey(event) || !devices().acceptsKeyboard(event)) {return;}
    event.preventDefault();
    devices().keyboard(event, down);
  };
  const pointer = (event: PointerEvent) => {
    const bounds = canvas.getBoundingClientRect();
    return [(event.clientX - bounds.left) / bounds.width * canvas.width,
      (event.clientY - bounds.top) / bounds.height * canvas.height] as const;
  };
  frameWindow.document.addEventListener("keydown", event => key(event, true), options);
  frameWindow.document.addEventListener("keyup", event => key(event, false), options);
  canvas.addEventListener("pointerdown", event => {
    if (suppressed) {return;}
    canvas.focus({preventScroll: true});
    canvas.setPointerCapture?.(event.pointerId);
    engine.pointerButton(...pointer(event), event.button, true);
  }, options);
  canvas.addEventListener("pointerup", event => {
    if (!suppressed) {engine.pointerButton(...pointer(event), event.button, false);}
  }, options);
  canvas.addEventListener("pointermove", event => {
    if (!suppressed) {engine.hover(...pointer(event));}
  }, options);
  canvas.addEventListener("pointerleave", () => {if (!suppressed) {engine.hover(null, null);}}, options);
  canvas.addEventListener("pointercancel", () => devices().releasePointer(), options);
  canvas.addEventListener("contextmenu", event => event.preventDefault(), options);
  canvas.addEventListener("wheel", event => {
    if (suppressed) {return;}
    event.preventDefault(); devices().wheel(event.deltaY < 0);
  }, {...options, passive: false});
  frameWindow.addEventListener("blur", release, options);
  return {
    samplePad: () => pad.sample(devices(), suppressed ? [] : catSystem2Gamepad(frameWindow.navigator)),
    suppress: (value: boolean) => {
      if (value && !suppressed) {release();}
      suppressed = value;
    },
    close: () => {controller.abort(); release();},
  };
}
