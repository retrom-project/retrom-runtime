import {afterEach, describe, expect, it, vi} from "vitest";
import {installGamepadCursor} from "./gamepad-cursor.js";
import {installRuntimeGamepadFilter, RuntimeGamepadFilter} from "./gamepad-filter.js";

function setup(defaultEnabled = true, protocol: "mouse" | "pointer" = "mouse", filter?: RuntimeGamepadFilter) {
  const canvas = document.createElement("canvas");
  document.body.append(canvas);
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 50, 800, 600));
  const pad = {index: 2, connected: true, mapping: "standard" as const, id: "pad", timestamp: 0,
    axes: [0, 0, 0, 0], buttons: Array.from({length: 17}, () => ({pressed: false, touched: false, value: 0}))};
  let pads: (typeof pad | null)[] = [null, pad];
  const native = () => pads;
  Object.defineProperty(navigator, "getGamepads", {configurable: true, value: native});
  const removeFilter = filter ? installRuntimeGamepadFilter(window, filter) : () => undefined;
  let callback: FrameRequestCallback = () => undefined;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(fn => {callback = fn; return 1;});
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
  const events: MouseEvent[] = [];
  for (const type of ["mousemove", "mousedown", "mouseup", "click", "contextmenu"]) {
    canvas.addEventListener(type, event => events.push(event as MouseEvent));
  }
  const cursor = installGamepadCursor(window, canvas, {defaultEnabled, protocol});
  const press = (index: number, down = true) => {pad.buttons[index] = {pressed: down, touched: down, value: Number(down)};};
  return {cursor, canvas, pad, press, events, native, removeFilter, tick: (time: number) => callback(time), disconnect: () => {pads = [];}};
}

afterEach(() => {vi.restoreAllMocks(); document.body.replaceChildren(); Reflect.deleteProperty(navigator, "getGamepads");});

describe("shared gamepad cursor", () => {
  it.each([
    ["mouse", true], ["mouse", false], ["pointer", true], ["pointer", false],
  ] as const)("preserves the first %s click when the host claims the active controller (claimBeforePoll=%s)", (protocol, claimBeforePoll) => {
    const filter = new RuntimeGamepadFilter({activeGamepadIndex: null, suppressInput: false});
    const f = setup(true, protocol, filter);
    const edges: string[] = [];
    const prefix = protocol === "mouse" ? "mouse" : "pointer";
    for (const edge of ["down", "up"]) {f.canvas.addEventListener(`${prefix}${edge}`, event => edges.push(event.type));}
    const claim = () => {
      const policy = {activeGamepadIndex: f.pad.index, suppressInput: false};
      filter.setPolicy(policy); f.cursor.setInputPolicy(policy);
    };
    try {
      f.cursor.setInputPolicy({activeGamepadIndex: null, suppressInput: false});
      f.tick(0); f.pad.axes[0] = -0.6; f.tick(16); f.pad.axes[0] = 0; f.tick(32);
      f.press(0);
      if (claimBeforePoll) {claim();}
      f.tick(48);
      if (!claimBeforePoll) {claim();}
      f.press(0, false); f.tick(64);
      expect(edges).toEqual([`${prefix}down`, `${prefix}up`]);
      expect(f.events.filter(event => event.type === "click")).toHaveLength(1);
    } finally {f.cursor.dispose(); f.removeFilter();}
  });
  it("still releases and gates a held click when selection is cleared or input is suppressed", () => {
    for (const policy of [
      {activeGamepadIndex: null, suppressInput: false},
      {activeGamepadIndex: 2, suppressInput: true},
      {activeGamepadIndex: 7, suppressInput: false},
    ]) {
      const f = setup();
      try {
        f.cursor.setInputPolicy({activeGamepadIndex: 2, suppressInput: false});
        f.tick(0); f.press(0); f.tick(16);
        f.cursor.setInputPolicy(policy);
        f.cursor.setInputPolicy({activeGamepadIndex: 2, suppressInput: false}); f.tick(32);
        expect(f.events.filter(event => event.type === "mousedown")).toHaveLength(1);
        expect(f.events.filter(event => event.type === "mouseup")).toHaveLength(1);
        expect(f.events.filter(event => event.type === "click")).toHaveLength(0);
        f.press(0, false); f.tick(48); f.press(0); f.tick(64); f.press(0, false); f.tick(80);
        expect(f.events.filter(event => event.type === "click")).toHaveLength(1);
      } finally {f.cursor.dispose();}
    }
  });
  it("drains a reserved host-button pulse from the ownership gate while preserving the next intentional tap", () => {
    const filter = new RuntimeGamepadFilter({activeGamepadIndex: 2, suppressInput: false});
    const f = setup(true, "mouse", filter);
    try {
      f.cursor.setNativeOwned(true); f.press(8); f.tick(0);
      expect(f.cursor.readNativeGamepads()[1]?.buttons[8].pressed).toBe(false);
      f.press(8, false); f.tick(16);
      expect(f.cursor.readNativeGamepads()[1]?.buttons[8].pressed).toBe(false);
      f.press(8); f.tick(32);
      expect(f.cursor.readNativeGamepads()[1]?.buttons[8].pressed).toBe(false);
      f.press(8, false); f.tick(48);
      expect(f.cursor.readNativeGamepads()[1]?.buttons[8].pressed).toBe(true);
      expect(f.events).toHaveLength(0);
    } finally {f.cursor.dispose(); f.removeFilter();}
  });
  it("shares one filtered native snapshot across controllers without consuming a short host-button pulse twice", () => {
    const filter = new RuntimeGamepadFilter({activeGamepadIndex: 5, suppressInput: false});
    const f = setup(true, "mouse", filter);
    const second = {...f.pad, index: 5, buttons: f.pad.buttons.map(button => ({...button})), axes: [...f.pad.axes]};
    f.native().push(second);
    f.cursor.setInputPolicy({activeGamepadIndex: 5, suppressInput: false});
    f.cursor.setNativeOwned(true); f.tick(0);
    const filtering = vi.spyOn(filter, "filter");
    try {
      second.buttons[8] = {pressed: true, touched: true, value: 1}; f.tick(16);
      f.cursor.readNativeGamepads(); f.cursor.readNativeGamepads();
      expect(filtering).toHaveBeenCalledOnce();
      second.buttons[8] = {pressed: false, touched: false, value: 0}; f.tick(32);
      const firstRead = f.cursor.readNativeGamepads();
      const secondRead = f.cursor.readNativeGamepads();
      expect(firstRead.find(pad => pad?.index === 5)?.buttons[8].pressed).toBe(true);
      expect(secondRead.find(pad => pad?.index === 5)?.buttons[8].pressed).toBe(true);
      expect(filtering).toHaveBeenCalledTimes(2);
      f.cursor.setSuspended(true);
      expect(f.cursor.readNativeGamepads().find(pad => pad?.index === 5)?.buttons[8].pressed).toBe(false);
      expect(filtering).toHaveBeenCalledTimes(3);
      f.cursor.setSuspended(false); f.tick(48);
      expect(f.cursor.readNativeGamepads().find(pad => pad?.index === 5)?.buttons[8].pressed).toBe(false);
      expect(f.events).toHaveLength(0);
    } finally {f.cursor.dispose(); f.removeFilter();}
  });
  it("blocks native input during blur and suspension and waits for neutral after resuming", () => {
    const f = setup();
    try {
      f.cursor.setNativeOwned(true); f.tick(0); f.press(0); f.tick(16);
      expect(f.cursor.readNativeGamepads()[1]?.buttons[0].pressed).toBe(true);
      window.dispatchEvent(new Event("blur")); f.tick(32);
      expect(f.cursor.readNativeGamepads()[1]?.buttons[0].pressed).toBe(false);
      window.dispatchEvent(new Event("focus")); f.tick(48);
      expect(f.cursor.readNativeGamepads()[1]?.buttons[0].pressed).toBe(false);
      f.press(0, false); f.tick(64); f.press(0); f.tick(80);
      expect(f.cursor.readNativeGamepads()[1]?.buttons[0].pressed).toBe(true);
      f.cursor.setSuspended(true); f.tick(96);
      expect(f.cursor.readNativeGamepads()[1]?.buttons[0].pressed).toBe(false);
      f.cursor.setSuspended(false); f.tick(112);
      expect(f.cursor.readNativeGamepads()[1]?.buttons[0].pressed).toBe(false);
      f.press(0, false); f.tick(128); f.press(0); f.tick(144);
      expect(f.cursor.readNativeGamepads()[1]?.buttons[0].pressed).toBe(true);
      expect(f.events).toHaveLength(0);
    } finally {f.cursor.dispose();}
  });
  it("hands a controller to native input after neutral without duplicating an existing mouse press", () => {
    const f = setup(); f.tick(0); f.press(0); f.tick(16);
    try {
      f.cursor.setNativeOwned(true);
      expect(f.events.map(event => event.type)).toEqual(["mousemove", "mousedown", "mouseup"]);
      expect(navigator.getGamepads()[1]?.buttons[0].pressed).toBe(false);
      f.press(0, false); f.tick(32); f.press(0); f.tick(48);
      expect(navigator.getGamepads()[1]?.buttons[0].pressed).toBe(true);
      expect(f.events).toHaveLength(3);
      f.cursor.setNativeOwned(false); f.tick(64);
      expect(f.events).toHaveLength(3);
      f.press(0, false); f.tick(80); f.press(1); f.tick(96); f.press(1, false); f.tick(112);
      expect(f.events.filter(event => event.type === "contextmenu")).toHaveLength(1);
    } finally {f.cursor.dispose();}
  });
  it("keeps host suppression and the selected-controller policy while native input owns the pad", () => {
    const filter = new RuntimeGamepadFilter({activeGamepadIndex: 2, suppressInput: false});
    const f = setup(true, "mouse", filter);
    try {
      f.cursor.setNativeOwned(true); f.tick(0);
      f.press(0); f.tick(16);
      expect(f.cursor.readNativeGamepads()[1]?.buttons[0].pressed).toBe(true);
      filter.setPolicy({activeGamepadIndex: 2, suppressInput: true});
      f.cursor.setInputPolicy({activeGamepadIndex: 2, suppressInput: true}); f.tick(32);
      expect(f.cursor.readNativeGamepads()[1]?.buttons[0].pressed).toBe(false);
      expect(f.events).toHaveLength(0);
    } finally {f.cursor.dispose(); f.removeFilter();}
  });
  it.each(["mouse", "pointer"] as const)("synchronizes cached %s position before stationary clicks after physical pointer use", protocol => {
    const f = setup(true, protocol);
    let position = [0, 0];
    const clickedAt: number[][] = [];
    const prefix = protocol === "mouse" ? "mouse" : "pointer";
    f.canvas.addEventListener(`${prefix}move`, event => {
      const mouse = event as MouseEvent; position = [mouse.clientX, mouse.clientY];
    });
    for (const edge of ["down", "up"]) {
      f.canvas.addEventListener(`${prefix}${edge}`, () => clickedAt.push([...position]));
    }
    f.tick(0); f.press(0); f.tick(16);
    expect(clickedAt).toEqual([[500, 350]]);
    const EventType = protocol === "mouse" ? MouseEvent : PointerEvent;
    f.canvas.dispatchEvent(new EventType(`${prefix}move`, {clientX: 8, clientY: 950}));
    f.press(0, false); f.tick(32);
    expect(clickedAt).toEqual([[500, 350], [500, 350]]);
    f.cursor.dispose();
  });
  it("never advances the host's stateful chord filter while polling cursor input", () => {
    const filter = new RuntimeGamepadFilter({activeGamepadIndex: 2, suppressInput: false});
    const filtering = vi.spyOn(filter, "filter");
    const f = setup(true, "mouse", filter);
    f.tick(0); f.press(8); f.tick(16); f.press(8, false); f.tick(32);
    expect(filtering).not.toHaveBeenCalled();
    navigator.getGamepads();
    expect(filtering).toHaveBeenCalledOnce();
    f.cursor.dispose(); f.removeFilter();
    expect(navigator.getGamepads).toBe(f.native);
  });
  it("delivers pointer events and enter/leave without duplicating mouse down for pointer adapters", () => {
    const f = setup(true, "pointer");
    const events: string[] = [];
    for (const name of ["pointerenter", "pointerleave", "pointerdown", "pointerup"]) {
      f.canvas.addEventListener(name, () => events.push(name));
    }
    f.tick(0); f.press(0); f.tick(16); f.cursor.setSuspended(true);
    expect(events).toEqual(["pointerenter", "pointerdown", "pointerup", "pointerleave"]);
    expect(f.events.filter(event => event.type === "mousedown")).toHaveLength(0);
    f.cursor.dispose();
  });
  it("owns only mapped controls, preserves menu chords and other controllers, and carries drag button state", () => {
    const f = setup();
    f.tick(0); f.press(0); f.tick(16);
    f.pad.axes[0] = 1; f.press(8); f.press(9); f.tick(32);
    const game = navigator.getGamepads()[1]!;
    expect(game.axes[0]).toBe(0);
    expect(game.buttons[0].pressed).toBe(false);
    expect(game.buttons[8].pressed && game.buttons[9].pressed).toBe(true);
    expect(f.events.filter(event => event.type === "mousemove").at(-1)?.buttons).toBe(1);
    expect(f.events.at(-1)?.clientX).toBeGreaterThan(500);
    f.press(0, false); f.tick(48);
    expect(f.events.filter(event => event.type === "mouseup")).toHaveLength(1);
    expect(f.events.filter(event => event.type === "click")).toHaveLength(0);
    f.cursor.dispose();
    expect(navigator.getGamepads).toBe(f.native);
  });

  it("disabling releases without clicking and gates held controls before returning to native mapping", () => {
    const f = setup(); f.tick(0); f.press(0); f.tick(16);
    f.cursor.setEnabled(false);
    expect(f.events.map(event => event.type)).toEqual(["mousemove", "mousedown", "mouseup"]);
    expect(navigator.getGamepads()[1]?.buttons[0].pressed).toBe(false);
    expect(document.querySelector<HTMLElement>("[data-gamepad-cursor]")?.hidden).toBe(true);
    f.press(0, false); f.tick(32); f.press(0); f.tick(48);
    expect(navigator.getGamepads()[1]?.buttons[0].pressed).toBe(true);
    expect(f.events).toHaveLength(3); f.cursor.dispose();
  });

  it("suspension, input suppression and disconnect release without activation, then require neutral input", () => {
    const f = setup(); f.tick(0); f.press(0); f.tick(16);
    f.cursor.setInputPolicy({activeGamepadIndex: 2, suppressInput: true});
    f.tick(32);
    f.cursor.setInputPolicy({activeGamepadIndex: 2, suppressInput: false});
    f.tick(48);
    expect(f.events.map(event => event.type)).toEqual(["mousemove", "mousedown", "mouseup"]);
    f.press(0, false); f.tick(64); f.press(1); f.tick(80);
    f.cursor.setSuspended(true); f.cursor.setSuspended(false); f.tick(96);
    expect(f.events.filter(event => event.type === "contextmenu")).toHaveLength(0);
    f.press(1, false); f.tick(112); f.press(0); f.tick(128); f.disconnect(); f.tick(144);
    expect(f.events.filter(event => event.type === "mouseup")).toHaveLength(3);
    f.cursor.dispose();
  });

  it("uses the claimed controller and waits for neutral when enabled while a button is held", () => {
    const f = setup(false); f.press(0); f.cursor.setEnabled(true); f.tick(0);
    expect(f.events).toHaveLength(0);
    f.press(0, false); f.tick(16); f.press(0); f.tick(32); f.press(0, false); f.tick(48);
    expect(f.events.map(event => event.type)).toEqual(["mousemove", "mousedown", "mousemove", "mouseup", "click"]);
    f.cursor.setInputPolicy({activeGamepadIndex: 7, suppressInput: false});
    f.press(0); f.tick(64);
    expect(f.events).toHaveLength(5);
    expect(navigator.getGamepads()[1]?.buttons[0].pressed).toBe(true);
    f.cursor.dispose();
  });
});
