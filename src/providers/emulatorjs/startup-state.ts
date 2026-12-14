import {installAzaharStateRestore} from "./azahar-state.js";
import type {EjsInstance} from "./emulator-instance.js";
import {installEmulatorJs423StateRestoreCompatibility} from "./state-restore.js";

/** Upstream EmulatorJS 4.2.3 runs setupDisksMenu() before setupSettingsMenu();
 * multi-disc .PBP/.m3u titles write allSettings["disk"] before setupSettingsMenu() initializes it
 * and re-select disk 0 while disk 0 is already loaded (triggering ReloadCdromPlugin on frame 0). */
export function ensureEmulatorJsSettings(instance: EjsInstance) {
  instance.settings ??= {};
  instance.allSettings ??= {};
  const original = instance.handleSpecialOptions;
  if (typeof original !== "function") {return;}
  instance.handleSpecialOptions = function (this: EjsInstance, option: string, value: unknown) {
    if (option === "disk" && String(value ?? "").trim() !== "") {
      const current = this.gameManager?.getCurrentDisk?.();
      const next = Number(value);
      if (current !== undefined && Number.isInteger(next) && next === Number(current)) {return;}
    }
    return original.call(this, option, value);
  };
}

export function installStartupStateRestore(
  realm: Window,
  core: string,
  release: string,
  idle?: () => Promise<void> | undefined,
) {
  if (core === "azahar") {return installAzaharStateRestore(realm, idle);}
  if (release === "4.2.3") {return installEmulatorJs423StateRestoreCompatibility(realm, core === "mame2003_plus");}
  return null;
}
