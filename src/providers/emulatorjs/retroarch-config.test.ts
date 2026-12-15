import {describe, expect, it, vi} from "vitest";
import {installEmulatorJsRetroArchConfig} from "./retroarch-config.js";

describe("EmulatorJS RetroArch configuration", () => {
  it("assigns EightyOne's second port to its keyboard so it cannot release player one's joypad keys", () => {
    const callMain = vi.fn();
    class Manager {Module = {callMain}; getRetroArchCfg() {return "";}}
    const cleanup = installEmulatorJsRetroArchConfig(window, "81");
    Reflect.set(window, "EJS_GameManager", Manager);
    try {
      expect(new Manager().getRetroArchCfg()).toContain('input_libretro_device_p1 = "257"');
      expect(new Manager().getRetroArchCfg()).toContain('input_libretro_device_p2 = "259"');
      const manager = new Manager(); manager.getRetroArchCfg();
      manager.Module.callMain(["/game.p"]);
      expect(callMain).toHaveBeenCalledWith(["--device", "1:257", "--device", "2:259", "-v", "/game.p"]);
    } finally {cleanup(); Reflect.deleteProperty(window, "EJS_GameManager");}
  });
  it("combines EightyOne device overrides with restore observation and cleans up", () => {
    const callMain = vi.fn();
    class Manager {Module = {callMain}; getRetroArchCfg() {return "";}}
    const cleanup = installEmulatorJsRetroArchConfig(window, "81");
    Reflect.set(window, "EJS_GameManager", Manager);
    const manager = new Manager(); manager.getRetroArchCfg(); manager.getRetroArchCfg();
    manager.Module.callMain(["-v", "/game.p"]);
    expect(callMain).toHaveBeenCalledWith(["--device", "1:257", "--device", "2:259", "-v", "/game.p"]);
    cleanup(); expect(manager.Module.callMain).toBe(callMain);
    Reflect.deleteProperty(window, "EJS_GameManager");
  });
  it("selects the Fuse Kempston port before construction and restores the prototype", () => {
    class Manager {Module = {callMain: vi.fn()}; getRetroArchCfg() {return "video_vsync = true\n";}}
    const original = Manager.prototype.getRetroArchCfg;
    const cleanup = installEmulatorJsRetroArchConfig(window, "fuse");
    Reflect.set(window, "EJS_GameManager", Manager);
    expect(new Manager().getRetroArchCfg()).toContain('input_libretro_device_p1 = "513"');
    expect(new Manager().getRetroArchCfg()).toContain('input_libretro_device_p2 = "0"');
    expect(new Manager().getRetroArchCfg()).toContain("video_vsync = true");
    cleanup();
    expect(Manager.prototype.getRetroArchCfg).toBe(original);
    expect(Reflect.has(window, "EJS_GameManager")).toBe(false);
  });

  it("enables native restore observation without changing other core devices", () => {
    const callMain = vi.fn();
    class Manager {Module = {callMain}; getRetroArchCfg() {return "";}}
    const cleanup = installEmulatorJsRetroArchConfig(window, "vice_x64sc");
    Reflect.set(window, "EJS_GameManager", Manager);
    const manager = new Manager();
    expect(manager.getRetroArchCfg()).toBe("\nlog_verbosity = true\n");
    manager.Module.callMain(["/game.chd"]);
    expect(callMain).toHaveBeenLastCalledWith(["-v", "/game.chd"]);
    manager.getRetroArchCfg();
    manager.Module.callMain(["-v", "/game.chd"]);
    expect(callMain).toHaveBeenLastCalledWith(["-v", "/game.chd"]);
    cleanup();
    expect(manager.Module.callMain).toBe(callMain);
  });

  it("points QUASI88 at the installed external firmware before native startup", () => {
    class Manager {Module = {callMain: vi.fn()}; getRetroArchCfg() {return "video_vsync = true\n";}}
    const original = Manager.prototype.getRetroArchCfg;
    const cleanup = installEmulatorJsRetroArchConfig(window, "quasi88");
    Reflect.set(window, "EJS_GameManager", Manager);
    try {
      expect(new Manager().getRetroArchCfg()).toContain('system_directory = "/retroarch/userdata/system"');
      expect(new Manager().getRetroArchCfg()).toContain("video_vsync = true");
    } finally {cleanup(); Reflect.deleteProperty(window, "EJS_GameManager");}
    expect(Manager.prototype.getRetroArchCfg).toBe(original);
  });

  it("avoids a Daphne history entry without a native core path", () => {
    class Manager {Module = {callMain: vi.fn()}; getRetroArchCfg() {return "video_vsync = true\n";}}
    const original = Manager.prototype.getRetroArchCfg;
    const cleanup = installEmulatorJsRetroArchConfig(window, "daphne");
    Reflect.set(window, "EJS_GameManager", Manager);
    try {
      expect(new Manager().getRetroArchCfg()).toContain("history_list_enable = false");
    } finally {cleanup(); Reflect.deleteProperty(window, "EJS_GameManager");}
    expect(Manager.prototype.getRetroArchCfg).toBe(original);
  });

  it("restores RetroArch's 128ms Emscripten OpenAL latency for Azahar by replacing EmulatorJS's 64ms default", () => {
    class Manager {
      Module = {callMain: vi.fn()};
      getRetroArchCfg() {return "video_vsync = true\naudio_latency = 64\nvideo_smooth = false\n";}
    }
    const original = Manager.prototype.getRetroArchCfg;
    const cleanup = installEmulatorJsRetroArchConfig(window, "azahar");
    Reflect.set(window, "EJS_GameManager", Manager);
    try {
      const cfg = new Manager().getRetroArchCfg();
      // RetroArch config_file.c is first-entry-wins, so audio_latency = 64 must not remain ahead of 128.
      expect(cfg).not.toMatch(/^audio_latency\s*=\s*64\b/m);
      expect(cfg).toMatch(/^audio_latency = 128$/m);
      expect(cfg).toContain("video_vsync = true");
      expect(cfg).toContain("video_smooth = false");
    } finally {cleanup(); Reflect.deleteProperty(window, "EJS_GameManager");}
    expect(Manager.prototype.getRetroArchCfg).toBe(original);
  });

  it("installs and restores the OpenAL suspended-audio guard whenever Module.AL is present", () => {
    const scheduleSourceAudio = vi.fn();
    const updateSourceTime = vi.fn(() => 0);
    const getSourceParam = vi.fn(() => 0);
    const setSourceState = vi.fn();
    const al = {
      currentCtx: null,
      contexts: {},
      scheduleSourceAudio,
      updateSourceTime,
      getSourceParam,
      setSourceState,
    };
    class Manager {Module = {callMain: vi.fn(), AL: al}; getRetroArchCfg() {return "";}}
    const cleanup = installEmulatorJsRetroArchConfig(window, "pcsx_rearmed");
    Reflect.set(window, "EJS_GameManager", Manager);
    try {
      const manager = new Manager();
      manager.getRetroArchCfg();
      expect(al.scheduleSourceAudio).not.toBe(scheduleSourceAudio);
      expect(al.updateSourceTime).not.toBe(updateSourceTime);
      expect(al.getSourceParam).not.toBe(getSourceParam);
      expect(al.setSourceState).not.toBe(setSourceState);
    } finally {cleanup(); Reflect.deleteProperty(window, "EJS_GameManager");}
    expect(al.scheduleSourceAudio).toBe(scheduleSourceAudio);
    expect(al.updateSourceTime).toBe(updateSourceTime);
    expect(al.getSourceParam).toBe(getSourceParam);
    expect(al.setSourceState).toBe(setSourceState);
  });

  it("collects native errors on ordinary launches without turning on EmulatorJS debug or adding duplicate flags", () => {
    const callMain = vi.fn();
    class Manager {Module = {callMain}; getRetroArchCfg() {return "";}}
    const cleanup = installEmulatorJsRetroArchConfig(window, "fceumm");
    Reflect.set(window, "EJS_GameManager", Manager);
    const manager = new Manager();
    expect(manager.getRetroArchCfg()).toContain("log_verbosity = true");
    manager.Module.callMain(["/game.nes"]);
    expect(callMain).toHaveBeenLastCalledWith(["-v", "/game.nes"]);
    manager.getRetroArchCfg(); manager.Module.callMain(["-v", "/game.nes"]);
    expect(callMain).toHaveBeenLastCalledWith(["-v", "/game.nes"]);
    cleanup();
    expect(manager.Module.callMain).toBe(callMain);
    expect(Reflect.has(window, "EJS_GameManager")).toBe(false);
  });
});
