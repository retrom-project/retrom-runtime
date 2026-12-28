/** Shared capture-phase keyboard listener binding with editable-element guard. */
export type KeyboardCaptureHandlers = {
  onKeyDown: (event: KeyboardEvent) => void;
  onKeyUp: (event: KeyboardEvent) => void;
  onRelease: () => void;
};

export function isEditableKeyboardEvent(event: KeyboardEvent): boolean {
  return event.composedPath().some((target) => {
    const element = target as Element;
    return typeof element.matches === "function" && (element.matches("input,select,textarea") ||
      element.closest('[contenteditable]:not([contenteditable="false"])') !== null);
  });
}

export function bindKeyboardCapture(runtimeWindow: Window, handlers: KeyboardCaptureHandlers): () => void {
  const onVisibilityChange = () => {
    if (runtimeWindow.document.hidden) {handlers.onRelease();}
  };
  runtimeWindow.addEventListener("keydown", handlers.onKeyDown, true);
  runtimeWindow.addEventListener("keyup", handlers.onKeyUp, true);
  runtimeWindow.addEventListener("blur", handlers.onRelease);
  runtimeWindow.document.addEventListener("visibilitychange", onVisibilityChange);
  return () => {
    runtimeWindow.removeEventListener("keydown", handlers.onKeyDown, true);
    runtimeWindow.removeEventListener("keyup", handlers.onKeyUp, true);
    runtimeWindow.removeEventListener("blur", handlers.onRelease);
    runtimeWindow.document.removeEventListener("visibilitychange", onVisibilityChange);
  };
}
