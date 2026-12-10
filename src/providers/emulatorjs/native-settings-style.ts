// Restyles EmulatorJS native Display, Core, and Controls overlays into Retrom's dark console palette.
export const nativeSettingsStyle = `
:root, .ejs_parent {
  --ejs-primary-color: 120, 97, 223;
}
html.retrom-native-menu-locked.retrom-native-settings-open .ejs_menu_bar {
  position: fixed !important;
  inset: 0 !important;
  width: 100vw !important;
  height: 100vh !important;
  visibility: visible !important;
  opacity: 1 !important;
  background: radial-gradient(circle at 50% 42%, rgb(18 25 46 / 0.72), rgb(4 7 15 / 0.86)) !important;
  backdrop-filter: blur(12px) !important;
}
html.retrom-native-settings-open .ejs_settings_parent {
  position: fixed !important;
  top: 50% !important;
  left: 50% !important;
  right: auto !important;
  bottom: auto !important;
  transform: translate(-50%, -50%) !important;
  margin: 0 !important;
  width: min(560px, calc(100vw - 32px)) !important;
  max-height: calc(100vh - 36px) !important;
  background: linear-gradient(160deg, rgb(24 31 50 / 0.97), rgb(13 18 30 / 0.98)) !important;
  border: 1px solid rgb(255 255 255 / 0.14) !important;
  border-radius: 12px !important;
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.1), 0 28px 84px rgb(0 0 0 / 0.72), 0 0 48px rgb(120 97 223 / 0.14) !important;
  color: #edf0f7 !important;
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans CJK SC", sans-serif !important;
  white-space: normal !important;
  animation: none !important;
  overflow: hidden !important;
}
html.retrom-native-settings-open .ejs_settings_parent::before,
html.retrom-native-settings-open .ejs_settings_parent::after {
  display: none !important;
}
html.retrom-native-settings-open .ejs_settings_transition {
  width: 100% !important;
  height: auto !important;
  max-height: calc(100vh - 38px) !important;
  overflow: hidden !important;
}
html.retrom-native-settings-open .ejs_settings_transition > [hidden] {
  display: none !important;
}
html.retrom-native-settings-open .ejs_settings_transition > div {
  width: 100% !important;
  max-height: calc(100vh - 38px) !important;
}
html.retrom-native-settings-open .ejs_parent_option_div {
  display: flex !important;
  flex-direction: column !important;
  width: 100% !important;
  max-height: calc(100vh - 38px) !important;
}
html.retrom-native-settings-open .ejs_back_button {
  width: 100% !important;
  margin: 0 !important;
  min-height: 50px !important;
  padding: 12px 18px 12px 34px !important;
  color: #edf0f7 !important;
  font-size: 15px !important;
  font-weight: 600 !important;
  border-radius: 0 !important;
  border-bottom: 1px solid rgb(255 255 255 / 0.09) !important;
  background: rgb(255 255 255 / 0.025) !important;
  box-sizing: border-box !important;
}
html.retrom-native-settings-open .ejs_back_button::before {
  display: none !important;
}
html.retrom-native-settings-open .ejs_back_button::after {
  left: 16px !important;
  border-right-color: #a8b3ca !important;
}
html.retrom-native-settings-open .ejs_back_button:hover {
  background: rgb(120 97 223 / 0.22) !important;
  color: #ffffff !important;
}
/* Level-1 panel header must not navigate back into the hidden upstream settings home menu. */
html.retrom-native-settings-open .ejs_parent_option_div:has(.ejs_settings_main_bar) > .ejs_back_button {
  padding-left: 18px !important;
  pointer-events: none !important;
  cursor: default !important;
}
html.retrom-native-settings-open .ejs_parent_option_div:has(.ejs_settings_main_bar) > .ejs_back_button::after {
  display: none !important;
}
html.retrom-native-settings-open .ejs_setting_menu:not([hidden]) {
  padding: 10px 12px 12px !important;
  display: flex !important;
  flex-direction: column !important;
  gap: 4px !important;
  overflow-y: auto !important;
  scrollbar-width: thin;
  scrollbar-color: rgb(148 163 184 / 0.35) transparent;
}
html.retrom-native-settings-open .ejs_settings_main_bar,
html.retrom-native-settings-open .ejs_option_row {
  min-height: 44px !important;
  padding: 10px 30px 10px 14px !important;
  color: #d6dceb !important;
  font-size: 14px !important;
  line-height: 1.35 !important;
  border-radius: 8px !important;
  background: rgb(255 255 255 / 0.025) !important;
  border: 1px solid transparent !important;
  box-sizing: border-box !important;
  transition: background 140ms ease, border-color 140ms ease, color 140ms ease !important;
}
html.retrom-native-settings-open .ejs_settings_main_bar:hover,
html.retrom-native-settings-open .ejs_option_row:hover {
  background: rgb(120 97 223 / 0.22) !important;
  border-color: rgb(156 140 255 / 0.45) !important;
  color: #ffffff !important;
}
html.retrom-native-settings-open .ejs_settings_main_bar::after {
  right: 12px !important;
  border-left-color: #8492ae !important;
}
html.retrom-native-settings-open .ejs_settings_main_bar:hover::after {
  border-left-color: #ffffff !important;
}
html.retrom-native-settings-open .ejs_settings_main_bar_selected {
  color: #77dedc !important;
  font-weight: 600 !important;
  margin-right: 0 !important;
  padding-left: 16px !important;
}
html.retrom-native-settings-open .ejs_settings_main_bar:hover .ejs_settings_main_bar_selected {
  color: #b7fbf6 !important;
}
html.retrom-native-settings-open .ejs_option_row {
  padding-left: 12px !important;
  padding-right: 14px !important;
}
html.retrom-native-settings-open .ejs_option_row::before {
  background: rgb(255 255 255 / 0.1) !important;
  border: 1px solid rgb(255 255 255 / 0.2) !important;
}
html.retrom-native-settings-open .ejs_option_row_selected {
  background: rgb(120 97 223 / 0.2) !important;
  border-color: rgb(156 140 255 / 0.55) !important;
  color: #ffffff !important;
}
html.retrom-native-settings-open .ejs_option_row_selected::before {
  background: #7861df !important;
  border-color: #a99cff !important;
}
html.retrom-native-settings-open .ejs_option_row::after {
  left: 17px !important;
}

/* Restyle EmulatorJS Controls key-binding overlay into Retrom's dark console palette. */
html.retrom-native-panel-open .ejs_popup_container {
  background: radial-gradient(circle at 50% 24%, rgb(20 27 46 / 0.96), rgb(9 13 23 / 0.98)) !important;
  color: #edf0f7 !important;
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans CJK SC", sans-serif !important;
  padding: 20px clamp(14px, 3vw, 32px) 28px !important;
  box-sizing: border-box !important;
  overflow-y: auto !important;
  scrollbar-width: thin;
  scrollbar-color: rgb(148 163 184 / 0.35) transparent;
}
html.retrom-native-panel-open .ejs_popup_container > h4 {
  margin: 0 auto 14px !important;
  max-width: 860px !important;
  color: #f7f8fc !important;
  font-size: 20px !important;
  font-weight: 600 !important;
  letter-spacing: -0.01em !important;
}
html.retrom-native-panel-open .ejs_control_body {
  width: min(860px, 100%) !important;
  max-width: 860px !important;
  margin: 0 auto !important;
  padding: 16px 18px !important;
  background: linear-gradient(160deg, rgb(24 31 50 / 0.94), rgb(14 19 32 / 0.96)) !important;
  border: 1px solid rgb(255 255 255 / 0.12) !important;
  border-radius: 12px !important;
  box-shadow: 0 24px 64px rgb(0 0 0 / 0.56) !important;
  box-sizing: border-box !important;
}
html.retrom-native-panel-open .ejs_control_player_bar {
  display: inline-flex !important;
  gap: 4px !important;
  padding: 4px !important;
  margin: 0 0 14px !important;
  background: rgb(255 255 255 / 0.05) !important;
  border: 1px solid rgb(255 255 255 / 0.09) !important;
  border-radius: 10px !important;
}
html.retrom-native-panel-open .ejs_control_player_bar li {
  border-radius: 7px !important;
  color: #a6b0c3 !important;
  font-size: 13px !important;
  font-weight: 600 !important;
  transition: background 140ms ease, color 140ms ease !important;
}
html.retrom-native-panel-open .ejs_control_player_bar li a {
  display: block !important;
  padding: 7px 14px !important;
  color: inherit !important;
}
html.retrom-native-panel-open .ejs_control_player_bar li.ejs_control_selected {
  background: #7861df !important;
  color: #ffffff !important;
}
html.retrom-native-panel-open .ejs_gamepad_section {
  margin: 0 0 14px !important;
  color: #a6b0c3 !important;
  font-size: 13px !important;
}
html.retrom-native-panel-open .ejs_gamepad_dropdown {
  margin-left: 8px !important;
  padding: 6px 10px !important;
  color: #edf0f7 !important;
  background: #141a29 !important;
  border: 1px solid #35415c !important;
  border-radius: 6px !important;
  font-size: 13px !important;
}
html.retrom-native-panel-open .ejs_control_bar {
  display: flex !important;
  align-items: center !important;
  margin-bottom: 8px !important;
  padding: 5px 8px !important;
  border-radius: 8px !important;
  background: rgb(255 255 255 / 0.025) !important;
}
html.retrom-native-panel-open .ejs_control_bar > div {
  float: none !important;
  box-sizing: border-box !important;
}
html.retrom-native-panel-open .ejs_control_bar > div:first-child {
  color: #c9d2e3 !important;
  font-size: 13px !important;
  font-weight: 500 !important;
  text-align: right !important;
  padding-right: 14px !important;
}
html.retrom-native-panel-open .ejs_control_bar input[type="text"] {
  height: 34px !important;
  padding: 0 10px !important;
  color: #edf0f7 !important;
  background: #121826 !important;
  border: 1px solid #303b54 !important;
  border-radius: 6px !important;
  font-size: 13px !important;
  font-weight: 500 !important;
  box-sizing: border-box !important;
}
html.retrom-native-panel-open .ejs_control_bar input[type="text"]:focus {
  outline: none !important;
  border-color: #8d7cff !important;
  box-shadow: 0 0 0 3px rgb(120 97 223 / 0.25) !important;
}
html.retrom-native-panel-open .ejs_control_set_button {
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  min-height: 32px !important;
  padding: 0 14px !important;
  color: #e4dfff !important;
  background: rgb(120 97 223 / 0.24) !important;
  border: 1px solid rgb(156 140 255 / 0.42) !important;
  border-radius: 6px !important;
  font-size: 13px !important;
  font-weight: 600 !important;
  transition: background 140ms ease, border-color 140ms ease !important;
}
html.retrom-native-panel-open .ejs_control_set_button:hover {
  background: #7861df !important;
  border-color: #a99cff !important;
  color: #ffffff !important;
}
html.retrom-native-panel-open .ejs_popup_container > .ejs_button {
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  min-height: 38px !important;
  margin: 14px 6px 0 !important;
  padding: 0 18px !important;
  color: #edf0f7 !important;
  background: #1d263a !important;
  border: 1px solid #394661 !important;
  border-radius: 8px !important;
  font-size: 14px !important;
  font-weight: 600 !important;
  cursor: pointer !important;
  transition: background 140ms ease, border-color 140ms ease !important;
}
html.retrom-native-panel-open .ejs_popup_container > .ejs_button:hover {
  background: rgb(120 97 223 / 0.24) !important;
  border-color: #8d7cff !important;
}
/* Host navigation bar owns closing native panels so the iframe never closes into a blank canvas. */
html.retrom-native-panel-open .ejs_popup_container > .ejs_button:last-of-type {
  display: none !important;
}
html.retrom-native-panel-open .ejs_popup_box {
  width: min(360px, calc(100vw - 32px)) !important;
  margin: 0 !important;
  transform: translate(-50%, -50%) !important;
  padding: 22px 24px !important;
  color: #edf0f7 !important;
  background: linear-gradient(160deg, rgb(24 31 50 / 0.98), rgb(13 18 30 / 0.99)) !important;
  border: 1px solid rgb(156 140 255 / 0.45) !important;
  border-radius: 12px !important;
  box-shadow: 0 28px 80px rgb(0 0 0 / 0.72) !important;
}
`;
