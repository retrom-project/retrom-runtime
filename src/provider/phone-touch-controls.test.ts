// @vitest-environment jsdom
import {afterEach, describe, expect, it, vi} from "vitest";
import {installPhoneTouchControls} from "./phone-touch-controls.js";

afterEach(() => {
  document.body.replaceChildren();
  document.head.replaceChildren();
  vi.restoreAllMocks();
});

function coarseWindow() {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({matches: true}),
  });
  return window;
}

describe("installPhoneTouchControls host touch gamepad integration", () => {
  it("exposes a RuntimeTouchGamepadV1 control that toggles layout visibility and releases active keys", async () => {
    const realm = coarseWindow();
    const target = document.createElement("div");
    document.body.append(target);
    const events: Array<[string, string[]]> = [];
    const controls = installPhoneTouchControls(
      target,
      realm,
      (source, actions) => events.push([source, [...actions]]),
      () => undefined,
      {enabled: false},
    );
    expect(controls).not.toBeNull();
    const root = target.querySelector(".j2me-touch-layout")!;
    expect(controls!.control.getState()).toEqual({enabled: false});
    expect(root.classList.contains("is-hidden")).toBe(true);

    controls!.setEnabled(true);
    await controls!.control.setEnabled(true);
    expect(controls!.control.getState()).toEqual({enabled: true});
    expect(root.classList.contains("is-hidden")).toBe(false);

    const fireBtn = root.querySelector<HTMLButtonElement>('[data-j2me-action="FIRE"]')!;
    expect(fireBtn.disabled).toBe(false);
    fireBtn.dispatchEvent(new MouseEvent("pointerdown", {bubbles: true, button: 0}));
    expect(events.at(-1)?.[1]).toEqual(["FIRE"]);

    // Toggling off hides the keypad and releases the held key.
    await controls!.control.setEnabled(false);
    expect(controls!.control.getState()).toEqual({enabled: false});
    expect(root.classList.contains("is-hidden")).toBe(true);
    expect(fireBtn.disabled).toBe(true);
    expect(events.at(-1)?.[1]).toEqual([]);

    controls!.dispose();
    expect(target.querySelector(".j2me-touch-layout")).toBeNull();
  });
});
