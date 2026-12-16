export type AzaharSwkbdRequest = {
  hint?: string;
  maxLength?: number;
  buttonConfig?: number;
  acceptMode?: number;
  multiline?: boolean;
  password?: boolean;
  maxDigits?: number;
  filterMask?: number;
  buttonText?: readonly string[];
};

export type LegacyInputTextRequest = {
  hint?: string;
  maxLength?: number;
  password?: boolean;
};

type SwkbdModule = {
  cwrap?: (name: string, returnType: "number", argTypes: readonly ["string", "number"]) =>
    (text: string, button: number) => number;
  retromWhenAsyncifyDone?: () => Promise<unknown>;
  retromOpenSoftwareKeyboard?: (request: AzaharSwkbdRequest) => void;
  retromShowSoftwareKeyboardError?: (message: string) => void;
  retromCloseSoftwareKeyboard?: () => void;
  getInputText?: (request: LegacyInputTextRequest) => Promise<string | null>;
};

type RuntimeConfig = SwkbdModule & Record<string, unknown>;
type RuntimeFactory = (config: RuntimeConfig) => Promise<SwkbdModule>;
type DialogWindow = Window & {EJS_Runtime?: RuntimeFactory};
type DialogKind = "alert" | "confirm" | "prompt";

type DialogButtonSpec = {
  index: number;
  label: string;
  primary: boolean;
  cancel: boolean;
};

type DialogSession = {
  mode: "nonblocking" | "asyncify";
  cancel: () => void;
  setError: (message: string) => void;
};

export type EmulatorJsTextInputController = {
  isOpen(): boolean;
  isAsyncifySuspended(): boolean;
  dismissForExit(): Promise<void>;
  cleanup(): void;
};

export type TextInputDialogOptions = {
  onOpenChange?: (open: boolean) => void;
  onBlockedNativeDialog?: (kind: DialogKind) => void;
  onAsyncifyResolved?: () => void;
};

const overlayCss = [
  "position:fixed", "inset:0", "z-index:9999", "display:flex", "align-items:center", "justify-content:center",
  "padding:68px 16px 16px", "box-sizing:border-box",
  "background:radial-gradient(circle at 50% 42%,rgba(18,25,46,0.72),rgba(4,7,15,0.86))",
  "backdrop-filter:blur(8px)",
  "font-family:ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI','Noto Sans CJK SC',sans-serif",
  "color:#edf0f7",
].join(";");

const cardCss = [
  "width:min(440px,100%)", "max-height:calc(100vh - 88px)", "display:flex", "flex-direction:column", "gap:12px",
  "padding:18px 20px", "box-sizing:border-box", "border-radius:12px",
  "background:linear-gradient(160deg,rgba(24,31,50,0.98),rgba(13,18,30,0.99))",
  "border:1px solid rgba(255,255,255,0.14)",
  "box-shadow:inset 0 1px 0 rgba(255,255,255,0.1),0 24px 64px rgba(0,0,0,0.68)",
].join(";");

const titleCss = "margin:0;font-size:15px;font-weight:600;line-height:1.4;color:#f4f6fc;word-break:break-word;";
const inputCss = [
  "width:100%", "box-sizing:border-box", "padding:10px 12px", "border-radius:8px",
  "border:1px solid rgba(154,166,191,0.38)", "background:#0e1320", "color:#f4f6fc",
  "font-size:15px", "line-height:1.45", "outline:none", "font-family:inherit",
].join(";");
const metaRowCss = "display:flex;justify-content:space-between;align-items:center;gap:8px;min-height:18px;font-size:12px;";
const errorCss = "color:#fca5a5;flex:1;line-height:1.35;word-break:break-word;";
const counterCss = "color:#9aa6bf;white-space:nowrap;font-variant-numeric:tabular-nums;";
const actionsCss = "display:flex;justify-content:flex-end;align-items:center;gap:10px;flex-wrap:wrap;margin-top:2px;";
const primaryBtnCss = [
  "min-width:84px", "padding:8px 16px", "border-radius:8px", "border:1px solid #8a75eb",
  "background:#7861df", "color:#ffffff", "font-size:14px", "font-weight:600", "cursor:pointer",
].join(";");
const secondaryBtnCss = [
  "min-width:84px", "padding:8px 16px", "border-radius:8px", "border:1px solid rgba(154,166,191,0.34)",
  "background:rgba(255,255,255,0.06)", "color:#e2e8f5", "font-size:14px", "font-weight:500", "cursor:pointer",
].join(";");

function validationMessage(code: number, maxLength: number): string {
  switch (code) {
    case 2: return "数字个数超出游戏限制";
    case 3: return "不能包含 @ 符号";
    case 4: return "不能包含 % 符号";
    case 5: return "不能包含 \\ 符号";
    case 8: return maxLength > 0 ? `需要输入恰好 ${maxLength} 个字符` : "输入长度不符合要求";
    case 9: return maxLength > 0 ? `最多只能输入 ${maxLength} 个字符` : "输入内容过长";
    case 10: return "输入不能全为空白字符";
    case 11: return "输入不能为空";
    default: return "输入内容不符合游戏要求，请重新输入";
  }
}

function normalizeTitle(hint: string | undefined): string {
  const trimmed = typeof hint === "string" ? hint.trim() : "";
  if (!trimmed || /^enter text:?$/iu.test(trimmed)) {return "请输入文本";}
  return trimmed;
}

function normalizeLimit(maxLength: number | undefined): number {
  return typeof maxLength === "number" && Number.isFinite(maxLength) && maxLength > 0
    ? Math.floor(maxLength) : 0;
}

function buttonsForConfig(buttonConfig: number | undefined, labels: readonly string[] | undefined): DialogButtonSpec[] {
  const label = (index: number, fallback: string) => {
    const raw = labels?.[index];
    return typeof raw === "string" && raw.trim() ? raw.trim() : fallback;
  };
  if (buttonConfig === 1) {
    return [
      {index: 0, label: label(0, "取消"), primary: false, cancel: true},
      {index: 1, label: label(1, "确定"), primary: true, cancel: false},
    ];
  }
  if (buttonConfig === 2) {
    return [
      {index: 0, label: label(0, "取消"), primary: false, cancel: true},
      {index: 1, label: label(1, "其他"), primary: false, cancel: false},
      {index: 2, label: label(2, "确定"), primary: true, cancel: false},
    ];
  }
  // ButtonConfig::Single (0) and ButtonConfig::None (3) have no Cancel button on 3DS hardware.
  return [{index: 0, label: label(0, "确定"), primary: true, cancel: false}];
}

function blockNativeDialogs(target: Window, onBlocked?: (kind: DialogKind) => void) {
  const kinds: readonly DialogKind[] = ["alert", "confirm", "prompt"];
  const originals = kinds.map(kind => [kind, Object.getOwnPropertyDescriptor(target, kind)] as const);
  const define = (kind: DialogKind, value: (...args: unknown[]) => unknown) => {
    try {Object.defineProperty(target, kind, {configurable: true, writable: true, value});}
    catch { /* Ignore non-configurable test stubs. */ }
  };
  define("alert", () => {onBlocked?.("alert");});
  define("confirm", () => {onBlocked?.("confirm"); return false;});
  define("prompt", () => {onBlocked?.("prompt"); return null;});
  return () => {
    for (const [kind, descriptor] of originals) {
      try {
        if (descriptor) {Object.defineProperty(target, kind, descriptor);}
        else {Reflect.deleteProperty(target, kind);}
      } catch { /* Ignore teardown race on closed iframe. */ }
    }
  };
}

/**
 * Provides an in-frame self-drawn text input dialog for EmulatorJS cores (e.g. Azahar
 * 3DS SoftwareKeyboard) and blocks native window.prompt/alert/confirm dialogs so
 * browser modals can never appear or block Retrom's HUD exit controls.
 */
export function installEmulatorJsTextInputDialog(
  runtimeWindow: Window,
  options: TextInputDialogOptions = {},
): EmulatorJsTextInputController {
  const target = runtimeWindow as DialogWindow;
  const restoreNativeDialogs = blockNativeDialogs(target, options.onBlockedNativeDialog);
  const previousRuntime = Object.getOwnPropertyDescriptor(target, "EJS_Runtime");
  let active = true;
  let moduleRef: SwkbdModule | null = null;
  let currentSession: DialogSession | null = null;
  let asyncifySuspended = false;
  let pendingErrorText = "";
  let overlayEl: HTMLDivElement | null = null;

  const setOpenClass = (open: boolean) => {
    target.document?.documentElement?.classList.toggle("retrom-text-input-open", open);
  };

  const restoreCanvasFocus = () => {
    const canvas = target.document?.querySelector<HTMLElement>("canvas");
    if (canvas?.isConnected) {try {canvas.focus();} catch { /* ignore */ }}
  };

  const unmountOverlay = (restoreFocus: boolean) => {
    const wasOpen = currentSession !== null || overlayEl !== null;
    currentSession = null;
    overlayEl?.remove();
    overlayEl = null;
    setOpenClass(false);
    if (wasOpen) {options.onOpenChange?.(false);}
    if (restoreFocus && active) {restoreCanvasFocus();}
  };

  const renderModal = (spec: {
    mode: "nonblocking" | "asyncify";
    title: string;
    maxLength: number;
    multiline: boolean;
    password: boolean;
    buttons: readonly DialogButtonSpec[];
    initialError: string;
    onAction: (button: DialogButtonSpec, value: string, setError: (message: string) => void) => void;
    onAbort: () => void;
  }) => {
    unmountOverlay(false);
    const doc = target.document;
    if (!doc?.body || !active) {spec.onAbort(); return;}

    const overlay = doc.createElement("div");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.dataset.retromTextInputDialog = "true";
    overlay.style.cssText = overlayCss;

    const card = doc.createElement("div");
    card.style.cssText = cardCss;

    const titleEl = doc.createElement("h2");
    titleEl.id = "retrom-swkbd-title";
    titleEl.textContent = spec.title;
    titleEl.style.cssText = titleCss;
    overlay.setAttribute("aria-labelledby", titleEl.id);

    const field = spec.multiline ? doc.createElement("textarea") : doc.createElement("input");
    if (field.tagName === "TEXTAREA") {
      (field as HTMLTextAreaElement).rows = 3;
      field.style.cssText = `${inputCss};resize:vertical;min-height:76px;`;
    } else {
      (field as HTMLInputElement).type = spec.password ? "password" : "text";
      field.style.cssText = inputCss;
    }
    field.autocomplete = "off";
    field.spellcheck = false;
    if (spec.maxLength > 0) {field.maxLength = spec.maxLength;}
    field.placeholder = spec.title;

    const metaRow = doc.createElement("div");
    metaRow.style.cssText = metaRowCss;
    const errorEl = doc.createElement("div");
    errorEl.setAttribute("role", "alert");
    errorEl.style.cssText = errorCss;
    errorEl.textContent = spec.initialError;
    const counterEl = doc.createElement("div");
    counterEl.style.cssText = counterCss;
    const updateCounter = () => {
      counterEl.textContent = spec.maxLength > 0 ? `${field.value.length}/${spec.maxLength}` : "";
    };
    updateCounter();
    metaRow.append(errorEl, counterEl);

    const setError = (message: string) => {errorEl.textContent = message;};
    const primaryButton = spec.buttons.find(btn => btn.primary) ?? spec.buttons[spec.buttons.length - 1];
    const cancelButton = spec.buttons.find(btn => btn.cancel) ?? null;

    const actions = doc.createElement("div");
    actions.style.cssText = actionsCss;
    for (const btnSpec of spec.buttons) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.textContent = btnSpec.label;
      btn.dataset.retromDialogButton = String(btnSpec.index);
      btn.style.cssText = btnSpec.primary ? primaryBtnCss : secondaryBtnCss;
      btn.addEventListener("click", () => {spec.onAction(btnSpec, field.value, setError);});
      actions.append(btn);
    }

    field.addEventListener("input", () => {
      updateCounter();
      if (errorEl.textContent) {errorEl.textContent = "";}
    });

    const stopKeyLeak = (event: KeyboardEvent) => {
      event.stopPropagation();
      if (event.type !== "keydown" || event.isComposing || event.keyCode === 229) {return;}
      const targetEl = event.target as {tagName?: string} | null;
      if (event.key === "Enter" && targetEl?.tagName !== "BUTTON" &&
        (!spec.multiline || event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        if (primaryButton) {spec.onAction(primaryButton, field.value, setError);}
      } else if (event.key === "Escape" && cancelButton) {
        event.preventDefault();
        spec.onAction(cancelButton, "", setError);
      }
    };
    overlay.addEventListener("keydown", stopKeyLeak);
    overlay.addEventListener("keyup", stopKeyLeak);
    overlay.addEventListener("keypress", stopKeyLeak);

    card.append(titleEl, field, metaRow, actions);
    overlay.append(card);
    doc.body.append(overlay);
    overlayEl = overlay;
    currentSession = {mode: spec.mode, cancel: spec.onAbort, setError};
    setOpenClass(true);
    options.onOpenChange?.(true);
    try {field.focus();} catch { /* ignore */ }
  };

  const openNonBlocking = (request: AzaharSwkbdRequest) => {
    if (!active) {return;}
    const maxLength = normalizeLimit(request.maxLength);
    const buttons = buttonsForConfig(request.buttonConfig, request.buttonText);
    const initialError = pendingErrorText;
    pendingErrorText = "";
    renderModal({
      mode: "nonblocking",
      title: normalizeTitle(request.hint),
      maxLength,
      multiline: Boolean(request.multiline),
      password: Boolean(request.password),
      buttons,
      initialError,
      onAction(button, value, setError) {
        const submit = moduleRef?.cwrap?.("retrom_swkbd_submit", "number", ["string", "number"]);
        if (typeof submit !== "function") {
          unmountOverlay(true);
          return;
        }
        const text = button.cancel ? "" : value;
        const code = submit(text, button.index);
        if (code === 0 || code < 0) {
          unmountOverlay(true);
        } else {
          setError(validationMessage(code, maxLength));
        }
      },
      onAbort() {
        unmountOverlay(false);
      },
    });
  };

  const openAsyncifyFallback = (request: LegacyInputTextRequest): Promise<string | null> => {
    if (!active) {return Promise.resolve(null);}
    const maxLength = normalizeLimit(request.maxLength);
    const buttons = buttonsForConfig(1, undefined);
    asyncifySuspended = true;
    return new Promise<string | null>(resolve => {
      let settled = false;
      const finish = (result: string | null, restoreFocus: boolean) => {
        if (settled) {return;}
        settled = true;
        unmountOverlay(restoreFocus);
        resolve(result);
        const done = moduleRef?.retromWhenAsyncifyDone?.();
        void Promise.resolve(done).catch(() => undefined).finally(() => {
          asyncifySuspended = false;
          if (active) {options.onAsyncifyResolved?.();}
        });
      };
      renderModal({
        mode: "asyncify",
        title: normalizeTitle(request.hint),
        maxLength,
        multiline: false,
        password: Boolean(request.password),
        buttons,
        initialError: "",
        onAction(button, value) {finish(button.cancel ? null : value, true);},
        onAbort() {finish(null, false);},
      });
    });
  };

  const attachHooks = (container: SwkbdModule) => {
    container.retromOpenSoftwareKeyboard = openNonBlocking;
    container.retromShowSoftwareKeyboardError = (message: string) => {
      const trimmed = typeof message === "string" ? message.trim() : "";
      if (!trimmed) {return;}
      if (currentSession) {currentSession.setError(trimmed);}
      else {pendingErrorText = trimmed;}
    };
    container.retromCloseSoftwareKeyboard = () => {
      if (currentSession?.mode === "nonblocking") {unmountOverlay(true);}
      pendingErrorText = "";
    };
    container.getInputText = openAsyncifyFallback;
  };

  const wrapFactory = (factory: RuntimeFactory | undefined): RuntimeFactory | undefined => factory &&
    async function (this: unknown, config: RuntimeConfig) {
      if (active && config && typeof config === "object") {attachHooks(config);}
      const result = await factory.call(this, config);
      if (active && result && typeof result === "object") {
        moduleRef = result;
        attachHooks(result);
      }
      return result;
    };

  let currentFactory = wrapFactory(target.EJS_Runtime);
  Object.defineProperty(target, "EJS_Runtime", {
    configurable: true,
    enumerable: previousRuntime?.enumerable ?? true,
    get: () => currentFactory,
    set: (factory: RuntimeFactory | undefined) => {
      previousRuntime?.set?.call(target, factory);
      currentFactory = wrapFactory(previousRuntime?.get ? previousRuntime.get.call(target) : factory);
    },
  });

  return {
    isOpen: () => currentSession !== null,
    isAsyncifySuspended: () => asyncifySuspended,
    async dismissForExit() {
      const wasAsyncify = asyncifySuspended;
      currentSession?.cancel();
      unmountOverlay(false);
      pendingErrorText = "";
      if (!wasAsyncify) {return;}
      const wait = moduleRef?.retromWhenAsyncifyDone?.();
      if (!wait) {asyncifySuspended = false; return;}
      let timer: number | undefined;
      try {
        await Promise.race([
          Promise.resolve(wait).catch(() => undefined),
          new Promise<void>(resolve => {timer = target.setTimeout(resolve, 500);}),
        ]);
      } finally {
        if (timer !== undefined) {target.clearTimeout(timer);}
        asyncifySuspended = false;
      }
    },
    cleanup() {
      active = false;
      currentSession?.cancel();
      unmountOverlay(false);
      pendingErrorText = "";
      moduleRef = null;
      asyncifySuspended = false;
      if (previousRuntime) {Object.defineProperty(target, "EJS_Runtime", previousRuntime);}
      else {Reflect.deleteProperty(target, "EJS_Runtime");}
      restoreNativeDialogs();
    },
  };
}
