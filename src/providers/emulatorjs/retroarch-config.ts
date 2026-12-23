import {configureSameCdiInput, type SameCdiConfigurationIO} from "./same-cdi-config.js";
import {installEmulatorJsSaveIsolation} from "./save-isolation.js";
import {installEmulatorJsSuspendedAudioGuard, type EmulatorJsOpenAL} from "./suspended-audio.js";

type NativeModule = {callMain?: (args: string[]) => unknown; AL?: EmulatorJsOpenAL};
type Manager = SameCdiConfigurationIO & {getRetroArchCfg?: () => string; Module?: NativeModule};
type Constructor = {prototype?: Manager};
type ConfigWindow = Window & {EJS_GameManager?: Constructor};

export function installEmulatorJsRetroArchConfig(playerWindow: Window, core: string, multiplayer = false) {
  const settings = [
    ...(core === "quasi88" ? ['system_directory = "/retroarch/userdata/system"'] : []),
    ...(core === "fuse" ? ['input_libretro_device_p1 = "513"', 'input_libretro_device_p2 = "0"'] : []),
    ...(core === "81" ? ['input_libretro_device_p1 = "257"', 'input_libretro_device_p2 = "259"'] : []),
    ...(core === "daphne" ? ["history_list_enable = false"] : []),
    // EmulatorJS GameManager hardcodes audio_latency = 64, overriding RetroArch's
    // 128ms DEFAULT_OUT_LATENCY for Emscripten OpenAL and causing synchronous
    // al_get_buffer() sleep stalls on 3DS frames.
    ...(core === "azahar" ? ["audio_latency = 128"] : []),
    ...(multiplayer ? ['input_max_users = "4"'] : []),
    "log_verbosity = true",
  ];
  const cleanupSaveIsolation = installEmulatorJsSaveIsolation(playerWindow);
  const target = playerWindow as ConfigWindow;
  const descriptor = Object.getOwnPropertyDescriptor(target, "EJS_GameManager");
  if (descriptor && !descriptor.configurable) {
    cleanupSaveIsolation();
    throw new Error("PLAYER_RUNTIME_CONFIG_UNAVAILABLE");
  }
  const patched = new Map<Manager, PropertyDescriptor>();
  const nativeEntries = new Map<NativeModule, NonNullable<NativeModule["callMain"]>>();
  const audioGuardCleanups: Array<() => void> = [];
  const configureNativeEntry = (manager: Manager) => {
    const module = manager.Module;
    if (!module?.callMain) {throw new Error("PLAYER_RUNTIME_CONFIG_UNAVAILABLE");}
    if (nativeEntries.has(module)) {return;}
    const callMain = module.callMain;
    nativeEntries.set(module, callMain);
    if (module.AL) {
      audioGuardCleanups.push(installEmulatorJsSuspendedAudioGuard(module.AL, playerWindow));
    }
    module.callMain = function (args) {
      // The saved-files mount is ready before native startup reads its config.
      if (core === "same_cdi") {configureSameCdiInput(manager);}
      // RetroArch resets device types from its remapping cache unless they are
      // command-line overrides; retroarch.cfg alone cannot preserve these ports.
      const devices = core === "81" ? ["--device", "1:257", "--device", "2:259"] : [];
      // Logging is initialized before retroarch.cfg in some 4.2.3 cores.
      const logging = !args.includes("-v") ? ["-v"] : [];
      return callMain.call(this, [...devices, ...logging, ...args]);
    };
  };
  const patch = (constructor: Constructor | undefined) => {
    const prototype = constructor?.prototype;
    if (!prototype || typeof prototype.getRetroArchCfg !== "function") {
      throw new Error("PLAYER_RUNTIME_CONFIG_UNAVAILABLE");
    }
    if (patched.has(prototype)) {return;}
    const original = Object.getOwnPropertyDescriptor(prototype, "getRetroArchCfg");
    if (!original) {throw new Error("PLAYER_RUNTIME_CONFIG_UNAVAILABLE");}
    const getConfig = prototype.getRetroArchCfg;
    patched.set(prototype, original);
    prototype.getRetroArchCfg = function () {
      configureNativeEntry(this);
      const baseConfig = getConfig.call(this);
      // RetroArch config_file.c is first-entry-wins, so strip EmulatorJS's
      // audio_latency line before appending Azahar's 128ms override.
      const normalized = core === "azahar"
        ? baseConfig.replace(/^audio_latency\s*=.*(?:\r?\n|$)/gm, "")
        : baseConfig;
      return `${normalized}\n${settings.join("\n")}\n`;
    };
  };
  let current = target.EJS_GameManager;
  if (current) {patch(current);}
  Object.defineProperty(target, "EJS_GameManager", {
    configurable: true,
    enumerable: descriptor?.enumerable ?? true,
    get: () => current,
    set: (value: Constructor | undefined) => {
      descriptor?.set?.call(target, value);
      const next = descriptor?.get ? descriptor.get.call(target) : value;
      patch(next);
      current = next;
    },
  });
  return () => {
    for (const cleanupGuard of audioGuardCleanups.splice(0).reverse()) {cleanupGuard();}
    for (const [module, callMain] of nativeEntries) {module.callMain = callMain;}
    for (const [prototype, original] of patched) {Object.defineProperty(prototype, "getRetroArchCfg", original);}
    if (descriptor) {Object.defineProperty(target, "EJS_GameManager", descriptor);}
    else {Reflect.deleteProperty(target, "EJS_GameManager");}
    cleanupSaveIsolation();
  };
}
