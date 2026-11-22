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

export function installCatSystem2Input(frameWindow: Window, canvas: HTMLCanvasElement, engine: CatSystem2Engine) {
  const controller = new AbortController();
  const options = {signal: controller.signal};
  let suppressed = false;
  const devices = () => engine.inputBindings;
  const key = (event: KeyboardEvent, down: boolean) => {
    if (suppressed || event.defaultPrevented || !devices().acceptsKeyboard(event)) {return;}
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
  frameWindow.addEventListener("blur", () => devices().releaseAll(), options);
  return {
    samplePad: () => devices().gamepad(suppressed ? [] : catSystem2Gamepad(frameWindow.navigator)),
    suppress: (value: boolean) => {
      if (value && !suppressed) {devices().releaseAll();}
      suppressed = value;
    },
    close: () => {controller.abort(); devices().releaseAll();},
  };
}
