import {PlayerRuntimeError} from "../../provider/errors.js";
import {emulatorJsCanvasResolutionCap, installEmulatorJsCanvasResolutionCap, type CanvasResolutionCap} from "./canvas-resolution-cap.js";
import {retainEmulatorJsDisplayedFrame} from "./displayed-frame.js";
import {circularDpadStyle, installCircularDpadFeedback} from "./circular-dpad.js";
import {floatingStickStyle} from "./floating-stick.js";
import {nativeSettingsStyle} from "./native-settings-style.js";
import {installEmulatorJsTouchLabels} from "./touch-labels.js";
const frameStyleText = `
html,body,#retrom-emulator,.ejs_parent,.ejs_game,.ejs_canvas_parent{width:100%!important;height:100%!important;margin:0!important;overflow:hidden;background:#05060a}
.ejs_canvas_parent{display:grid!important;grid-template-columns:minmax(0,1fr)!important;grid-template-rows:minmax(0,1fr)!important;place-items:center!important}
.ejs_canvas_parent>.ejs_canvas{min-width:0!important;min-height:0!important}
canvas{display:block;max-width:none!important;max-height:none!important;margin:auto!important;image-rendering:pixelated!important}
.ejs_virtualGamepad_open{display:none!important}
html.retrom-native-panel-open .ejs_virtualGamepad_parent,html.retrom-text-input-open .ejs_virtualGamepad_parent{display:none!important}
.ejs_virtualGamepad_left,.ejs_virtualGamepad_right{bottom:20px!important}
/* Upstream line-height equals the border-box height; center within the content box instead. */
.ejs_virtualGamepad_button{display:flex;align-items:center;justify-content:center}
/* Keep input on the original button; trim font leading without changing its hit area. */
.ejs_virtualGamepad_button>.retrom-touch-label{flex:none;line-height:1;white-space:nowrap;text-box:trim-both cap alphabetic;transform:translateY(var(--retrom-touch-label-shift,0px));pointer-events:none}
html.retrom-native-menu-locked:not(.retrom-native-settings-open) .ejs_menu_bar{visibility:hidden!important;opacity:0!important;pointer-events:none!important}
html.retrom-native-menu-locked.retrom-native-settings-open .ejs_menu_bar{border:0!important;background:transparent!important;box-shadow:none!important;pointer-events:none!important}
html.retrom-native-menu-locked.retrom-native-settings-open .ejs_menu_bar>*{visibility:hidden!important;pointer-events:none!important}
html.retrom-native-menu-locked.retrom-native-settings-open .ejs_menu_bar>:has(>.ejs_settings_parent){visibility:visible!important}
html.retrom-native-menu-locked.retrom-native-settings-open .ejs_menu_bar>:has(>.ejs_settings_parent)>.ejs_menu_button{visibility:hidden!important;pointer-events:none!important}
html.retrom-native-menu-locked.retrom-native-settings-open .ejs_menu_bar .ejs_settings_parent{visibility:visible!important;pointer-events:auto!important}
${circularDpadStyle}
${floatingStickStyle}
${nativeSettingsStyle}
`;

export function installEmulatorJsFrameStyle(frameDocument: Document) {
  frameDocument.documentElement.lang = "zh-CN";
  frameDocument.documentElement.classList.add("retrom-native-menu-locked");
  const style = frameDocument.createElement("style");
  style.dataset.retromPlayerFrame = "true";
  style.textContent = frameStyleText;
  frameDocument.head.append(style);
  const removeLabels = installEmulatorJsTouchLabels(frameDocument);
  return () => {
    removeLabels();
    style.remove();
    frameDocument.documentElement.classList.remove("retrom-native-menu-locked", "retrom-native-settings-open", "retrom-native-panel-open", "retrom-text-input-open");
  };
}

/** A floating stick draws its own knob, so the fixed-centre touch feedback is only installed for fixed sticks. */
export function createEmulatorJsSurface(
  runtimeWindow: Window,
  options: {stickFeedback?: boolean; core?: string; canvasResolutionCap?: CanvasResolutionCap} = {},
) {
  const {stickFeedback = true, core, canvasResolutionCap} = options;
  const body = runtimeWindow.document.body;
  if (!body) {throw new PlayerRuntimeError("PLAYER_RUNTIME_CONTRACT_INVALID");}
  const mountPoint = runtimeWindow.document.createElement("div");
  mountPoint.id = "retrom-emulator";
  mountPoint.style.width = "100%";
  mountPoint.style.height = "100%";
  body.replaceChildren(mountPoint);
  body.style.margin = "0";
  body.style.width = "100vw";
  body.style.height = "100vh";
  body.style.overflow = "hidden";
  const restoreFrame = retainEmulatorJsDisplayedFrame(runtimeWindow);
  const removeStyle = installEmulatorJsFrameStyle(runtimeWindow.document);
  const restoreCanvasCap = installEmulatorJsCanvasResolutionCap(
    runtimeWindow,
    canvasResolutionCap ?? emulatorJsCanvasResolutionCap(core),
  );
  const removeStickFeedback = stickFeedback ? installCircularDpadFeedback(runtimeWindow.document) : () => undefined;
  return () => {removeStickFeedback(); restoreCanvasCap(); removeStyle(); restoreFrame();};
}
