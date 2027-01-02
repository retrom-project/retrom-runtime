import {inputObserver} from "./input-observations.js";
import type {RuntimeTouchGamepadV1} from "./module-api.js";
import {touchGamepadLayout, touchGamepadStyle, type TouchGamepadOptions, type TouchStickMode} from "./touch-gamepad-layout.js";
import {createStickZone, floatingSticks, type StickPoint} from "./touch-stick-float.js";

/** Standard-mapping indices: bottom/right/left/top face buttons and the D-pad. */
const dpad = {up: 12, down: 13, left: 14, right: 15} as const;
const buttonCount = 17;
const device = "touch-gamepad";

type GamepadLike = Pick<Gamepad, "axes" | "buttons" | "connected" | "id" | "index" | "mapping" | "timestamp">;
type ControlPointer = Pick<PointerEvent, "target" | "pointerId" | "clientX" | "clientY" | "preventDefault" | "stopPropagation">;

/** Pressed standard buttons of the on-screen pad; pure so merging is testable without a DOM. */
export class TouchGamepadState {
  private readonly pressed = new Set<number>();
  private changedAt = 0;
  private axes = [0, 0, 0, 0];

  setAxis(index: number, value: number, nowMs: number) {
    const next = Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
    if (this.axes[index] === next) {return false;}
    this.axes[index] = next; this.changedAt = nowMs;
    return true;
  }

  set(index: number, down: boolean, nowMs: number) {
    if (this.pressed.has(index) === down) {return false;}
    if (down) {this.pressed.add(index);} else {this.pressed.delete(index);}
    this.changedAt = nowMs;
    return true;
  }

  releaseAll(nowMs: number) {
    const released = [...this.pressed];
    for (const index of released) {this.set(index, false, nowMs);}
    for (let index = 0; index < this.axes.length; index++) {this.setAxis(index, 0, nowMs);}
    return released;
  }

  isPressed(index: number) {return this.pressed.has(index);}

  snapshot(): GamepadLike {
    return {
      axes: [...this.axes],
      buttons: Array.from({length: buttonCount}, (_, index) => {
        const down = this.pressed.has(index);
        return {pressed: down, touched: down, value: down ? 1 : 0};
      }),
      connected: true, id: "Retrom touch gamepad (STANDARD GAMEPAD)", index: 0, mapping: "standard",
      timestamp: this.changedAt,
    } as unknown as GamepadLike;
  }
}

/** The on-screen pad acts as player 1: it is merged into slot 0, OR-ing with a physical pad there. */
export function mergeTouchGamepad(gamepads: readonly (GamepadLike | null)[], touch: GamepadLike | null) {
  if (!touch) {return [...gamepads];}
  const result = [...gamepads];
  const physical = result[0];
  if (!physical || physical.mapping !== "standard") {result[0] = touch; return result;}
  result[0] = {
    axes: Array.from({length: Math.max(physical.axes.length, touch.axes.length)}, (_, index) =>
      touch.axes[index] || physical.axes[index] || 0), connected: physical.connected, id: physical.id, index: physical.index,
    mapping: physical.mapping, timestamp: Math.max(physical.timestamp, touch.timestamp),
    buttons: Array.from({length: Math.max(physical.buttons.length, touch.buttons.length)}, (_, index) => {
      const button = physical.buttons[index];
      const down = Boolean(touch.buttons[index]?.pressed);
      return down ? {pressed: true, touched: true, value: 1} : {pressed: button?.pressed ?? false, touched: button?.touched ?? false, value: button?.value ?? 0};
    }),
  } as unknown as GamepadLike;
  return result;
}

/** D-pad direction for a point relative to the pad centre, with a dead zone and 45-degree diagonals. */
export function dpadDirections(dx: number, dy: number, radius: number) {
  const distance = Math.hypot(dx, dy);
  if (!(radius > 0) || distance < radius * 0.25) {return [];}
  const sector = ((Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) % 8) + 8) % 8;
  return ([
    [dpad.right], [dpad.right, dpad.down], [dpad.down], [dpad.down, dpad.left],
    [dpad.left], [dpad.left, dpad.up], [dpad.up], [dpad.up, dpad.right],
  ] as const)[sector];
}

export type TouchGamepad = RuntimeTouchGamepadV1 & {
  /** Current stick mode ("FIXED" | "FLOATING"). */
  getStickMode(): TouchStickMode;
  /** Switches between floating and fixed stick mode after releasing active touches. */
  setStickMode(mode: TouchStickMode): Promise<void>;
  /** Current pad for the gamepad filter, or null while hidden. */
  current(): GamepadLike | null;
  /** A physical controller in use hides the touch layout until the next touch. */
  observePhysical(gamepads: readonly (GamepadLike | null)[]): void;
  releaseAll(): void;
  setSuspended(suspended: boolean): void;
  cleanup(): void;
};

/** Shows an on-screen standard gamepad on touch-first devices inside a same-origin runtime frame. */
export function installTouchGamepad(frameWindow: Window, options: TouchGamepadOptions = {}): TouchGamepad {
  const document = frameWindow.document;
  const state = new TouchGamepadState();
  const now = () => frameWindow.performance.now();
  const style = document.createElement("style");
  style.dataset.retromTouchGamepadStyle = "";
  style.textContent = touchGamepadStyle;
  document.head.append(style);
  const root = document.createElement("div");
  root.dataset.retromTouchGamepad = "";
  root.dataset.layout = options.layout ?? "STANDARD";
  root.setAttribute("aria-hidden", "true");
  const layout = touchGamepadLayout(options.layout, options);
  let stickMode: TouchStickMode = options.stickMode === "FIXED" ? "FIXED" : "FLOATING";
  let zone = createStickZone(document, root, options, stickMode);
  let floating = stickMode === "FLOATING";
  const {floatTo, offset, nearest} = floatingSticks(frameWindow);

  const pad = document.createElement("div");
  pad.dataset.control = "dpad";
  const padKnob = document.createElement("span");
  padKnob.dataset.knob = ""; pad.append(padKnob);
  root.append(pad);
  const faces = new Map<number, HTMLElement>();
  for (const {index, label, slot} of layout.faces) {
    const button = document.createElement("div");
    button.dataset.control = "face"; button.dataset.face = slot; button.textContent = label;
    root.append(button); faces.set(index, button);
  }
  for (const {index, label, side} of layout.auxiliary) {
    const button = document.createElement("div");
    button.dataset.control = "button"; button.dataset.button = String(index);
    button.dataset.side = side; button.textContent = label;
    root.append(button); faces.set(index, button);
  }
  const analog = layout.analog ? document.createElement("div") : null;
  const knob = analog ? document.createElement("span") : null;
  if (analog && knob) {
    analog.dataset.control = "analog"; knob.dataset.knob = "";
    analog.append(knob); root.append(analog);
  }
  document.body.append(root);

  // Each touch owns one control; the D-pad follows its finger until release.
  const owners = new Map<number, {control: "dpad" | "analog" | number; held: readonly number[]; point?: StickPoint; origin?: StickPoint}>();
  const heldElsewhere = (pointerId: number, index: number) =>
    [...owners].some(([id, owner]) => id !== pointerId && owner.held.includes(index));
  const apply = (index: number, down: boolean) => {
    if (!state.set(index, down, now())) {return;}
    faces.get(index)?.toggleAttribute("data-active", down);
    inputObserver(frameWindow)?.record({device, control: `Button ${index}`, value: down ? 1 : 0,
      stage: "BROWSER", target: null, reason: null}, now());
  };
  const hold = (pointerId: number, control: "dpad" | "analog" | number, next: readonly number[]) => {
    const previous = owners.get(pointerId)?.held ?? [];
    owners.set(pointerId, {...owners.get(pointerId), control, held: next});
    for (const index of previous) {if (!next.includes(index) && !heldElsewhere(pointerId, index)) {apply(index, false);}}
    for (const index of next) {apply(index, true);}
  };
  const release = (pointerId: number) => {
    const owner = owners.get(pointerId);
    if (!owner) {return;}
    owners.delete(pointerId);
    if (owner.control === "analog") {resetAnalog(); if (analog) {floatTo(analog);}}
    if (owner.control === "dpad") {
      if (owner.origin) {floatTo(pad, [...owners.values()].reverse().find(value => value.control === "dpad")?.origin);}
      const remaining = [...owners.values()].reverse().find(value => value.control === "dpad")?.point;
      positionStick(pad, remaining?.x ?? 0, remaining?.y ?? 0);
    }
    for (const index of owner.held) {if (!heldElsewhere(pointerId, index)) {apply(index, false);}}
  };
  const releaseAll = () => {
    owners.clear();
    resetAnalog(); positionStick(pad); floatTo(pad);
    if (analog) {floatTo(analog);}
    for (const index of state.releaseAll(now())) {
      faces.get(index)?.removeAttribute("data-active");
      inputObserver(frameWindow)?.record({device, control: `Button ${index}`, value: 0, stage: "BROWSER", target: null, reason: null}, now());
    }
  };
  const resetAnalog = () => {
    state.setAxis(0, 0, now()); state.setAxis(1, 0, now());
    if (analog) {positionStick(analog);}
  };
  const positionStick = (control: HTMLElement, x = 0, y = 0) => {
    control.toggleAttribute("data-active", x !== 0 || y !== 0);
    for (const [axis, value] of [["x", x], ["y", y]] as const) {
      if (value === 0) {control.style.removeProperty(`--stick-${axis}`);}
      else {control.style.setProperty(`--stick-${axis}`, `${value}px`);}
    }
  };
  const moveStick = (event: ControlPointer, control: HTMLElement, x: number, y: number) => {
    const distance = Math.hypot(x, y), scale = distance > 1 ? 1 / distance : 1;
    const travel = control.getBoundingClientRect().width / 4;
    const point = {x: x * scale * travel, y: y * scale * travel};
    const owner = owners.get(event.pointerId);
    if (owner) {owner.point = point;}
    positionStick(control, point.x, point.y);
  };
  const relative = (event: ControlPointer, control: HTMLElement) =>
    offset({x: event.clientX, y: event.clientY}, control, owners.get(event.pointerId)?.origin);
  const moveAnalog = (event: ControlPointer) => {
    if (!analog || !knob) {return;}
    const {dx: offsetX, dy: offsetY, radius} = relative(event, analog);
    if (!(radius > 0)) {return;}
    const dx = offsetX / radius, dy = offsetY / radius;
    const distance = Math.hypot(dx, dy), scale = distance > 1 ? 1 / distance : 1;
    const x = distance < .15 ? 0 : dx * scale, y = distance < .15 ? 0 : dy * scale;
    state.setAxis(0, x, now()); state.setAxis(1, y, now());
    moveStick(event, analog, x, y);
  };
  const moveDpad = (event: ControlPointer) => {
    const {dx, dy, radius} = relative(event, pad);
    hold(event.pointerId, "dpad", dpadDirections(dx, dy, radius));
    if (radius > 0) {moveStick(event, pad, dx / radius, dy / radius);}
  };
  const swallow = (event: Pick<Event, "preventDefault" | "stopPropagation">) => {event.preventDefault(); event.stopPropagation();};
  const capturePointer = (control: HTMLElement, pointerId: number, capture: boolean) => {
    if (!capture) {return true;}
    try {control.setPointerCapture?.(pointerId); return true;}
    catch (error) {
      if (!(error instanceof (frameWindow as Window & {DOMException: typeof DOMException}).DOMException)) {throw error;}
      if (error.name === "NotFoundError") {release(pointerId); return false;}
      // Pointer-locked cores cannot capture. Window-level release still ends the press.
      if (error.name !== "InvalidStateError") {throw error;}
      return true;
    }
  };

  const down = (event: ControlPointer, capture = true) => {
    const control = (event.target as Element | null)?.closest?.("[data-control]");
    if (!control || !root.contains(control)) {return;}
    if (root.hidden) {return;}
    swallow(event);
    frameWindow.focus();
    if (disposed || !root.isConnected) {return;}
    if (!capturePointer(control as HTMLElement, event.pointerId, capture)) {return;}
    const stick = control === zone ? nearest({x: event.clientX, y: event.clientY}, [pad, analog]) : control;
    if (stick === pad) {startStick(event, pad, "dpad"); moveDpad(event); return;}
    if (stick === analog && analog) {
      if ([...owners.values()].some(owner => owner.control === "analog")) {return;}
      startStick(event, analog, "analog"); moveAnalog(event); return;
    }
    const index = [...faces].find(([, element]) => element === control)?.[0];
    if (index !== undefined) {hold(event.pointerId, index, [index]);}
  };
  /** A floating stick takes the touch-down point as its centre, so the first contact never carries a direction. */
  const startStick = (event: ControlPointer, control: HTMLElement, kind: "dpad" | "analog") => {
    const origin = floating ? {x: event.clientX, y: event.clientY} : undefined;
    owners.set(event.pointerId, {control: kind, held: owners.get(event.pointerId)?.held ?? [], origin});
    if (origin) {floatTo(control, origin);}
  };
  const move = (event: ControlPointer) => {
    const owner = owners.get(event.pointerId);
    if (!owner) {return;}
    swallow(event);
    if (owner.control === "dpad") {moveDpad(event);}
    if (owner.control === "analog") {moveAnalog(event);}
  };
  const up = (event: ControlPointer) => {
    if (!owners.has(event.pointerId)) {return;}
    swallow(event); release(event.pointerId);
  };
  const pointerDown = (event: PointerEvent) => {
    // Under pointer lock Chrome zeros touch PointerEvent coordinates. TouchEvent retains them.
    if (event.pointerType === "touch" && document.pointerLockElement) {return;}
    down(event);
  };
  const lockedTouch = (event: TouchEvent) => {
    for (const point of Array.from(event.changedTouches)) {
      const pointerId = -point.identifier - 1;
      if (event.type === "touchstart" ? !document.pointerLockElement : !owners.has(pointerId)) {continue;}
      const input: ControlPointer = {target: point.target, pointerId, clientX: point.clientX, clientY: point.clientY,
        preventDefault: () => event.preventDefault(), stopPropagation: () => event.stopPropagation()};
      if (event.type === "touchstart") {
        down(input, false);
        // Virtual controls use absolute touches; release the mouse lock so the host toolbar remains reachable.
        if (owners.has(pointerId)) {document.exitPointerLock?.();}
      }
      else if (event.type === "touchmove") {move(input);}
      else {up(input);}
    }
  };
  root.addEventListener("pointerdown", pointerDown);
  root.addEventListener("touchstart", lockedTouch, {passive: false});
  for (const type of ["touchmove", "touchend", "touchcancel"] as const) {frameWindow.addEventListener(type, lockedTouch, {capture: true, passive: false});}
  root.addEventListener("pointermove", move);
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const) {root.addEventListener(type, up);}
  for (const type of ["pointerup", "pointercancel"] as const) {frameWindow.addEventListener(type, up, true);}
  root.addEventListener("contextmenu", swallow);

  let announced = false;
  let physicalAtZero = false;
  const announce = (type: "gamepadconnected" | "gamepaddisconnected") => {
    const event = new (frameWindow as Window & {Event: typeof Event}).Event(type);
    Object.defineProperty(event, "gamepad", {value: state.snapshot()});
    frameWindow.dispatchEvent(event);
  };
  const setVisible = (visible: boolean) => {
    if (root.hidden === !visible) {return;}
    root.hidden = !visible;
    if (!visible) {releaseAll();}
    // A physical pad in slot 0 already announced itself; otherwise the core must learn about this one.
    if (visible && !announced && !physicalAtZero) {announced = true; announce("gamepadconnected");}
    if (!visible && announced && !physicalAtZero) {announced = false; announce("gamepaddisconnected");}
  };
  const touchFirst = frameWindow.matchMedia?.("(hover: none) and (pointer: coarse)");
  let enabled = options.enabled ?? true, suspended = false, disposed = false;
  let touchActive = Boolean(touchFirst?.matches), physicalHidden = false;
  const refresh = () => setVisible(enabled && !suspended && touchActive && !physicalHidden);
  root.hidden = true;
  refresh();
  const touched = (event: PointerEvent) => {
    if (event.pointerType === "touch") {touchActive = true; physicalHidden = false; refresh();}
  };
  frameWindow.addEventListener("pointerdown", touched, true);
  const hiddenPage = () => {if (document.visibilityState !== "visible") {releaseAll();}};
  frameWindow.addEventListener("blur", releaseAll);
  document.addEventListener("visibilitychange", hiddenPage);

  return {
    getState: () => ({enabled}),
    getStickMode: () => stickMode,
    setStickMode: async (mode) => {
      if (disposed || (mode !== "FIXED" && mode !== "FLOATING")) {throw new Error("PLAYER_RUNTIME_CONTRACT_INVALID");}
      if (mode === stickMode) {return;}
      releaseAll();
      stickMode = mode;
      floating = mode === "FLOATING";
      zone?.remove();
      zone = createStickZone(document, root, options, mode);
    },
    releaseAll,
    setEnabled: async (value) => {
      if (disposed || typeof value !== "boolean") {throw new Error("PLAYER_RUNTIME_CONTRACT_INVALID");}
      enabled = value;
      if (value) {touchActive = true; physicalHidden = false;}
      refresh();
    },
    setSuspended: (value) => {if (!disposed) {suspended = value; refresh();}},
    current: () => root.hidden || disposed ? null : state.snapshot(),
    observePhysical: (gamepads) => {
      if (disposed) {return;}
      physicalAtZero = Boolean(gamepads[0]);
      if (root.hidden) {return;}
      const active = gamepads.some((gamepad) => gamepad?.buttons.some((button) => button.pressed));
      if (active) {physicalHidden = true; refresh();}
    },
    cleanup: () => {
      if (disposed) {return;}
      disposed = true;
      releaseAll();
      frameWindow.removeEventListener("pointerdown", touched, true);
      for (const type of ["touchmove", "touchend", "touchcancel"] as const) {frameWindow.removeEventListener(type, lockedTouch, true);}
      for (const type of ["pointerup", "pointercancel"] as const) {frameWindow.removeEventListener(type, up, true);}
      frameWindow.removeEventListener("blur", releaseAll);
      document.removeEventListener("visibilitychange", hiddenPage);
      root.remove(); style.remove();
    },
  };
}
