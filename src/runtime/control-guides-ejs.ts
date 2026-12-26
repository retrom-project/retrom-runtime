import {createRetromDefaultControls} from "../providers/emulatorjs/default-controls.js";
import {
  hostShortcutEntries,
  type ControlBindingEntry,
  type ControlGroup,
  type ControlGuide,
  type ControlGuideVariant,
  type ControlScheme,
} from "./control-guide-types.js";
import {
  defaultSystem,
  ejsCoreProfiles,
  handheldTwoButton,
  segaTwoButtonProfile,
  snesProfile,
  twoButtonNintendo,
  type EjsProfile,
  type SlotAction,
} from "./control-guides-ejs-profiles.js";

const keyLabels: Readonly<Record<string, string>> = {
  "up arrow": "↑",
  "down arrow": "↓",
  "left arrow": "←",
  "right arrow": "→",
  "numpad 1": "小键盘 1",
  "numpad 2": "小键盘 2",
  "numpad 3": "小键盘 3",
  "numpad 5": "小键盘 5",
};

const padLabels: Readonly<Record<string, string>> = {
  BUTTON_1: "A / ×（下）",
  BUTTON_2: "B / ○（右）",
  BUTTON_3: "X / □（左）",
  BUTTON_4: "Y / △（上）",
  SELECT: "Select / View",
  START: "Start / Menu",
  LEFT_TOP_SHOULDER: "LB / L1",
  RIGHT_TOP_SHOULDER: "RB / R1",
  LEFT_BOTTOM_SHOULDER: "LT / L2",
  RIGHT_BOTTOM_SHOULDER: "RT / R2",
  LEFT_STICK: "L3",
  RIGHT_STICK: "R3",
};

function formatKey(raw: string): string {
  return keyLabels[raw] ?? raw.toUpperCase();
}

function formatPad(raw: string): string {
  return padLabels[raw] ?? raw;
}

function mapSlotEntries(
  slots: readonly SlotAction[],
  lookup: (slot: number) => string | undefined,
  format: (raw: string) => string,
): ControlBindingEntry[] {
  const result: ControlBindingEntry[] = [];
  for (const item of slots) {
    const raw = lookup(item.slot);
    if (!raw) {continue;}
    result.push({
      action: item.action,
      keys: [format(raw)],
      ...(item.note ? {note: item.note} : {}),
    });
  }
  return result;
}

function buildKeyboardScheme(coreId: string, gameUrl: string, profile: EjsProfile): ControlScheme {
  const controls = createRetromDefaultControls(coreId, gameUrl);
  const p1 = controls[0];
  const p2 = controls[1];
  const groups: ControlGroup[] = [];

  if (profile.computerKeyboard) {
    groups.push({
      title: "原机键盘与指针",
      bindings: [
        {action: "原机字符 / 功能键", keys: ["物理键盘直通"], note: "直接按游戏原版键位操作"},
        ...(profile.mouseSupport ? [{action: "指针 / 点击", keys: ["鼠标左键", "鼠标右键"]}] : []),
      ],
    });
  }

  const moveKeys = [4, 6, 5, 7].map((slot) => formatKey(p1[slot]?.value ?? "")).filter(Boolean);
  const systemBindings = mapSlotEntries(profile.system ?? defaultSystem, (slot) => p1[slot]?.value, formatKey);
  groups.push({
    title: profile.computerKeyboard ? "虚拟摇杆（1P 键盘）" : "方向与系统",
    bindings: [{action: "方向移动", keys: moveKeys}, ...systemBindings],
  });

  const actionBindings = mapSlotEntries(profile.actions, (slot) => p1[slot]?.value, formatKey);
  if (profile.mouseSupport && !profile.computerKeyboard) {
    actionBindings.push({action: "下屏触控 / 指针", keys: ["鼠标左键"]});
  }
  if (actionBindings.length > 0) {
    groups.push({title: "动作按键", bindings: actionBindings});
  }

  if (profile.p2Keyboard) {
    const p2Move = [4, 5, 6, 7].map((slot) => formatKey(p2[slot]?.value ?? "")).filter(Boolean);
    const p2Actions = mapSlotEntries(profile.actions, (slot) => p2[slot]?.value, formatKey);
    const p2Start = p2[3]?.value ? [{action: "2P 开始", keys: [formatKey(p2[3].value)]}] : [];
    groups.push({
      title: "本地 2P（键盘）",
      bindings: [{action: "2P 方向", keys: p2Move}, ...p2Actions, ...p2Start],
    });
  }

  const summary = profile.shoulders?.length
    ? "键盘预设了核心方向、系统与主动作键；肩键或进阶按键可在播放器「模拟器设置」中自定义。"
    : profile.computerKeyboard
      ? "可直接输入原机键盘按键，同时支持用 WASD / J / K / L / I 模拟 1P 摇杆。"
      : "默认使用 WASD 移动，J / K / L / I 对应动作键，1 开始、5 选择/投币。";

  return {device: "keyboard", label: "键盘", summary, groups};
}

function buildGamepadScheme(coreId: string, gameUrl: string, profile: EjsProfile): ControlScheme {
  const p1 = createRetromDefaultControls(coreId, gameUrl)[0];
  const systemBindings = mapSlotEntries(profile.system ?? defaultSystem, (slot) => p1[slot]?.value2, formatPad);
  const groups: ControlGroup[] = [
    {title: "方向与系统", bindings: [{action: "方向移动", keys: ["十字键", "左摇杆"]}, ...systemBindings]},
  ];

  const actionBindings = mapSlotEntries(profile.actions, (slot) => p1[slot]?.value2, formatPad);
  if (actionBindings.length > 0) {
    groups.push({title: "动作按键", bindings: actionBindings});
  }

  const extraBindings = mapSlotEntries(profile.shoulders ?? [], (slot) => p1[slot]?.value2, formatPad);
  if (profile.analog === "both") {
    extraBindings.push({action: "右摇杆 / 视角", keys: ["右摇杆"]});
  } else if (profile.analog === "c-buttons") {
    extraBindings.push({action: "C 方向键", keys: ["右摇杆"]});
  }
  if (extraBindings.length > 0) {
    groups.push({title: "肩键与摇杆", bindings: extraBindings});
  }

  return {
    device: "gamepad",
    label: "手柄",
    summary: "连接 Xbox、PlayStation、Switch 等标准布局手柄后即插即用。",
    groups,
  };
}

function buildTouchScheme(profile: EjsProfile): ControlScheme {
  const actionNames = profile.actions.slice(0, 6).map((item) => item.action.replace(/（[^）]*）/gu, ""));
  const bindings: ControlBindingEntry[] = [
    {action: "方向控制", keys: ["左侧虚拟摇杆 / 十字键"]},
    {action: "动作按键", keys: actionNames.length ? actionNames : ["右侧虚拟按键"]},
  ];
  if (profile.shoulders?.length) {
    bindings.push({action: "肩键", keys: profile.shoulders.map((item) => item.action.replace(/（[^）]*）/gu, ""))});
  }
  if (profile.touchNote) {
    bindings.push({action: "触控屏操作", keys: ["直接点击画面"], note: profile.touchNote});
  }
  bindings.push({action: "显示 / 隐藏手柄", keys: ["播放器顶栏手柄图标"]});
  return {
    device: "touch",
    label: "触屏",
    summary: profile.touchLayoutSummary ?? "移动端自动显示适配该主机的虚拟手柄，可在顶部工具栏随时切换。",
    groups: [{title: "触控操作", bindings}],
  };
}

function buildVariant(
  coreId: string,
  gameUrl: string,
  profile: EjsProfile,
  hostShortcuts: readonly ControlBindingEntry[],
): ControlGuideVariant {
  const notes = [
    ...(profile.notes ?? []),
    "在运行中打开「更多操作 → 模拟器设置」可随时调整按键映射。",
  ];
  return {
    summary: profile.summary,
    schemes: [
      buildKeyboardScheme(coreId, gameUrl, profile),
      buildGamepadScheme(coreId, gameUrl, profile),
      buildTouchScheme(profile),
    ],
    ...(hostShortcuts.length ? {hostShortcuts} : {}),
    notes,
  };
}

export function emulatorJsControlGuide(
  coreId: string,
  platformIds: readonly string[],
  shortcuts: readonly ("PAUSE" | "MENU")[] | undefined,
): ControlGuide {
  const hostShortcuts = hostShortcutEntries(shortcuts);
  const profile = ejsCoreProfiles[coreId] ?? twoButtonNintendo;
  const base = buildVariant(coreId, "game.bin", profile, hostShortcuts);
  const byPlatform: Record<string, ControlGuideVariant> = {};

  if (coreId === "genesis_plus_gx") {
    for (const [platform, url] of [["gamegear", "game.gg"], ["sg1000", "game.sg"], ["multivision", "game.sg"]] as const) {
      if (platformIds.includes(platform)) {
        byPlatform[platform] = buildVariant(coreId, url, segaTwoButtonProfile, hostShortcuts);
      }
    }
  }
  if (coreId === "mgba" && platformIds.includes("gbc")) {
    byPlatform.gbc = buildVariant(coreId, "game.gbc", handheldTwoButton, hostShortcuts);
  }
  if (coreId === "puae" && platformIds.includes("amigacd32")) {
    byPlatform.amigacd32 = buildVariant(coreId, "game.cue", {
      ...snesProfile,
      summary: "Amiga CD32 七键手柄布局（红 / 蓝 / 绿 / 黄、L / R 与 Play）。",
      actions: [
        {slot: 0, action: "红键（确认 / 射击）"}, {slot: 8, action: "蓝键（跳跃 / 取消）"},
        {slot: 1, action: "绿键"}, {slot: 9, action: "黄键"},
      ],
      system: [{slot: 3, action: "Play / 暂停"}],
      p2Keyboard: false,
    }, hostShortcuts);
  }
  if (coreId === "cap32" && platformIds.includes("gx4000")) {
    byPlatform.gx4000 = buildVariant(coreId, "game.cpr", {
      summary: "Amstrad GX4000 双火键手柄布局。",
      actions: [{slot: 8, action: "Fire 1"}, {slot: 0, action: "Fire 2"}],
      system: [{slot: 3, action: "Start"}],
    }, hostShortcuts);
  }

  return Object.keys(byPlatform).length > 0 ? {...base, byPlatform} : base;
}
