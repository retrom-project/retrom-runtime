// Mounting or resuming from Host chrome returns keyboard ownership to the runtime surface.
// Isolated web projects expose a WindowProxy instead of a readable canvas.
export function focusRuntimeInput(target: HTMLElement | null, runtimeWindow: Window | null) {
  runtimeWindow?.focus();
  if (!target) {return;}
  if (target.tabIndex < 0) {target.tabIndex = 0;}
  target.focus({preventScroll: true});
}
