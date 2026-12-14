import {installAzaharStateRestore} from "./azahar-state.js";
import type {EjsInstance} from "./emulator-instance.js";
import {installEmulatorJs423StateRestoreCompatibility} from "./state-restore.js";

/** Upstream EmulatorJS 4.2.3 runs setupDisksMenu() before setupSettingsMenu();
 * multi-disc .PBP/.m3u titles write allSettings["disk"] before setupSettingsMenu() initializes it. */
export function ensureEmulatorJsSettings(instance: EjsInstance) {
  instance.settings ??= {};
  instance.allSettings ??= {};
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
