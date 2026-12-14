import {afterEach, describe, expect, it, vi} from "vitest";
import {focusRuntimeInput} from "./input-focus.js";

afterEach(() => {document.body.replaceChildren(); vi.restoreAllMocks();});

describe("runtime input focus", () => {
  it("focuses both the runtime window and real child-document canvas without relying on cross-realm instanceof", () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const child = frame.contentDocument!;
    const windowFocus = vi.spyOn(frame.contentWindow!, "focus");
    const canvas = child.createElement("canvas");
    child.body.append(canvas);
    focusRuntimeInput(canvas, frame.contentWindow);
    expect(windowFocus).toHaveBeenCalledOnce();
    expect(canvas.tabIndex).toBe(0);
    expect(child.activeElement).toBe(canvas);
  });

  it("can focus an EmulatorJS .ejs_parent container that starts with tabindex=-1", () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const child = frame.contentDocument!;
    const windowFocus = vi.spyOn(frame.contentWindow!, "focus");
    const parent = child.createElement("div");
    parent.className = "ejs_parent";
    parent.setAttribute("tabindex", "-1");
    child.body.append(parent);
    focusRuntimeInput(parent, frame.contentWindow);
    expect(windowFocus).toHaveBeenCalledOnce();
    expect(child.activeElement).toBe(parent);
  });

  it("can focus a window-only runtime without reading its isolated document", () => {
    const focus = vi.fn();
    const isolated = {focus, get document() {throw new Error("cross origin");}} as unknown as Window;
    focusRuntimeInput(null, isolated);
    expect(focus).toHaveBeenCalledOnce();
    expect(() => focusRuntimeInput(null, null)).not.toThrow();
  });
});
