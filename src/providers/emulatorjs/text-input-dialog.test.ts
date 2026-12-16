import {afterEach, describe, expect, it, vi} from "vitest";
import {installEmulatorJsTextInputDialog} from "./text-input-dialog.js";

function createFrame() {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const win = frame.contentWindow as Window & typeof globalThis;
  const canvas = win.document.createElement("canvas");
  canvas.tabIndex = 0;
  const root = win.document.createElement("div");
  root.id = "retrom-emulator";
  root.append(canvas);
  win.document.body.append(root);
  return {frame, win, canvas, root};
}

const frames: HTMLIFrameElement[] = [];
afterEach(() => {
  while (frames.length) {frames.pop()?.remove();}
});

describe("EmulatorJS self-drawn text input dialog", () => {
  it("blocks native window.prompt/alert/confirm inside the game frame and restores them on cleanup", () => {
    const {frame, win} = createFrame();
    frames.push(frame);
    const origPrompt = vi.fn(() => "native");
    const origAlert = vi.fn();
    const origConfirm = vi.fn(() => true);
    Object.defineProperty(win, "prompt", {configurable: true, writable: true, value: origPrompt});
    Object.defineProperty(win, "alert", {configurable: true, writable: true, value: origAlert});
    Object.defineProperty(win, "confirm", {configurable: true, writable: true, value: origConfirm});

    const blocked: string[] = [];
    const controller = installEmulatorJsTextInputDialog(win, {onBlockedNativeDialog: kind => blocked.push(kind)});
    try {
      expect(win.prompt("name?")).toBeNull();
      expect(win.confirm("sure?")).toBe(false);
      expect(win.alert("hi")).toBeUndefined();
      expect(blocked).toEqual(["prompt", "confirm", "alert"]);
      expect(origPrompt).not.toHaveBeenCalled();
      expect(origAlert).not.toHaveBeenCalled();
      expect(origConfirm).not.toHaveBeenCalled();
    } finally {
      controller.cleanup();
    }
    expect(win.prompt).toBe(origPrompt);
    expect(win.alert).toBe(origAlert);
    expect(win.confirm).toBe(origConfirm);
  });

  it("handles non-blocking 3DS SoftwareKeyboard (Single button, live validation, IME-safe Enter, and keyboard isolation)", async () => {
    const {frame, win, root} = createFrame();
    frames.push(frame);
    const parentKeys: string[] = [];
    const windowKeys: string[] = [];
    root.addEventListener("keydown", e => parentKeys.push(e.key));
    win.addEventListener("keydown", e => windowKeys.push(e.key));

    const submitSpy = vi.fn((text: string, button: number) => {
      if (!text.trim()) {return 11;} // EmptyInputNotAllowed
      return button === 0 ? 0 : 1;
    });
    const openStates: boolean[] = [];
    const controller = installEmulatorJsTextInputDialog(win, {onOpenChange: open => openStates.push(open)});
    const runtimeFactory = vi.fn(async (config: Record<string, unknown>) => ({
      ...config,
      cwrap: () => submitSpy,
    }));
    Reflect.set(win, "EJS_Runtime", runtimeFactory);

    try {
      const mod = await (Reflect.get(win, "EJS_Runtime") as (c: Record<string, unknown>) => Promise<Record<string, unknown>>)({});
      const openSwkbd = mod.retromOpenSoftwareKeyboard as (req: Record<string, unknown>) => void;
      openSwkbd({
        hint: "请输入角色名",
        maxLength: 8,
        buttonConfig: 0, // Single (OK only — no Cancel button)
        acceptMode: 2,
        multiline: false,
        password: false,
        buttonText: ["", "", ""],
      });

      expect(controller.isOpen()).toBe(true);
      expect(controller.isAsyncifySuspended()).toBe(false);
      expect(openStates).toEqual([true]);
      expect(win.document.documentElement.classList.contains("retrom-text-input-open")).toBe(true);

      const dialog = win.document.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]')!;
      expect(dialog).not.toBeNull();
      expect(dialog.textContent).toContain("请输入角色名");
      const buttons = dialog.querySelectorAll("button");
      expect(buttons).toHaveLength(1);
      expect(buttons[0].textContent).toBe("确定");

      const input = dialog.querySelector<HTMLInputElement>("input")!;
      expect(input.maxLength).toBe(8);
      expect(input.type).toBe("text");

      // Submitting empty text keeps the dialog open with inline Chinese validation error (no soft-lock).
      buttons[0].click();
      expect(submitSpy).toHaveBeenCalledWith("", 0);
      expect(controller.isOpen()).toBe(true);
      expect(dialog.querySelector('[role="alert"]')?.textContent).toContain("输入不能为空");

      // Typing & IME Enter do NOT leak to EmulatorJS or submit prematurely.
      input.value = "テリー";
      input.dispatchEvent(new win.Event("input", {bubbles: true}));
      expect(dialog.textContent).toContain("3/8");
      expect(dialog.querySelector('[role="alert"]')?.textContent).toBe("");

      input.dispatchEvent(new win.KeyboardEvent("keydown", {key: "a", bubbles: true}));
      input.dispatchEvent(new win.KeyboardEvent("keydown", {key: "Enter", isComposing: true, bubbles: true}));
      expect(parentKeys).toEqual([]);
      expect(windowKeys).toEqual([]);
      expect(controller.isOpen()).toBe(true);

      // Non-composing Enter submits cleanly and closes dialog.
      input.dispatchEvent(new win.KeyboardEvent("keydown", {key: "Enter", isComposing: false, bubbles: true}));
      expect(submitSpy).toHaveBeenLastCalledWith("テリー", 0);
      expect(controller.isOpen()).toBe(false);
      expect(openStates).toEqual([true, false]);
      expect(win.document.querySelector('[data-retrom-text-input-dialog]')).toBeNull();
      expect(win.document.documentElement.classList.contains("retrom-text-input-open")).toBe(false);
    } finally {
      controller.cleanup();
    }
  });

  it("supports Dual/Triple buttons, password/multiline inputs, ShowError callback, and instant non-blocking dismissForExit", async () => {
    const {frame, win} = createFrame();
    frames.push(frame);
    const submitSpy = vi.fn(() => 0);
    const controller = installEmulatorJsTextInputDialog(win);
    Reflect.set(win, "EJS_Runtime", async (config: Record<string, unknown>) => ({...config, cwrap: () => submitSpy}));

    try {
      const mod = await (Reflect.get(win, "EJS_Runtime") as (c: Record<string, unknown>) => Promise<Record<string, unknown>>)({});
      const openSwkbd = mod.retromOpenSoftwareKeyboard as (req: Record<string, unknown>) => void;
      const showErr = mod.retromShowSoftwareKeyboardError as (msg: string) => void;

      showErr("名字包含禁用词");
      openSwkbd({hint: "Enter text:", maxLength: 12, buttonConfig: 1, password: true, buttonText: ["返回", "确认"]});
      const dialog = win.document.querySelector<HTMLElement>('[data-retrom-text-input-dialog]')!;
      expect(dialog.querySelector("h2")?.textContent).toBe("请输入文本");
      expect(dialog.querySelector('[role="alert"]')?.textContent).toBe("名字包含禁用词");
      expect(dialog.querySelector<HTMLInputElement>("input")?.type).toBe("password");
      const btns = [...dialog.querySelectorAll("button")].map(b => b.textContent);
      expect(btns).toEqual(["返回", "确认"]);

      // Clicking Cancel submits button 0 with empty text.
      dialog.querySelectorAll("button")[0].click();
      expect(submitSpy).toHaveBeenCalledWith("", 0);
      expect(controller.isOpen()).toBe(false);

      // Re-open multiline Triple dialog, then immediately exit via HUD without hanging.
      openSwkbd({hint: "备注", maxLength: 64, buttonConfig: 2, multiline: true});
      expect(win.document.querySelector("textarea")).not.toBeNull();
      expect(win.document.querySelectorAll('[data-retrom-text-input-dialog] button')).toHaveLength(3);
      await controller.dismissForExit();
      expect(controller.isOpen()).toBe(false);
      expect(win.document.querySelector('[data-retrom-text-input-dialog]')).toBeNull();
    } finally {
      controller.cleanup();
    }
  });

  it("provides an Asyncify-safe Module.getInputText fallback that resolves with null and drains retromWhenAsyncifyDone on exit", async () => {
    const {frame, win} = createFrame();
    frames.push(frame);
    let resolveAsyncify!: () => void;
    const asyncifyDone = new Promise<void>(resolve => {resolveAsyncify = resolve;});
    const onAsyncifyResolved = vi.fn();
    const controller = installEmulatorJsTextInputDialog(win, {onAsyncifyResolved});
    Reflect.set(win, "EJS_Runtime", async (config: Record<string, unknown>) => ({
      ...config,
      retromWhenAsyncifyDone: () => asyncifyDone,
    }));

    try {
      const mod = await (Reflect.get(win, "EJS_Runtime") as (c: Record<string, unknown>) => Promise<Record<string, unknown>>)({});
      const getInputText = mod.getInputText as (req: {hint?: string; maxLength?: number}) => Promise<string | null>;

      const pending = getInputText({hint: "Player Name", maxLength: 10});
      expect(controller.isOpen()).toBe(true);
      expect(controller.isAsyncifySuspended()).toBe(true);

      // Dismiss for HUD Exit: resolves pending getInputText with null and awaits retromWhenAsyncifyDone cleanly.
      const exitPromise = controller.dismissForExit();
      expect(await pending).toBeNull();
      expect(controller.isOpen()).toBe(false);
      resolveAsyncify();
      await exitPromise;
      expect(controller.isAsyncifySuspended()).toBe(false);
      expect(onAsyncifyResolved).toHaveBeenCalledTimes(1);
    } finally {
      controller.cleanup();
    }
  });
});
