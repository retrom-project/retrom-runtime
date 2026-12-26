import type {ControlBindingEntry, ControlScheme} from "./control-guide-types.js";

export type NativeGuideSpec = {
  summary: string;
  schemes: readonly ControlScheme[];
  notes?: readonly string[];
};

export function keyboardScheme(summary: string, groups: ControlScheme["groups"]): ControlScheme {
  return {device: "keyboard", label: "键盘", summary, groups};
}

export function gamepadScheme(summary: string, groups: ControlScheme["groups"]): ControlScheme {
  return {device: "gamepad", label: "手柄", summary, groups};
}

export function touchScheme(summary: string, bindings: readonly ControlBindingEntry[]): ControlScheme {
  return {device: "touch", label: "触屏", summary, groups: [{title: "触控操作", bindings}]};
}

function mameMachineSpec(
  summary: string,
  gamepadBindings: readonly ControlBindingEntry[],
  computerKeyboard: boolean,
): NativeGuideSpec {
  return {
    summary,
    schemes: [
      keyboardScheme(
        computerKeyboard ? "支持物理键盘直接输入原机按键。" : "方向键与空格/回车/Ctrl/Alt 等按键对应原机手柄。",
        [{
          title: computerKeyboard ? "原机键盘" : "主机键盘映射",
          bindings: [
            {action: "方向 / 字符按键", keys: computerKeyboard ? ["物理键盘直通"] : ["↑", "↓", "←", "→"]},
            {action: "常用动作 / 确认", keys: ["Space", "Enter", "Ctrl", "Alt"]},
          ],
        }],
      ),
      gamepadScheme("手柄已按该机型常用键位预映射。", [{title: "手柄操作", bindings: gamepadBindings}]),
      touchScheme("移动端提供适配该机型的触屏虚拟按键。", [{action: "触屏操作", keys: ["左侧虚拟方向", "右侧虚拟按键"]}]),
    ],
  };
}

export const nativeConsoleAndComputerSpecs: Readonly<Record<string, NativeGuideSpec>> = {
  wolf_web: {
    summary: "WOLF RPG Editor 经典键位：方向键移动，Z / Enter 确认，X / C 取消与菜单。",
    schemes: [
      keyboardScheme("支持方向键与 Z / X / C / Shift 等原生 WOLF RPG 键位。", [{
        title: "移动与交互",
        bindings: [
          {action: "角色移动", keys: ["↑", "↓", "←", "→"]},
          {action: "确认 / 对话", keys: ["Z", "Enter", "Space"]},
          {action: "取消 / 菜单", keys: ["X", "C"]},
          {action: "冲刺 / 辅助键", keys: ["Shift", "A", "S"]},
        ],
      }]),
      gamepadScheme("标准手柄支持方向、确认、菜单与肩键扩展。", [{
        title: "手柄操作",
        bindings: [
          {action: "角色移动", keys: ["十字键", "左摇杆"]},
          {action: "确认 / 取消", keys: ["A / ×（下）", "B / ○（右）"]},
          {action: "辅助 / 菜单", keys: ["X / □（左）", "Y / △（上）"]},
        ],
      }]),
      touchScheme("移动端自动提供虚拟方向摇杆与动作键。", [{action: "触屏手柄", keys: ["左侧虚拟摇杆", "A / B / X / Y", "L / R"]}]),
    ],
  },
  fake08: {
    summary: "PICO-8 幻想主机：方向键移动，Z / X 对应 O / X 双动作键，Enter 打开内置菜单。",
    schemes: [
      keyboardScheme("PICO-8 标准双键布局。", [{
        title: "基础控制",
        bindings: [
          {action: "方向移动", keys: ["↑", "↓", "←", "→"]},
          {action: "O 键（动作 1）", keys: ["Z"]},
          {action: "X 键（动作 2）", keys: ["X"]},
          {action: "暂停 / 游戏内菜单", keys: ["Enter"]},
        ],
      }]),
      gamepadScheme("标准手柄映射十字键/左摇杆与 A / B / Start。", [{
        title: "手柄控制",
        bindings: [
          {action: "方向移动", keys: ["十字键", "左摇杆"]},
          {action: "O 键 / X 键", keys: ["A / ×（下）", "B / ○（右）"]},
          {action: "游戏内菜单", keys: ["Start / Menu"]},
        ],
      }]),
      touchScheme("移动端提供双动作键与菜单按钮虚拟手柄。", [{action: "触屏控制", keys: ["左侧虚拟摇杆", "A / B 双键", "菜单键"]}]),
    ],
  },
  tic80: {
    summary: "TIC-80 幻想主机：方向键搭配 Z / X / A / S 四动作键。",
    schemes: [
      keyboardScheme("TIC-80 标准四动作键布局。", [{
        title: "基础控制",
        bindings: [
          {action: "方向移动", keys: ["↑", "↓", "←", "→"]},
          {action: "A / B 动作键", keys: ["Z", "X"]},
          {action: "X / Y 动作键", keys: ["A", "S"]},
        ],
      }]),
      gamepadScheme("标准手柄对应四动作键与方向控制。", [{
        title: "手柄控制",
        bindings: [
          {action: "方向移动", keys: ["十字键", "左摇杆"]},
          {action: "A / B / X / Y", keys: ["A / ×", "B / ○", "X / □", "Y / △"]},
        ],
      }]),
      touchScheme("移动端提供标准四键虚拟手柄。", [{action: "触屏控制", keys: ["左侧虚拟摇杆", "A / B / X / Y"]}]),
    ],
  },
  wasm4: {
    summary: "WASM-4 幻想主机：方向键配合 X / Z 双动作键，部分作品支持鼠标点击。",
    schemes: [
      keyboardScheme("WASM-4 原生双键布局。", [{
        title: "基础控制",
        bindings: [
          {action: "方向移动", keys: ["↑", "↓", "←", "→"]},
          {action: "按键 1 / 按键 2", keys: ["X", "Z"]},
          {action: "鼠标操作（视作品支持）", keys: ["鼠标左键", "鼠标右键"]},
        ],
      }]),
      gamepadScheme("标准手柄映射方向与 A / B 双动作键。", [{
        title: "手柄控制",
        bindings: [
          {action: "方向移动", keys: ["十字键", "左摇杆"]},
          {action: "按键 1 / 按键 2", keys: ["A / ×（下）", "B / ○（右）"]},
        ],
      }]),
      touchScheme("移动端提供双键虚拟手柄，并支持画面触控。", [{action: "触屏控制", keys: ["左侧虚拟摇杆", "A / B 双键"]}]),
    ],
  },
  mame_arcade: {
    summary: "MAME 街机布局与 FBNeo 保持一致：WASD 方向、J / K / L / I / U / O 动作键、5 投币、1 开始。",
    schemes: [
      keyboardScheme("键盘默认映射 1P 方向、6 动作键、投币与开始。", [
        {title: "方向与投币", bindings: [
          {action: "摇杆方向", keys: ["W", "A", "S", "D"]},
          {action: "投币（Coin）", keys: ["5"]},
          {action: "开始（1P Start）", keys: ["1"]},
        ]},
        {title: "动作按键", bindings: [
          {action: "按键 1 / 按键 2", keys: ["J", "K"]},
          {action: "按键 3 / 按键 4", keys: ["L", "I"]},
          {action: "按键 5 / 按键 6", keys: ["U", "O"]},
        ]},
      ]),
      gamepadScheme("标准手柄按街机按钮物理位置映射，支持六键与投币/开始。", [
        {title: "方向与系统", bindings: [
          {action: "摇杆方向", keys: ["十字键", "左摇杆"]},
          {action: "投币（Coin）", keys: ["Select / View"]},
          {action: "开始（Start）", keys: ["Start / Menu"]},
        ]},
        {title: "动作按键", bindings: [
          {action: "按键 1 / 按键 2", keys: ["A / ×（下）", "B / ○（右）"]},
          {action: "按键 3 / 按键 4", keys: ["X / □（左）", "Y / △（上）"]},
          {action: "按键 5 / 按键 6", keys: ["LB / L1", "RB / R1"]},
        ]},
      ]),
      touchScheme("移动端自动显示街机虚拟摇杆与动作键布局。", [{action: "方向与动作", keys: ["左侧虚拟摇杆", "右侧街机动作键", "投币 / 开始"]}]),
    ],
  },
  mame_apple2: mameMachineSpec("Apple II（MAME）支持原机键盘与双键摇杆操作。", [
    {action: "摇杆方向", keys: ["左摇杆", "十字键"]},
    {action: "按键 0 / 按键 1", keys: ["A / ×（下）", "B / ○（右）"]},
    {action: "Space / Enter", keys: ["X / □（左）", "Y / △（上）"]},
  ], true),
  mame_apple2e: mameMachineSpec("Apple IIe（MAME）支持原机键盘与双键摇杆操作。", [
    {action: "摇杆方向", keys: ["左摇杆", "十字键"]},
    {action: "按键 0 / 按键 1", keys: ["A / ×（下）", "B / ○（右）"]},
    {action: "Space / Enter", keys: ["X / □（左）", "Y / △（上）"]},
  ], true),
  mame_atom: mameMachineSpec("Acorn Atom 支持原机键盘及手柄方向/空格/回车映射。", [
    {action: "方向移动", keys: ["十字键", "左摇杆"]},
    {action: "Space / Return", keys: ["A / ×（下）", "B / ○（右）"]},
    {action: "Shift / Ctrl", keys: ["LB / L1", "RB / R1"]},
  ], true),
  mame_coleco: mameMachineSpec("ColecoVision（MAME）摇杆与双动作键布局。", [
    {action: "方向移动", keys: ["十字键", "左摇杆"]},
    {action: "左右动作键", keys: ["A / ×（下）", "B / ○（右）"]},
    {action: "数字键 1 / 2", keys: ["Start", "Select"]},
  ], false),
  mame_pv1000: mameMachineSpec("Casio PV-1000 方向键与双动作键布局。", [
    {action: "方向移动", keys: ["十字键", "左摇杆"]},
    {action: "动作键 1 / 2", keys: ["A / ×（下）", "B / ○（右）"]},
    {action: "Select / Start", keys: ["Select", "Start"]},
  ], false),
  mame_sg1000: mameMachineSpec("Sega SG-1000（MAME）方向键与双动作键布局。", [
    {action: "方向移动", keys: ["十字键", "左摇杆"]},
    {action: "动作键 1 / 2", keys: ["A / ×（下）", "B / ○（右）"]},
    {action: "开始 / 1", keys: ["Start"]},
  ], false),
  ppsspp: {
    summary: "PlayStation Portable（PPSSPP）掌机布局：含十字键、摇杆、× / ○ / □ / △ 与 L / R 肩键。",
    schemes: [
      keyboardScheme("方向键对应十字键，I / J / K / L 对应摇杆，Z / X / A / S 对应四动作键。", [
        {title: "方向与摇杆", bindings: [
          {action: "十字键", keys: ["↑", "↓", "←", "→"]},
          {action: "类比摇杆", keys: ["I", "J", "K", "L"]},
          {action: "Start / Select", keys: ["Space", "V"]},
        ]},
        {title: "动作与肩键", bindings: [
          {action: "× / ○", keys: ["Z", "X"]},
          {action: "□ / △", keys: ["A", "S"]},
          {action: "L / R 肩键", keys: ["Q", "W"]},
        ]},
      ]),
      gamepadScheme("标准手柄 1:1 映射 PSP 按键与左类比摇杆。", [
        {title: "方向与摇杆", bindings: [
          {action: "类比摇杆 / 十字键", keys: ["左摇杆", "十字键"]},
          {action: "Select / Start", keys: ["Select / View", "Start / Menu"]},
        ]},
        {title: "动作与肩键", bindings: [
          {action: "× / ○", keys: ["A / ×（下）", "B / ○（右）"]},
          {action: "□ / △", keys: ["X / □（左）", "Y / △（上）"]},
          {action: "L / R 肩键", keys: ["LB / L1", "RB / R1"]},
        ]},
      ]),
      touchScheme("移动端提供专属 PSP 虚拟手柄（含摇杆、× / ○ / □ / △、L / R）。", [{action: "PSP 虚拟手柄", keys: ["十字键", "模拟摇杆", "× ○ □ △", "L / R"]}]),
    ],
  },
  dolphin: {
    summary: "Nintendo GameCube（Dolphin）完整手柄布局，支持主摇杆、C 摇杆、十字键、A/B/X/Y 与模拟 L/R/Z 键。",
    schemes: [
      keyboardScheme("键盘默认映射 GameCube 主摇杆、C 摇杆、十字键、动作键与肩键。", [
        {title: "方向与摇杆", bindings: [
          {action: "主模拟摇杆", keys: ["W", "A", "S", "D"]},
          {action: "C 摇杆", keys: ["I", "J", "K", "L"]},
          {action: "十字键", keys: ["↑", "↓", "←", "→"]},
          {action: "Start", keys: ["Enter"]},
        ]},
        {title: "动作与肩键", bindings: [
          {action: "A / B / X / Y", keys: ["X", "Z", "V", "B"]},
          {action: "L / R / Z 肩键", keys: ["Q", "E", "C"]},
        ]},
      ]),
      gamepadScheme("标准手柄 1:1 映射 GameCube 双摇杆、十字键、A / B / X / Y、模拟扳机 L / R 与右肩键 Z。", [
        {title: "摇杆与方向", bindings: [
          {action: "主模拟摇杆 / C 摇杆", keys: ["左摇杆", "右摇杆"]},
          {action: "十字键", keys: ["十字键"]},
          {action: "Start", keys: ["Start / Menu"]},
        ]},
        {title: "动作与肩键", bindings: [
          {action: "A / B / X / Y", keys: ["A / ×（下）", "B / ○（右）", "X / □（左）", "Y / △（上）"]},
          {action: "模拟 L / R 扳机", keys: ["LT / L2", "RT / R2"]},
          {action: "Z 肩键", keys: ["RB / R1"]},
        ]},
      ]),
      touchScheme("建议使用键盘或标准手柄游玩 Nintendo GameCube 游戏。", [
        {action: "标准手柄", keys: ["双摇杆", "十字键", "A B X Y", "LT RT RB"]},
      ]),
    ],
  },
  pcsx2: {
    summary: "PlayStation 2（PCSX2）DualShock 2 完整布局，支持双人标准手柄与键盘映射。",
    schemes: [
      keyboardScheme("键盘默认映射 1P DualShock 2 十字键、左摇杆、动作键与肩键。", [
        {title: "方向与系统", bindings: [
          {action: "十字键", keys: ["↑", "↓", "←", "→"]},
          {action: "左模拟摇杆", keys: ["I", "J", "K", "L"]},
          {action: "Start / Select", keys: ["Enter", "Backspace"]},
        ]},
        {title: "动作与肩键", bindings: [
          {action: "× / ○ / □ / △", keys: ["Z", "X", "A", "S"]},
          {action: "L1 / R1 / L2 / R2", keys: ["Q", "W", "1", "2"]},
          {action: "L3 / R3", keys: ["C", "V"]},
        ]},
      ]),
      gamepadScheme("1:1 映射 DualShock 2 双摇杆、十字键、× / ○ / □ / △ 与 L1–R2 / L3–R3（支持 1P/2P）。", [
        {title: "基础与摇杆", bindings: [
          {action: "左 / 右模拟摇杆", keys: ["左摇杆", "右摇杆"]},
          {action: "十字键", keys: ["十字键"]},
          {action: "Select / Start", keys: ["Select / View", "Start / Menu"]},
        ]},
        {title: "动作与肩键", bindings: [
          {action: "× / ○ / □ / △", keys: ["A / ×", "B / ○", "X / □", "Y / △"]},
          {action: "L1 / R1 / L2 / R2", keys: ["LB / L1", "RB / R1", "LT / L2", "RT / R2"]},
          {action: "L3 / R3", keys: ["左摇杆按压", "右摇杆按压"]},
        ]},
      ]),
      touchScheme("3D PS2 游戏建议连接实体标准手柄游玩。", [{action: "实体手柄", keys: ["推荐使用标准双摇杆手柄"]}]),
    ],
  },
  play: {
    summary: "PlayStation 2（Play!）DualShock 2 完整布局，推荐使用标准双手柄游玩。",
    schemes: [
      keyboardScheme("键盘默认映射 DualShock 2 方向与动作键。", [
        {title: "方向与系统", bindings: [
          {action: "十字键", keys: ["↑", "↓", "←", "→"]},
          {action: "Start / Select", keys: ["Enter", "Backspace"]},
        ]},
        {title: "动作与肩键", bindings: [
          {action: "× / ○ / □ / △", keys: ["Z", "X", "A", "S"]},
          {action: "L1 / R1 / L2 / R2", keys: ["1", "3", "2", "4"]},
        ]},
      ]),
      gamepadScheme("完整支持 DualShock 2 双摇杆、× / ○ / □ / △ 与 L1–R2 / L3–R3。", [
        {title: "基础与摇杆", bindings: [
          {action: "左 / 右模拟摇杆", keys: ["左摇杆", "右摇杆"]},
          {action: "十字键", keys: ["十字键"]},
          {action: "Select / Start", keys: ["Select / View", "Start / Menu"]},
        ]},
        {title: "动作与肩键", bindings: [
          {action: "× / ○ / □ / △", keys: ["A / ×", "B / ○", "X / □", "Y / △"]},
          {action: "L1 / R1 / L2 / R2", keys: ["LB / L1", "RB / R1", "LT / L2", "RT / R2"]},
        ]},
      ]),
      touchScheme("移动端可开启基础虚拟手柄，复杂 3D 动作游戏建议连接实体手柄。", [{action: "触屏手柄", keys: ["虚拟摇杆", "基础动作键"]}]),
    ],
  },
  openbor: {
    summary: "OpenBOR 横版清关动作引擎：方向键移动，A / S / D / F / Z / X 对应攻击、跳跃与必杀。",
    schemes: [
      keyboardScheme("OpenBOR 默认 1P 键盘键位，可在游戏内 Options 中重新绑定。", [{
        title: "动作与系统",
        bindings: [
          {action: "方向移动", keys: ["↑", "↓", "←", "→"]},
          {action: "攻击 1 / 跳跃 / 必杀", keys: ["A", "D", "S"]},
          {action: "攻击 2 / 3 / 4", keys: ["F", "Z", "X"]},
          {action: "确认 / 开始", keys: ["Enter"]},
        ],
      }]),
      gamepadScheme("标准手柄已直接映射至 OpenBOR 默认 1P 动作键。", [{
        title: "手柄操作",
        bindings: [
          {action: "方向移动", keys: ["十字键", "左摇杆"]},
          {action: "攻击 1 / 必杀 / 跳跃", keys: ["A / ×（下）", "B / ○（右）", "X / □（左）"]},
          {action: "扩展攻击键", keys: ["Y / △（上）", "LB / L1", "RB / R1"]},
          {action: "开始 / 返回", keys: ["Start / Menu", "Select / View"]},
        ],
      }]),
      touchScheme("移动端自动显示动作虚拟手柄。", [{action: "触屏控制", keys: ["左侧虚拟摇杆", "A / B / X / Y", "L / R"]}]),
    ],
  },
  nxengine: {
    summary: "洞窟物语（NXEngine）专用键位：方向键移动、Z 跳跃、X 射击、A / S 切换武器、Q 打开背包。",
    schemes: [
      keyboardScheme("沿用洞窟物语经典 PC 键位。", [{
        title: "移动与战斗",
        bindings: [
          {action: "移动 / 调查（下键）", keys: ["↑", "↓", "←", "→"]},
          {action: "跳跃 / 确认", keys: ["Z", "Enter"]},
          {action: "射击 / 取消", keys: ["X"]},
          {action: "切换武器", keys: ["A", "S"]},
          {action: "物品栏 / 地图", keys: ["Q", "W"]},
        ],
      }]),
      gamepadScheme("标准手柄已适配洞窟物语全部操作。", [{
        title: "手柄操作",
        bindings: [
          {action: "移动 / 调查", keys: ["十字键", "左摇杆"]},
          {action: "跳跃 / 射击", keys: ["A / ×（下）", "B / ○（右）"]},
          {action: "切换武器", keys: ["LB / L1", "RB / R1"]},
          {action: "物品栏 / 地图", keys: ["Start / Y", "X / □（左）"]},
        ],
      }]),
      touchScheme("移动端提供洞窟物语专用动作虚拟手柄。", [{action: "触屏控制", keys: ["左侧虚拟摇杆", "A（跳跃）", "B（射击）", "L / R（切武器）"]}]),
    ],
  },
  gbe_plus: {
    summary: "Pokémon Mini（GBE+）掌机布局：方向键、A / B / C 键、摇动感应与电源键。",
    schemes: [
      keyboardScheme("键盘映射 Pokémon Mini 全按键（含摇动感应）。", [{
        title: "掌机按键",
        bindings: [
          {action: "方向键", keys: ["↑", "↓", "←", "→"]},
          {action: "A / B / C 键", keys: ["Z", "X", "D"]},
          {action: "摇动机身（Shake）", keys: ["C"]},
          {action: "电源 / 菜单（Power）", keys: ["Space"]},
        ],
      }]),
      gamepadScheme("手柄映射含摇动感应（LB）与电源键（Select）。", [{
        title: "手柄控制",
        bindings: [
          {action: "方向键", keys: ["十字键", "左摇杆"]},
          {action: "A / B / C 键", keys: ["A / ×（下）", "B / ○（右）", "X / □（左）"]},
          {action: "摇动机身 / 电源", keys: ["LB / L1", "Select / View"]},
        ],
      }]),
      touchScheme("移动端提供含 C 键、摇动与电源按钮的专属迷你掌机布局。", [{action: "触屏控制", keys: ["虚拟方向键", "A / B / C", "摇动", "电源"]}]),
    ],
  },
  px68k: {
    summary: "Sharp X68000（PX68K）支持双火键摇杆（Z / X）与原机完整键盘输入。",
    schemes: [
      keyboardScheme("方向键与 Z / X 模拟摇杆，同时直通原机字母与 F1–F12 功能键。", [{
        title: "摇杆与键盘",
        bindings: [
          {action: "摇杆方向", keys: ["↑", "↓", "←", "→"]},
          {action: "按键 1 / 按键 2", keys: ["Z", "X"]},
          {action: "原机键盘", keys: ["字母 / 数字 / F1–F12 直通"]},
        ],
      }]),
      gamepadScheme("标准手柄映射 X68000 摇杆方向与动作按键。", [{
        title: "手柄操作",
        bindings: [
          {action: "方向移动", keys: ["十字键", "左摇杆"]},
          {action: "动作键 1 / 动作键 2", keys: ["A / ×（下）", "B / ○（右）"]},
          {action: "扩展键", keys: ["X / □", "Y / △", "LB / RB"]},
        ],
      }]),
      touchScheme("移动端自动显示动作虚拟手柄。", [{action: "触屏控制", keys: ["左侧虚拟摇杆", "A / B / X / Y", "L / R"]}]),
    ],
  },
  np2kai: {
    summary: "NEC PC-9801（NP2kai）支持原机键盘、鼠标操作及手柄快捷方向/确认映射。",
    schemes: [
      keyboardScheme("直接输入 PC-98 原机键盘按键并支持鼠标操作。", [{
        title: "键盘与鼠标",
        bindings: [
          {action: "原机按键与小键盘", keys: ["物理键盘直通"]},
          {action: "鼠标移动与点击", keys: ["鼠标左键", "鼠标右键"]},
        ],
      }]),
      gamepadScheme("手柄预设了 PC-98 常用方向、空格、Esc、Z / X 与回车键。", [{
        title: "手柄快捷映射",
        bindings: [
          {action: "方向键", keys: ["十字键", "左摇杆"]},
          {action: "Space / Esc", keys: ["A / ×（下）", "B / ○（右）"]},
          {action: "Z / X 键", keys: ["X / □（左）", "Y / △（上）"]},
          {action: "Return（回车）", keys: ["Start / Menu"]},
        ],
      }]),
      touchScheme("支持屏幕触控与虚拟手柄。", [{action: "触屏操作", keys: ["左侧虚拟方向", "右侧快捷按键"]}]),
    ],
  },
  apple2js: {
    summary: "Apple IIe 支持原机全键盘与模拟摇杆操作。",
    schemes: [
      keyboardScheme("原机键盘直接输入，同时支持方向键控制摇杆。", [{
        title: "原机键盘",
        bindings: [{action: "原机字符与功能键", keys: ["物理键盘直通"]}, {action: "方向控制", keys: ["↑", "↓", "←", "→"]}],
      }]),
      gamepadScheme("手柄模拟 Apple II 双键模拟摇杆。", [{
        title: "手柄摇杆",
        bindings: [{action: "摇杆方向", keys: ["左摇杆", "十字键"]}, {action: "按键 0 / 按键 1", keys: ["A / ×（下）", "B / ○（右）"]}],
      }]),
      touchScheme("移动端提供模拟摇杆与双动作键虚拟手柄。", [{action: "触屏控制", keys: ["虚拟模拟摇杆", "A / B 双键"]}]),
    ],
  },
  jsbeeb: {
    summary: "BBC Micro（jsbeeb）复古电脑，以原机物理键盘操作为主并兼容手柄方向。",
    schemes: [
      keyboardScheme("完整直通 BBC Micro 原机键盘（P 键保留给游戏内部）。", [{
        title: "原机键盘",
        bindings: [{action: "原机全部按键", keys: ["物理键盘直通"]}, {action: "常见动作键", keys: ["Z", "X", ":", "/", "Return", "Space"]}],
      }]),
      gamepadScheme("手柄提供常用方向与确认映射。", [{
        title: "手柄操作",
        bindings: [{action: "方向控制", keys: ["十字键", "左摇杆"]}, {action: "动作 / 确认", keys: ["A / ×（下）", "B / ○（右）"]}],
      }]),
      touchScheme("移动端提供基础虚拟按键，文字指令类作品建议使用外接键盘。", [{action: "触屏控制", keys: ["虚拟方向键", "基础动作键"]}]),
    ],
  },
  webmsx: {
    summary: "MSX（WebMSX）支持原机键盘与标准手柄（方向、空格、Esc、X 与回车）。",
    schemes: [
      keyboardScheme("支持 MSX 原机全键盘与方向键 + 空格/M 键游玩。", [{
        title: "键盘操作",
        bindings: [
          {action: "方向移动", keys: ["↑", "↓", "←", "→"]},
          {action: "触发键 1 / 触发键 2", keys: ["Space", "M", "X"]},
          {action: "原机键盘", keys: ["物理键盘直通"]},
        ],
      }]),
      gamepadScheme("标准手柄已映射 MSX 常用按键。", [{
        title: "手柄操作",
        bindings: [
          {action: "方向移动", keys: ["十字键", "左摇杆"]},
          {action: "Space / Esc", keys: ["A / ×（下）", "B / ○（右）"]},
          {action: "X / Enter", keys: ["X / □（左）", "Y / △ 或 Start"]},
        ],
      }]),
      touchScheme("移动端提供虚拟方向与动作按键。", [{action: "触屏控制", keys: ["左侧虚拟摇杆", "右侧虚拟按键"]}]),
    ],
  },
  samcoupeweb: {
    summary: "SAM Coupé 复古电脑支持原机全键盘及手柄方向/Enter/Esc/Space 快捷映射。",
    schemes: [
      keyboardScheme("完整直通 SAM Coupé 物理键盘（P 键保留给原机）。", [{
        title: "原机键盘",
        bindings: [{action: "原机按键", keys: ["物理键盘直通"]}],
      }]),
      gamepadScheme("标准手柄映射方向、Enter、Esc 与 Space。", [{
        title: "手柄操作",
        bindings: [
          {action: "方向移动", keys: ["十字键", "左摇杆"]},
          {action: "Enter / Esc / Space", keys: ["A / ×（下）", "B / ○（右）", "X / □（左）"]},
        ],
      }]),
      touchScheme("移动端提供方向与常用按键虚拟手柄。", [{action: "触屏控制", keys: ["虚拟方向键", "确认 / 取消 / 空格"]}]),
    ],
  },
  scummvm: {
    summary: "ScummVM 点击式冒险游戏：以鼠标左/右键交互为主，支持手柄模拟光标与触控直点。",
    schemes: [
      keyboardScheme("鼠标移动并点击交互，键盘支持空格暂停对话、Esc 跳过过场与 F5 菜单。", [{
        title: "鼠标与快捷键",
        bindings: [
          {action: "主交互 / 行走 / 拾取", keys: ["鼠标左键"]},
          {action: "观察 / 次要动作", keys: ["鼠标右键"]},
          {action: "跳过对话 / 暂停", keys: [".", "Space"]},
          {action: "游戏内菜单", keys: ["F5"]},
        ],
      }]),
      gamepadScheme("支持手柄摇杆移动鼠标指针，A 键左键、B 键右键。", [{
        title: "指针操作",
        bindings: [{action: "移动指针", keys: ["左摇杆", "十字键"]}, {action: "左键 / 右键", keys: ["A / ×（下）", "B / ○（右）"]}],
      }]),
      touchScheme("支持直接触控点按画面，并提供虚拟摇杆辅助。", [{action: "触控操作", keys: ["直接点击画面", "虚拟指针摇杆"]}]),
    ],
  },
  ruffle: {
    summary: "Flash（Ruffle）同时支持鼠标、键盘与手柄映射（方向、空格、Esc、X、Enter）。",
    schemes: [
      keyboardScheme("完全透传键盘与鼠标输入，按各 Flash 作品原定键位游玩。", [{
        title: "键鼠操作",
        bindings: [
          {action: "键盘控制", keys: ["物理键盘直通"], note: "常见为 WASD / 方向键 + 空格 / J K L"},
          {action: "鼠标点击 / 拖拽", keys: ["鼠标左键"]},
        ],
      }]),
      gamepadScheme("标准手柄支持方向与常用动作键，也可按需启用虚拟光标。", [{
        title: "手柄操作",
        bindings: [
          {action: "方向移动", keys: ["十字键", "左摇杆"]},
          {action: "Space / Esc", keys: ["A / ×（下）", "B / ○（右）"]},
          {action: "X / Enter", keys: ["X / □（左）", "Y / △ 或 Start"]},
        ],
      }]),
      touchScheme("支持直接点击画面，并可开启基础虚拟手柄与 Enter 键。", [{action: "触屏操作", keys: ["直接点触画面", "虚拟方向与动作键"]}]),
    ],
  },
  butterscotch: {
    summary: "GameMaker（Butterscotch）透传键盘、鼠标与标准手柄，键位以具体作品为准。",
    schemes: [
      keyboardScheme("支持作品原定键盘与鼠标操作。", [{
        title: "键鼠操作",
        bindings: [
          {action: "移动与动作", keys: ["物理键盘直通"], note: "常见为方向键 / WASD + Z X C / 空格"},
          {action: "鼠标操作（视作品支持）", keys: ["鼠标左键", "鼠标右键"]},
        ],
      }]),
      gamepadScheme("原生透传标准手柄所有按键与摇杆至 GameMaker 引擎。", [{
        title: "标准手柄",
        bindings: [
          {action: "方向与摇杆", keys: ["左摇杆", "十字键", "右摇杆"]},
          {action: "动作与肩键", keys: ["A / B / X / Y", "L1 / R1 / L2 / R2", "Start / Select"]},
        ],
      }]),
      touchScheme("移动端自动提供完整动作虚拟手柄。", [{action: "触屏手柄", keys: ["左侧虚拟摇杆", "A / B / X / Y", "L / R"]}]),
    ],
  },
  love: {
    summary: "LÖVE（Love2D）原生透传键盘、鼠标与标准手柄，具体按键由游戏本身定义。",
    schemes: [
      keyboardScheme("完整透传键盘与鼠标事件。", [{
        title: "键鼠操作",
        bindings: [{action: "游戏键盘按键", keys: ["物理键盘直通"]}, {action: "鼠标交互（视作品支持）", keys: ["鼠标左键", "鼠标右键"]}],
      }]),
      gamepadScheme("原生透传标准手柄至 LÖVE Joystick API。", [{
        title: "标准手柄",
        bindings: [
          {action: "摇杆与十字键", keys: ["左摇杆", "右摇杆", "十字键"]},
          {action: "全部手柄按键", keys: ["A / B / X / Y", "L1 / R1 / L2 / R2", "Start / Select"]},
        ],
      }]),
      touchScheme("移动端自动提供完整动作虚拟手柄。", [{action: "触屏手柄", keys: ["左侧虚拟摇杆", "A / B / X / Y", "L / R"]}]),
    ],
  },
};
