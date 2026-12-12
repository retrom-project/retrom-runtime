import type {VmrpInputAction} from "./input.js";

const keypadItems: readonly (readonly [VmrpInputAction, string])[] = [
  ["SOFT_LEFT", "左软键"], ["FIRE", "确认"], ["SOFT_RIGHT", "右软键"],
  ["DIGIT_1", "1"], ["DIGIT_2", "2"], ["DIGIT_3", "3"],
  ["DIGIT_4", "4"], ["DIGIT_5", "5"], ["DIGIT_6", "6"],
  ["DIGIT_7", "7"], ["DIGIT_8", "8"], ["DIGIT_9", "9"],
  ["STAR", "*"], ["DIGIT_0", "0"], ["POUND", "#"],
];

const cssText = `
.vmrp-touch-root{--vmrp-h:44px;--vmrp-gap:8px;--vmrp-r:6px;--vmrp-bg:#191f2e;--vmrp-fg:#edf0f7;--vmrp-bd:#46516a;--vmrp-on:#7861df;--vmrp-hi:#c0afff;
 box-sizing:border-box;display:grid;grid-template-columns:140px minmax(0,1fr) 172px;gap:16px;--vmrp-pad-block:16px;
 height:100%;width:100%;align-items:center;padding:var(--vmrp-pad-block) max(8px,env(safe-area-inset-right)) 16px max(8px,env(safe-area-inset-left));
 color:var(--vmrp-fg);font-family:ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
.vmrp-touch-stage{grid-column:2;grid-row:1;min-width:0;min-height:0;height:100%;width:100%;overflow:hidden;display:flex;align-items:center;justify-content:center;position:relative}
/* The stick centre sits 132.5px above the bottom, matching J2ME, the shared touch gamepad, and EmulatorJS. */
.vmrp-touch-stick{grid-column:1;grid-row:1;position:relative;justify-self:center;align-self:end;box-sizing:border-box;
 margin-bottom:calc(66.5px - var(--vmrp-pad-block));width:132px;height:132px;border:1px solid var(--vmrp-bd);border-radius:50%;background:var(--vmrp-bg)}
.vmrp-touch-stick::before{content:"";position:absolute;inset:18px;border:1px solid var(--vmrp-bd);border-radius:50%;opacity:.5}
.vmrp-touch-knob{position:absolute;left:50%;top:50%;width:60px;height:60px;box-sizing:border-box;border:1px solid var(--vmrp-bd);border-radius:50%;
 background:var(--vmrp-bg);transform:translate(calc(-50% + var(--vx,0px)),calc(-50% + var(--vy,0px)))}
.vmrp-touch-knob::after{content:"";position:absolute;inset:22px;border:1px solid var(--vmrp-bd);border-radius:50%}
.vmrp-touch-stick[aria-pressed=true] .vmrp-touch-knob{border-color:var(--vmrp-hi)}
.vmrp-touch-pad{grid-column:3;grid-row:1;display:grid;grid-template-columns:repeat(3,minmax(44px,1fr));gap:var(--vmrp-gap)}
.vmrp-touch-root button{touch-action:none;user-select:none;-webkit-user-select:none;padding:0;color:inherit;font:inherit}
.vmrp-touch-btn{height:var(--vmrp-h);min-width:44px;box-sizing:border-box;border:1px solid var(--vmrp-bd);border-radius:var(--vmrp-r);
 background:var(--vmrp-bg);font-size:14px;font-weight:600}
.vmrp-touch-btn[data-vmrp-action^=SOFT_]{font-size:12px}
.vmrp-touch-btn[data-vmrp-action=FIRE]{border-color:var(--vmrp-hi)}
.vmrp-touch-btn[aria-pressed=true]{background:var(--vmrp-on)}
.vmrp-touch-root button:focus-visible{outline:2px solid var(--vmrp-hi);outline-offset:2px}
.vmrp-touch-root button:disabled{opacity:.5}
@media(orientation:portrait){
 .vmrp-touch-root{grid-template-columns:132px minmax(0,1fr);grid-template-rows:minmax(0,1fr) auto;gap:12px 8px;
  padding:8px max(8px,env(safe-area-inset-right)) max(8px,env(safe-area-inset-bottom)) max(8px,env(safe-area-inset-left))}
 .vmrp-touch-stage{grid-column:1/-1;grid-row:1}
 .vmrp-touch-stick{grid-column:1;grid-row:2;align-self:center;margin-bottom:0}
 .vmrp-touch-pad{grid-column:2;grid-row:2;justify-self:end;width:min(100%,188px);gap:4px}
}
@media(max-height:320px) and (orientation:landscape){.vmrp-touch-root{--vmrp-pad-block:8px;gap:8px;--vmrp-gap:4px}}
`;

export function installVmrpTouchControls(
  target: HTMLElement,
  realm: Window,
  replace: (source: string, actions: Iterable<VmrpInputAction>) => void,
  focus: () => void,
) {
  if (!realm.matchMedia?.("(any-pointer: coarse)").matches) {return null;}
  const doc = target.ownerDocument;
  const style = doc.createElement("style");
  style.textContent = cssText;
  const root = doc.createElement("div");
  root.className = "vmrp-touch-root";
  const stage = doc.createElement("div");
  stage.className = "vmrp-touch-stage";
  const stick = doc.createElement("button");
  stick.type = "button";
  stick.className = "vmrp-touch-stick";
  stick.setAttribute("aria-label", "方向摇杆");
  stick.setAttribute("aria-pressed", "false");
  const knob = doc.createElement("span");
  knob.className = "vmrp-touch-knob";
  knob.setAttribute("aria-hidden", "true");
  stick.append(knob);
  const pad = doc.createElement("div");
  pad.className = "vmrp-touch-pad";
  pad.setAttribute("aria-label", "手机键盘");
  for (const [action, label] of keypadItems) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "vmrp-touch-btn";
    btn.dataset.vmrpAction = action;
    btn.textContent = label;
    btn.setAttribute("aria-label", label);
    btn.setAttribute("aria-pressed", "false");
    pad.append(btn);
  }
  root.append(stick, stage, pad);
  doc.head.append(style);
  target.append(root);

  const active = new Map<string, Set<VmrpInputAction>>();
  let enabled = false, disposed = false, stickId: number | null = null;
  const setKnob = (x = 0, y = 0) => {
    stick.style.setProperty("--vx", `${x}px`);
    stick.style.setProperty("--vy", `${y}px`);
  };
  const update = (source: string, actions: Iterable<VmrpInputAction>) => {
    const next = new Set(actions);
    if (next.size) {active.set(source, next);} else {active.delete(source);}
    replace(source, next);
    const held = new Set<VmrpInputAction>();
    for (const set of active.values()) {for (const a of set) {held.add(a);}}
    for (const btn of pad.querySelectorAll<HTMLButtonElement>("[data-vmrp-action]")) {
      btn.setAttribute("aria-pressed", String(held.has(btn.dataset.vmrpAction as VmrpInputAction)));
    }
    stick.setAttribute("aria-pressed", String(["UP", "DOWN", "LEFT", "RIGHT"].some(a => held.has(a as VmrpInputAction))));
  };
  const releaseAll = () => {
    for (const source of [...active.keys()]) {update(source, []);}
    stickId = null;
    setKnob();
  };
  const moveStick = (event: PointerEvent) => {
    const rect = stick.getBoundingClientRect();
    const dx = event.clientX - rect.left - rect.width / 2;
    const dy = event.clientY - rect.top - rect.height / 2;
    const dist = Math.hypot(dx, dy);
    const travel = Math.max(0, (rect.width - 60) / 2 - 8);
    const scale = dist > travel ? travel / dist : 1;
    setKnob(dx * scale, dy * scale);
    const dirs: VmrpInputAction[] = [];
    if (dist > 8) {
      if (Math.abs(dx) / dist >= 0.3827) {dirs.push(dx > 0 ? "RIGHT" : "LEFT");}
      if (Math.abs(dy) / dist >= 0.3827) {dirs.push(dy > 0 ? "DOWN" : "UP");}
    }
    update(`touch:${event.pointerId}`, dirs);
  };
  const onDown = (event: PointerEvent) => {
    if (!enabled || disposed || doc.hidden || event.button !== 0) {return;}
    const el = event.target as Element;
    const btn = el.closest<HTMLButtonElement>("[data-vmrp-action]");
    if (stick.contains(el)) {
      if (stickId !== null) {return;}
      event.preventDefault(); focus(); stickId = event.pointerId; stick.setPointerCapture?.(event.pointerId); moveStick(event);
    } else if (btn && pad.contains(btn)) {
      event.preventDefault(); focus(); btn.setPointerCapture?.(event.pointerId);
      update(`touch:${event.pointerId}`, [btn.dataset.vmrpAction as VmrpInputAction]);
    }
  };
  const onMove = (event: PointerEvent) => {
    if (enabled && !disposed && event.pointerId === stickId) {event.preventDefault(); moveStick(event);}
  };
  const onUp = (event: PointerEvent) => {
    update(`touch:${event.pointerId}`, []);
    if (event.pointerId === stickId) {stickId = null; setKnob();}
  };
  root.addEventListener("pointerdown", onDown);
  root.addEventListener("pointermove", onMove);
  root.addEventListener("pointerup", onUp);
  root.addEventListener("pointercancel", onUp);
  realm.addEventListener("blur", releaseAll);
  return {
    target: stage,
    setEnabled(next: boolean) {
      enabled = next && !disposed;
      for (const btn of root.querySelectorAll<HTMLButtonElement>("button")) {btn.disabled = !enabled;}
      if (!enabled) {releaseAll();}
    },
    dispose() {
      if (disposed) {return;}
      disposed = true;
      releaseAll();
      root.removeEventListener("pointerdown", onDown);
      root.removeEventListener("pointermove", onMove);
      root.removeEventListener("pointerup", onUp);
      root.removeEventListener("pointercancel", onUp);
      realm.removeEventListener("blur", releaseAll);
      root.remove();
      style.remove();
    },
  };
}
