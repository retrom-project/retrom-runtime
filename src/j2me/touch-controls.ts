import {installPhoneTouchControls} from "../provider/phone-touch-controls.js";
import type {J2meInputAction} from "./input.js";

type ReplaceInput = (source: string, actions: Iterable<J2meInputAction>) => void;

export function installJ2meTouchControls(target: HTMLElement, realm: Window, replace: ReplaceInput, focus: () => void) {
  return installPhoneTouchControls(target, realm, replace, focus);
}
