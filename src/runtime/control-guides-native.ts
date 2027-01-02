import {
  hostShortcutEntries,
  type ControlGuide,
  type ControlGuideVariant,
} from "./control-guide-types.js";
import {
  gamepadScheme,
  keyboardScheme,
  nativeConsoleAndComputerSpecs,
  touchScheme,
  type NativeGuideSpec,
} from "./control-guides-native-specs.js";

function visualNovelSpec(
  engineName: string,
  gamepadMode: "cursor" | "confirm-arrow" | "ons",
): NativeGuideSpec {
  const gamepad = gamepadMode === "confirm-arrow"
    ? gamepadScheme("手柄方向键用于选择选项，A 键确认、B 键返回或打开菜单。", [{
      title: "选项与对话",
      bindings: [
        {action: "移动选项", keys: ["十字键", "左摇杆"]},
        {action: "确认 / 推进对话", keys: ["A / ×（下）"]},
        {action: "返回 / 游戏菜单", keys: ["B / ○（右）"]},
      ],
    }])
    : gamepadMode === "ons"
      ? gamepadScheme("手柄左摇杆 / 十字键移动光标或选择选项，支持游戏内按键操作。", [{
        title: "指针与选项",
        bindings: [
          {action: "方向选择", keys: ["左摇杆", "十字键"]},
          {action: "确认 / 推进对话", keys: ["A / ×（下）"]},
          {action: "右键菜单 / 返回", keys: ["B / ○（右）"]},
        ],
      }])
      : gamepadScheme("内置手柄虚拟光标：摇杆移动指针，A 键左键点击，B 键右键菜单。", [{
        title: "虚拟光标",
        bindings: [
          {action: "移动指针", keys: ["左摇杆", "十字键"]},
          {action: "减速微调指针", keys: ["按住 LB / L1"]},
          {action: "左键点击 / 推进对话", keys: ["A / ×（下）"]},
          {action: "右键菜单 / 取消", keys: ["B / ○（右）"]},
        ],
      }]);

  return {
    summary: `${engineName} 视觉小说以鼠标点击推进为主，同时支持键盘快捷键、手柄与触屏直点。`,
    schemes: [
      keyboardScheme("鼠标点击画面即可推进剧情与选择选项，键盘支持常用阅读快捷键。", [{
        title: "鼠标与阅读",
        bindings: [
          {action: "推进对话 / 选择", keys: ["鼠标左键", "Enter", "Space"]},
          {action: "打开游戏内菜单 / 取消", keys: ["鼠标右键"]},
          {action: "快进文字", keys: ["按住 Ctrl"], note: "视具体游戏脚本支持"},
          {action: "回看历史对话", keys: ["鼠标滚轮上滚"], note: "视具体游戏脚本支持"},
        ],
      }]),
      gamepad,
      touchScheme("支持直接点击屏幕推进与选择，亦可开启右侧虚拟确认/返回键。", [
        {action: "推进对话 / 选择", keys: ["单指点击画面"]},
        {action: "右键菜单 / 取消", keys: ["虚拟返回键", "双指点击"]},
      ]),
    ],
  };
}

function rpgMakerSpec(label: string, mouse: boolean): NativeGuideSpec {
  return {
    summary: `${label} 经典 RPG 键位：方向键移动，Z / Enter 确认，X 菜单与取消${mouse ? "，并支持鼠标与触屏点击" : ""}。`,
    schemes: [
      keyboardScheme("沿用 RPG Maker 原生键盘操作，方向键移动、确认与取消均支持多组常用键。", [{
        title: "移动与交互",
        bindings: [
          {action: "角色移动", keys: ["↑", "↓", "←", "→"]},
          {action: "确认 / 调查", keys: ["Enter", "Space", "Z"]},
          {action: "取消 / 打开游戏菜单", keys: ["X", "Num 0"], note: "部分作品支持 Shift 奔跑"},
          {action: "奔跑 / 切换速度", keys: ["Shift"]},
          ...(mouse ? [{action: "点击移动 / 菜单", keys: ["鼠标左键", "鼠标右键"]}] : []),
        ],
      }]),
      gamepadScheme("标准手柄已映射方向、确认、取消/菜单及翻页肩键。", [{
        title: "移动与菜单",
        bindings: [
          {action: "角色移动", keys: ["十字键", "左摇杆"]},
          {action: "确认 / 调查", keys: ["A / ×（下）"]},
          {action: "取消 / 游戏菜单", keys: ["B / ○（右）"]},
          {action: "奔跑 / 辅助功能", keys: ["X / □（左）", "Y / △（上）"]},
          {action: "翻页 / 切换角色", keys: ["LB / L1", "RB / R1"]},
        ],
      }]),
      touchScheme(
        mouse ? "可直接点击画面移动与交互，也可开启虚拟手柄。" : "自动提供移动端虚拟方向摇杆与动作按键。",
        [
          {action: "角色移动", keys: mouse ? ["虚拟摇杆", "点击地面"] : ["左侧虚拟摇杆"]},
          {action: "确认 / 菜单", keys: ["A（确认）", "B（取消 / 菜单）"]},
        ],
      ),
    ],
  };
}

function phoneSpec(name: string, keyboardSummary: string, includeVmrpKeys: boolean): NativeGuideSpec {
  return {
    summary: `${name} 功能机按键布局：支持方向键、确认、左右软键与 0–9 / * / # 九宫格数字键盘。`,
    schemes: [
      keyboardScheme(keyboardSummary, [
        {
          title: "导航与软键",
          bindings: [
            {action: "方向键", keys: includeVmrpKeys ? ["↑", "↓", "←", "→", "W", "A", "S", "D"] : ["↑", "↓", "←", "→"]},
            {action: "确认 / OK", keys: ["Enter", "Space"]},
            {action: "左软键", keys: includeVmrpKeys ? ["Q", "["] : ["F1", "Q"]},
            {action: "右软键", keys: includeVmrpKeys ? ["E", "]"] : ["F2", "E"]},
          ],
        },
        {
          title: "数字键盘",
          bindings: [
            {action: "数字 0–9", keys: ["0–9", "小键盘 0–9"]},
            {action: "星号键（*）", keys: ["-", "小键盘 *"]},
            {action: "井号键（#）", keys: ["=", "小键盘 /"]},
            ...(includeVmrpKeys ? [{action: "拨号 / 发送键", keys: ["Tab"]}] : []),
          ],
        },
      ]),
      gamepadScheme("标准手柄已将核心数字键、左右软键与方向映射至肩键与功能键。", [
        {
          title: "导航与软键",
          bindings: [
            {action: "方向移动", keys: ["十字键", "左摇杆"]},
            {action: "确认 / OK", keys: ["A / ×（下）"]},
            {action: "左软键", keys: ["X / □（左）"]},
            {action: "右软键", keys: ["B / ○（右）"]},
          ],
        },
        {
          title: "数字与符号键",
          bindings: [
            {action: "数字 1 / 3 / 7", keys: ["Y / △（上）", "LB / L1", "RB / R1"]},
            {action: "数字 9 / 0", keys: ["LT / L2", "RT / R2"]},
            {action: "* / # 键", keys: includeVmrpKeys ? ["Select", "Start"] : ["L3", "R3"]},
          ],
        },
      ]),
      touchScheme("移动端内置专属功能机九宫格与方向虚拟键盘。", [
        {action: "功能机键盘", keys: ["触屏方向键", "左右软键", "0–9 / * / #"]},
      ]),
    ],
  };
}

const nativeSpecs: Readonly<Record<string, NativeGuideSpec>> = {
  ...nativeConsoleAndComputerSpecs,
  kirikiri2: visualNovelSpec("KiriKiri2", "cursor"),
  tyranoscript: visualNovelSpec("TyranoScript", "cursor"),
  onscripter_yuri: visualNovelSpec("ONScripter", "ons"),
  siglus: visualNovelSpec("Siglus / RealLive / AVG32", "cursor"),
  ethornell: visualNovelSpec("BGI / Ethornell", "cursor"),
  catsystem2_web: visualNovelSpec("CatSystem2", "cursor"),
  artemis: visualNovelSpec("Artemis Engine", "cursor"),
  yuris: visualNovelSpec("YU-RIS", "cursor"),
  renpy_web: visualNovelSpec("Ren'Py", "confirm-arrow"),
  cmvs: visualNovelSpec("CMVS", "cursor"),
  systemnnn: visualNovelSpec("SystemNNN", "cursor"),
  xsystem4: visualNovelSpec("AliceSoft System 4", "cursor"),
  xsystem35: visualNovelSpec("AliceSoft System 3.5", "cursor"),
  system3: visualNovelSpec("AliceSoft System 3", "cursor"),
  rfvp: visualNovelSpec("FVP / Favorite", "cursor"),
  ai5: visualNovelSpec("AI5WIN", "cursor"),
  openshiina: visualNovelSpec("椎名里绪（ShiinaRio）", "cursor"),
  softpal: visualNovelSpec("Softpal", "cursor"),
  livenyan: visualNovelSpec("LiveMaker", "cursor"),
  qlie: visualNovelSpec("QLIE", "cursor"),
  n2system: visualNovelSpec("N2System", "cursor"),
  majiro: visualNovelSpec("Majiro", "cursor"),
  opennexas: visualNovelSpec("NeXAS", "cursor"),
  "rpgmaker:RPG2000": rpgMakerSpec("RPG Maker 2000", false),
  "rpgmaker:RPG2003": rpgMakerSpec("RPG Maker 2003", false),
  "rpgmaker:RPGXP": rpgMakerSpec("RPG Maker XP", false),
  "rpgmaker:RPGVX": rpgMakerSpec("RPG Maker VX", false),
  "rpgmaker:RPGVXACE": rpgMakerSpec("RPG Maker VX Ace", false),
  "rpgmaker:RPGMV": rpgMakerSpec("RPG Maker MV", true),
  "rpgmaker:RPGMZ": rpgMakerSpec("RPG Maker MZ", true),
  j2me: phoneSpec("Java ME（J2ME）", "支持方向键、确认、左右软键与数字键，适配经典手机游戏。", false),
  vmrp: phoneSpec("冒泡（MRP / VMRP）", "支持方向键或 WASD、Enter/空格确认、Q/E 左右软键与 0–9 / - / = 数字键盘。", true),
  eka2l1: {
    summary: "Symbian S60（EKA2L1）支持功能机方向键、确认、左右软键、九宫格数字键、手柄映射，以及 S60v5 触屏点击。",
    schemes: [
      keyboardScheme("支持方向键 / WASD、Enter / 空格确认、Q / E 左右软键、0–9 / - / = 数字键；S60v5 触屏游戏支持鼠标左键直接点击。", [
        {
          title: "导航与软键",
          bindings: [
            {action: "方向键", keys: ["↑", "↓", "←", "→", "W", "A", "S", "D"]},
            {action: "确认 / OK", keys: ["Enter", "Space"]},
            {action: "左软键", keys: ["Q", "["]},
            {action: "右软键", keys: ["E", "]"]},
            {action: "清除 / 退格", keys: ["Backspace"]},
          ],
        },
        {
          title: "数字与扩展键",
          bindings: [
            {action: "数字 0–9", keys: ["0–9", "小键盘 0–9"]},
            {action: "星号键（*）", keys: ["-", "小键盘 *"]},
            {action: "井号键（#）", keys: ["=", "小键盘 /"]},
            {action: "拨号键 / 左 Ctrl", keys: ["Tab", "Ctrl"], note: "部分 SDL 移植游戏使用左 Ctrl 作为加速/技能键"},
            {action: "触屏点击（S60v5）", keys: ["鼠标左键"]},
          ],
        },
      ]),
      gamepadScheme("标准手柄按 1 对 1 映射方向键、OK、左右软键、常用数字键与 * / #。", [
        {
          title: "导航与软键",
          bindings: [
            {action: "方向移动", keys: ["十字键", "左摇杆"]},
            {action: "确认 / OK", keys: ["A / ×（下）"]},
            {action: "右软键", keys: ["B / ○（右）"]},
            {action: "左软键", keys: ["X / □（左）"]},
          ],
        },
        {
          title: "数字与符号键",
          bindings: [
            {action: "数字 5 / 1 / 3", keys: ["Y / △（上）", "LB / L1", "RB / R1"]},
            {action: "数字 7 / 9", keys: ["LT / L2", "RT / R2"]},
            {action: "* / # 键", keys: ["Select", "Start"]},
          ],
        },
      ]),
      touchScheme("移动端内置 S60 虚拟功能机键盘，S60v5 触屏游戏亦可直接点触画面。", [
        {action: "功能机虚拟键盘", keys: ["触屏方向键", "左右软键", "0–9 / * / #"]},
        {action: "触屏交互（S60v5）", keys: ["直接点触画面"]},
      ]),
    ],
  },
};

export function nativeControlGuide(
  coreId: string,
  engine: string | undefined,
  shortcuts: readonly ("PAUSE" | "MENU")[] | undefined,
): ControlGuide {
  const hostShortcuts = hostShortcutEntries(shortcuts);
  const spec = (engine ? nativeSpecs[`${coreId}:${engine}`] : undefined) ?? nativeSpecs[coreId];
  if (!spec) {
    throw new Error(`CONTROL_GUIDE_MISSING:${coreId}${engine ? `:${engine}` : ""}`);
  }
  const variant: ControlGuideVariant = {
    summary: spec.summary,
    schemes: spec.schemes,
    ...(hostShortcuts.length ? {hostShortcuts} : {}),
    ...(spec.notes?.length ? {notes: spec.notes} : {}),
  };
  return variant;
}
