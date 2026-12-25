import type {TargetDeclaration} from "../provider/declarations.js";
import type {ControlGuide} from "./control-guide-types.js";
import {emulatorJsControlGuide} from "./control-guides-ejs.js";
import {nativeControlGuide} from "./control-guides-native.js";

export type {
  ControlBindingEntry,
  ControlDevice,
  ControlGroup,
  ControlGuide,
  ControlGuideVariant,
  ControlScheme,
} from "./control-guide-types.js";

export function bindingControlGuide(
  binding: {
    coreId: string;
    providerId: string;
    platformIds: readonly string[];
    engine?: string;
  },
  target: TargetDeclaration | undefined,
): ControlGuide {
  const shortcuts = target?.hostKeyboardShortcuts;
  if (binding.providerId === "emulatorjs") {
    return emulatorJsControlGuide(binding.coreId, binding.platformIds, shortcuts);
  }
  return nativeControlGuide(binding.coreId, binding.engine, shortcuts);
}
