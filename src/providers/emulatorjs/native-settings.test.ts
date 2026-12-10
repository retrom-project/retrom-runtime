import {afterEach, expect, it, vi} from "vitest";
import {openEmulatorJsNativeSettings, closeEmulatorJsNativeSettings} from "./native-settings.js";
import {installEmulatorJsFrameStyle} from "./surface.js";

afterEach(() => {document.body.replaceChildren(); document.head.replaceChildren(); document.documentElement.className = "";});

it.each(["display", "core", "controls"] as const)("hides touch controls while %s owns interaction and restores them on close", (panel) => {
  const removeStyle = installEmulatorJsFrameStyle(document);
  const touch = document.createElement("div"); touch.className = "ejs_virtualGamepad_parent";
  const settingsMenu = document.createElement("div");
  settingsMenu.innerHTML = '<button class="ejs_settings_main_bar">Graphics Settings</button><button class="ejs_settings_main_bar">Backend Core Options</button>';
  const controlMenu = document.createElement("div");
  document.body.append(touch, settingsMenu, controlMenu);
  const instance = {settingsMenu, controlMenu, menu: {open: vi.fn(), close: vi.fn()}, closeSettingsMenu: vi.fn()};
  expect(openEmulatorJsNativeSettings(instance, panel, true)).toBe(true);
  expect(getComputedStyle(touch).display).toBe("none");
  closeEmulatorJsNativeSettings(instance);
  expect(getComputedStyle(touch).display).not.toBe("none");
  openEmulatorJsNativeSettings(instance, panel, true);
  removeStyle();
  expect(document.documentElement.classList.contains("retrom-native-panel-open")).toBe(false);
});

it("does not expose a partial native menu when the requested panel is absent", () => {
  const settingsMenu = document.createElement("div");
  const menu = {open: vi.fn(), close: vi.fn()};
  expect(openEmulatorJsNativeSettings({settingsMenu, menu}, "display")).toBe(false);
  expect(menu.open).not.toHaveBeenCalled();
  expect(document.documentElement.classList.contains("retrom-native-settings-open")).toBe(false);
});

it("themes native settings centered, locks level-1 back navigation, and hides duplicate controls close button", () => {
  const removeStyle = installEmulatorJsFrameStyle(document);
  const styleText = document.head.querySelector("style[data-retrom-player-frame='true']")?.textContent ?? "";
  expect(styleText).toContain("--ejs-primary-color: 120, 97, 223;");
  expect(styleText).toContain("html.retrom-native-settings-open .ejs_settings_parent");
  expect(styleText).toContain("position: fixed !important;");
  expect(styleText).toContain(".ejs_parent_option_div:has(.ejs_settings_main_bar) > .ejs_back_button");
  expect(styleText).toContain("pointer-events: none !important;");
  expect(styleText).toContain(".ejs_settings_transition > [hidden]");
  expect(styleText).toContain(".ejs_setting_menu:not([hidden])");
  expect(styleText).toContain("html.retrom-native-panel-open .ejs_popup_container > .ejs_button:last-of-type");
  removeStyle();
});
