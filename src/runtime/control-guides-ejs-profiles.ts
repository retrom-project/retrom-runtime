export type SlotAction = {
  slot: number;
  action: string;
  note?: string;
};

export type EjsProfile = {
  summary: string;
  actions: readonly SlotAction[];
  shoulders?: readonly SlotAction[];
  system?: readonly SlotAction[];
  analog?: "left" | "both" | "c-buttons";
  p2Keyboard?: boolean;
  computerKeyboard?: boolean;
  mouseSupport?: boolean;
  touchNote?: string;
  touchLayoutSummary?: string;
  notes?: readonly string[];
};

export const defaultSystem: readonly SlotAction[] = [
  {slot: 3, action: "开始（Start）"},
  {slot: 2, action: "选择（Select）"},
];

export const arcadeSystem: readonly SlotAction[] = [
  {slot: 2, action: "投币（Coin）"},
  {slot: 3, action: "开始（1P Start）"},
];

export const twoButtonNintendo: EjsProfile = {
  summary: "经典十字键与 A / B 双键布局，键盘、标准手柄与触屏均开箱即用。",
  actions: [{slot: 8, action: "A 键（确认 / 跳跃）"}, {slot: 0, action: "B 键（取消 / 攻击）"}],
  p2Keyboard: true,
};

export const handheldTwoButton: EjsProfile = {...twoButtonNintendo, p2Keyboard: false};

export const snesProfile: EjsProfile = {
  summary: "四动作键加 L / R 肩键标准主机布局，键盘与手柄均已预设。",
  actions: [
    {slot: 8, action: "A 键"}, {slot: 0, action: "B 键"},
    {slot: 9, action: "X 键"}, {slot: 1, action: "Y 键"},
  ],
  shoulders: [{slot: 10, action: "L 肩键"}, {slot: 11, action: "R 肩键"}],
  p2Keyboard: true,
};

const gbaProfile: EjsProfile = {
  summary: "GBA 掌机布局，包含十字键、A / B 与 L / R 肩键。",
  actions: [{slot: 8, action: "A 键"}, {slot: 0, action: "B 键"}],
  shoulders: [{slot: 10, action: "L 肩键"}, {slot: 11, action: "R 肩键"}],
};

const arcadeProfile: EjsProfile = {
  summary: "街机摇杆与多动作键布局，支持 5 键投币、1 键开始及本地双人键盘。",
  actions: [
    {slot: 0, action: "按键 1（弱拳 / 确认）"}, {slot: 8, action: "按键 2（中拳 / 动作）"},
    {slot: 1, action: "按键 3（弱脚 / 动作）"}, {slot: 9, action: "按键 4（中脚 / 动作）"},
  ],
  shoulders: [{slot: 10, action: "按键 5（重拳）"}, {slot: 11, action: "按键 6（重脚）"}],
  system: arcadeSystem,
  p2Keyboard: true,
  notes: ["支持在播放器「模拟器设置」中按游戏需求自定义任意按键。"],
};

const megaDriveProfile: EjsProfile = {
  summary: "世嘉六键手柄布局（A / B / C / X / Y / Z），兼容三键与六键游戏。",
  actions: [
    {slot: 1, action: "A 键"}, {slot: 0, action: "B 键"}, {slot: 8, action: "C 键"},
    {slot: 10, action: "X 键"}, {slot: 9, action: "Y 键"}, {slot: 11, action: "Z 键"},
  ],
  system: [{slot: 3, action: "Start"}, {slot: 2, action: "Mode"}],
  p2Keyboard: true,
};

export const segaTwoButtonProfile: EjsProfile = {
  summary: "世嘉双键布局（按键 1 / 按键 2 与 Start / Pause）。",
  actions: [{slot: 0, action: "按键 1（B）"}, {slot: 8, action: "按键 2（A）"}],
  system: [{slot: 3, action: "Start / 暂停"}],
};

const psxProfile: EjsProfile = {
  summary: "PlayStation 手柄布局，按物理位置映射 × / ○ / □ / △ 与双摇杆、L1–R2 肩键。",
  actions: [
    {slot: 0, action: "×（下键）"}, {slot: 8, action: "○（右键）"},
    {slot: 1, action: "□（左键）"}, {slot: 9, action: "△（上键）"},
  ],
  shoulders: [
    {slot: 10, action: "L1"}, {slot: 11, action: "R1"}, {slot: 12, action: "L2"},
    {slot: 13, action: "R2"}, {slot: 14, action: "L3"}, {slot: 15, action: "R3"},
  ],
  analog: "both",
  p2Keyboard: true,
};

const dreamcastProfile: EjsProfile = {
  summary: "Dreamcast / NAOMI 摇杆与四动作键布局，支持模拟扳机 L / R。",
  actions: [
    {slot: 0, action: "A（下键）"}, {slot: 8, action: "B（右键）"},
    {slot: 1, action: "X（左键）"}, {slot: 9, action: "Y（上键）"},
  ],
  shoulders: [{slot: 12, action: "L 扳机"}, {slot: 13, action: "R 扳机"}],
  analog: "left",
  p2Keyboard: true,
};

const n64Profile: EjsProfile = {
  summary: "Nintendo 64 布局：左摇杆控制方向，右摇杆映射 C 方向键，L2 对应 Z 扳机。",
  actions: [{slot: 0, action: "A 键"}, {slot: 1, action: "B 键"}],
  shoulders: [{slot: 12, action: "Z 扳机"}, {slot: 10, action: "L 肩键"}, {slot: 11, action: "R 肩键"}],
  system: [{slot: 3, action: "Start"}],
  analog: "c-buttons",
};

const ndsProfile: EjsProfile = {
  summary: "Nintendo DS 双屏布局：按键沿用 A / B / X / Y 与 L / R，下屏支持鼠标或触屏直点。",
  actions: [
    {slot: 8, action: "A 键"}, {slot: 0, action: "B 键"},
    {slot: 9, action: "X 键"}, {slot: 1, action: "Y 键"},
  ],
  shoulders: [{slot: 10, action: "L 肩键"}, {slot: 11, action: "R 肩键"}],
  mouseSupport: true,
  touchNote: "直接点击下屏即可模拟触控笔操作，同时提供虚拟手柄按键。",
  notes: ["DeSmuME 默认禁用 L2 映射，防止误触合盖休眠；支持鼠标点击下屏或右摇杆移动指针。"],
};

const threeDsProfile: EjsProfile = {
  summary: "Nintendo 3DS 布局：左摇杆对应滑垫，支持 A / B / X / Y、L / R / ZL / ZR 与下屏触控。",
  actions: [
    {slot: 8, action: "A 键"}, {slot: 0, action: "B 键"},
    {slot: 9, action: "X 键"}, {slot: 1, action: "Y 键"},
  ],
  shoulders: [
    {slot: 10, action: "L 肩键"}, {slot: 11, action: "R 肩键"},
    {slot: 12, action: "ZL"}, {slot: 13, action: "ZR"},
  ],
  analog: "both",
  mouseSupport: true,
  touchNote: "直接点击下屏即可模拟 3DS 触控笔操作，同时提供虚拟手柄。",
};

const saturnProfile: EjsProfile = {
  summary: "世嘉土星六键与双肩键布局（A / B / C / X / Y / Z + L / R）。",
  actions: [
    {slot: 1, action: "A 键"}, {slot: 0, action: "B 键"}, {slot: 8, action: "C 键"},
    {slot: 9, action: "X 键"}, {slot: 10, action: "Y 键"}, {slot: 11, action: "Z 键"},
  ],
  shoulders: [{slot: 12, action: "L 肩键"}, {slot: 13, action: "R 肩键"}],
  system: [{slot: 3, action: "Start"}],
  p2Keyboard: true,
};

const pceSixButton = (summary: string, p2Keyboard = false): EjsProfile => ({
  summary,
  actions: [
    {slot: 8, action: "I 键"}, {slot: 0, action: "II 键"},
    {slot: 1, action: "III 键"}, {slot: 9, action: "IV 键"},
  ],
  shoulders: [{slot: 10, action: "V 键"}, {slot: 11, action: "VI 键"}],
  system: [{slot: 3, action: "Run（开始）"}, {slot: 2, action: "Select"}],
  p2Keyboard,
});

const computerJoystick = (summary: string, extra?: Partial<EjsProfile>): EjsProfile => ({
  summary,
  actions: [{slot: 0, action: "动作键 1（Fire 1）"}, {slot: 8, action: "动作键 2（Fire 2）"}],
  system: [{slot: 3, action: "开始 / 回车"}],
  computerKeyboard: true,
  ...extra,
});

export const ejsCoreProfiles: Readonly<Record<string, EjsProfile>> = {
  fceumm: twoButtonNintendo,
  nestopia: twoButtonNintendo,
  gambatte: handheldTwoButton,
  gearboy: handheldTwoButton,
  sameduck: handheldTwoButton,
  potator: handheldTwoButton,
  ardens: handheldTwoButton,
  mgba: gbaProfile,
  bsnes: snesProfile,
  snes9x: snesProfile,
  uzem: snesProfile,
  lutro: snesProfile,
  prboom: {
    ...snesProfile,
    summary: "DOOM 经典主机键位，支持移动、射击、开门、切换武器与地图。",
    actions: [
      {slot: 8, action: "开门 / 使用"}, {slot: 0, action: "奔跑 / 加速"},
      {slot: 9, action: "射击 / 开火"}, {slot: 1, action: "切换武器"},
    ],
    shoulders: [{slot: 10, action: "向左平移（Strafe L）"}, {slot: 11, action: "向右平移（Strafe R）"}],
  },
  gam4980: {...snesProfile, summary: "步步高电子词典 RPG 布局，方向键移动、A / B 确认与取消。", p2Keyboard: false},
  lavaxemu: {...snesProfile, summary: "文曲星 LavaX 应用与游戏布局，方向键控制移动、A / B 确认与返回。", p2Keyboard: false},
  beetle_vb: {
    summary: "Virtual Boy 双十字键与 A / B / L / R 布局，手柄右摇杆对应右侧十字键。",
    actions: [{slot: 8, action: "A 键"}, {slot: 0, action: "B 键"}],
    shoulders: [{slot: 10, action: "L 肩键"}, {slot: 11, action: "R 肩键"}],
    analog: "both",
  },
  mupen64plus_next: n64Profile,
  parallel_n64: n64Profile,
  desmume: ndsProfile,
  desmume2015: ndsProfile,
  melonds: {...ndsProfile, notes: ["下屏支持鼠标或触屏直点；可在播放器「模拟器设置」中切换触控模式。"]},
  azahar: threeDsProfile,
  pcsx_rearmed: psxProfile,
  mednafen_psx_hw: psxProfile,
  flycast: dreamcastProfile,
  "flycast-atomiswave": {...dreamcastProfile, system: arcadeSystem},
  "flycast-naomi": {...dreamcastProfile, system: arcadeSystem},
  "flycast-naomi2": {...dreamcastProfile, system: arcadeSystem},
  fbneo: arcadeProfile,
  fbalpha: arcadeProfile,
  fbalpha2012_cps1: arcadeProfile,
  fbalpha2012_cps2: arcadeProfile,
  mame2003: arcadeProfile,
  mame2003_plus: arcadeProfile,
  supermodel: {...arcadeProfile, analog: "left"},
  neocd: {
    summary: "Neo Geo CD 四键街机布局（A / B / C / D），保留原机操作节奏。",
    actions: [
      {slot: 0, action: "A 键（下）"}, {slot: 8, action: "B 键（右）"},
      {slot: 1, action: "C 键（左）"}, {slot: 9, action: "D 键（上）"},
    ],
    system: defaultSystem,
    p2Keyboard: true,
  },
  daphne: {
    summary: "LaserDisc 街机布局：方向选择配合动作键，5 键投币、1 键开始。",
    actions: [{slot: 0, action: "动作键 1"}, {slot: 8, action: "动作键 2"}],
    system: arcadeSystem,
  },
  genesis_plus_gx: megaDriveProfile,
  genesis_plus_gx_wide: megaDriveProfile,
  picodrive: megaDriveProfile,
  smsplus: segaTwoButtonProfile,
  yabause: saturnProfile,
  mednafen_pce: pceSixButton("PC Engine / TurboGrafx-16 布局，兼容双键（I / II）与六键格斗手柄。", true),
  mednafen_pcfx: pceSixButton("PC-FX 六键主机布局（I–VI、Run 与 Select）。"),
  mednafen_wswan: {
    summary: "WonderSwan 掌机布局：十字键、A / B 与 Start，竖屏游戏可配合右摇杆使用 Y 方向键。",
    actions: [{slot: 8, action: "A 键"}, {slot: 0, action: "B 键"}],
    system: [{slot: 3, action: "Start"}],
  },
  mednafen_ngp: {
    summary: "Neo Geo Pocket 掌机双键布局（A / B 与 Option）。",
    actions: [{slot: 0, action: "A 键"}, {slot: 8, action: "B 键"}],
    system: [{slot: 3, action: "Option（暂停）"}],
  },
  handy: {
    summary: "Atari Lynx 掌机布局：方向键、A / B、Option 1 / 2 与 Pause。",
    actions: [{slot: 8, action: "A 键"}, {slot: 0, action: "B 键"}],
    shoulders: [{slot: 10, action: "Option 1"}, {slot: 11, action: "Option 2"}],
    system: [{slot: 3, action: "Pause"}],
  },
  virtualjaguar: {
    summary: "Atari Jaguar 主机布局：方向键、A / B / C、Pause 与 Option。",
    actions: [{slot: 8, action: "A 键"}, {slot: 0, action: "B 键"}, {slot: 1, action: "C 键"}],
    system: [{slot: 3, action: "Pause"}, {slot: 2, action: "Option"}],
  },
  opera: {
    summary: "3DO 主机布局：方向键、A / B / C、L / R 肩键与 P / X 系统键。",
    actions: [{slot: 1, action: "A 键"}, {slot: 0, action: "B 键"}, {slot: 8, action: "C 键"}],
    shoulders: [{slot: 10, action: "L 肩键"}, {slot: 11, action: "R 肩键"}],
    system: [{slot: 3, action: "P（开始 / 暂停）"}, {slot: 2, action: "X（停止 / 选项）"}],
  },
  same_cdi: {
    summary: "Philips CD-i 三键布局（按键 1、按键 2 与 1+2 组合键）。",
    actions: [{slot: 1, action: "按键 1"}, {slot: 0, action: "按键 2"}, {slot: 8, action: "按键 1+2 组合"}],
    system: [],
    notes: ["为贴合原机逻辑，手柄 Y/△ 键默认留空不重复触发。"],
  },
  stella2014: {
    summary: "Atari 2600 单键摇杆布局，支持选择与重置。",
    actions: [{slot: 0, action: "Fire（开火 / 确认）"}],
    system: [{slot: 3, action: "Reset（开始游戏）"}, {slot: 2, action: "Select（切换模式）"}],
  },
  a5200: {
    summary: "Atari 5200 模拟摇杆与双火键布局。",
    actions: [{slot: 0, action: "Fire 1"}, {slot: 8, action: "Fire 2"}],
    system: [{slot: 3, action: "Start"}, {slot: 2, action: "Pause"}],
    analog: "left",
  },
  prosystem: {
    summary: "Atari 7800 双键布局（按键 1 / 按键 2、Select 与 Pause）。",
    actions: [{slot: 0, action: "按键 1"}, {slot: 8, action: "按键 2"}],
    system: [{slot: 3, action: "Pause / Start"}, {slot: 2, action: "Select"}],
  },
  gearcoleco: {
    summary: "ColecoVision 摇杆与左右双火键布局，手柄肩键可用于切换数字键。",
    actions: [
      {slot: 0, action: "左动作键"}, {slot: 8, action: "右动作键"},
      {slot: 1, action: "数字键 1"}, {slot: 9, action: "数字键 2"},
    ],
    system: [{slot: 3, action: "数字键 * / 开始"}, {slot: 2, action: "数字键 #"}],
  },
  freeintv: {
    summary: "Intellivision 方向盘与三侧动作键布局，支持随时唤出虚拟数字键盘。",
    actions: [
      {slot: 8, action: "左动作键"}, {slot: 0, action: "右动作键"},
      {slot: 1, action: "上动作键"}, {slot: 9, action: "切换虚拟数字键盘"},
    ],
    system: [{slot: 3, action: "开始 / 确认"}],
  },
  freechaf: {
    summary: "Fairchild Channel F 摇杆与动作键布局。",
    actions: [{slot: 0, action: "主动作键"}, {slot: 8, action: "辅助动作键"}],
    system: [{slot: 3, action: "Start"}],
  },
  vecx: {
    summary: "Vectrex 摇杆与 1 / 2 / 3 / 4 四动作键布局。",
    actions: [
      {slot: 8, action: "按键 1"}, {slot: 0, action: "按键 2"},
      {slot: 9, action: "按键 3"}, {slot: 1, action: "按键 4"},
    ],
    system: [],
  },
  o2em: computerJoystick("Magnavox Odyssey² 摇杆与原机键盘布局，支持双人手柄映射。", {
    actions: [{slot: 0, action: "Fire（开火 / 确认）"}], p2Keyboard: true,
  }),
  dosbox_pure: computerJoystick("DOS 游戏支持物理键盘与鼠标直通，手柄自动映射常用方向与动作键。", {
    mouseSupport: true,
    actions: [
      {slot: 0, action: "动作键 1（通常对应确认 / 空格）"}, {slot: 8, action: "动作键 2（通常对应返回 / 跳跃）"},
      {slot: 1, action: "动作键 3"}, {slot: 9, action: "动作键 4"},
    ],
    notes: ["DOS 游戏按键因作品而异，推荐优先使用物理键盘与鼠标，或通过手柄体验已自动映射的游戏。"],
  }),
  puae: computerJoystick("Amiga 支持摇杆、原机键盘与鼠标操作。", {mouseSupport: true}),
  hatarib: computerJoystick("Atari ST 支持摇杆、原机键盘与鼠标操作。", {mouseSupport: true}),
  atari800: computerJoystick("Atari 800 电脑支持原机键盘与摇杆操作。"),
  "atari800-xegs": computerJoystick("Atari XEGS 支持摇杆与原机键盘操作。"),
  cap32: computerJoystick("Amstrad CPC 支持三火键摇杆、空格键与原机键盘。", {
    actions: [
      {slot: 8, action: "Fire 1"}, {slot: 0, action: "Fire 2"},
      {slot: 9, action: "Fire 3"}, {slot: 1, action: "Space（空格）"},
    ],
  }),
  crocods: computerJoystick("Amstrad CPC 双火键摇杆与原机键盘布局。", {
    actions: [{slot: 8, action: "Fire 1"}, {slot: 0, action: "Fire 2"}],
  }),
  fuse: computerJoystick("ZX Spectrum 支持摇杆按键与原机键盘输入。", {
    actions: [
      {slot: 8, action: "Fire（动作）"}, {slot: 0, action: "Up（跳跃）"},
      {slot: 9, action: "扩展键 X"}, {slot: 1, action: "扩展键 Y"},
    ],
  }),
  "81": computerJoystick("Sinclair ZX81 复古电脑键盘与摇杆布局。", {actions: [{slot: 0, action: "动作键"}]}),
  quasi88: computerJoystick("PC-8801 支持原机键盘与快捷手柄映射（回车确认、Z / X / Space / Shift）。", {
    actions: [
      {slot: 3, action: "Return（确认）"}, {slot: 0, action: "Z 键"}, {slot: 8, action: "X 键"},
      {slot: 1, action: "Space（空格）"}, {slot: 9, action: "Shift"},
    ],
    system: [],
  }),
  theodore: computerJoystick("Thomson 复古电脑支持摇杆、空格与原机虚拟键盘。", {
    actions: [{slot: 0, action: "Fire（动作）"}, {slot: 8, action: "Space（空格）"}, {slot: 1, action: "切换虚拟键盘"}],
  }),
  vice_x64: computerJoystick("Commodore 64 支持摇杆与原机键盘输入。"),
  vice_x64sc: computerJoystick("Commodore 64 支持摇杆与原机键盘输入。"),
  vice_x128: computerJoystick("Commodore 128 支持摇杆与原机键盘输入。"),
  vice_xpet: computerJoystick("Commodore PET 原机键盘与方向操作布局。"),
  vice_xplus4: computerJoystick("Commodore Plus/4 支持摇杆与原机键盘输入。"),
  vice_xvic: computerJoystick("Commodore VIC-20 支持摇杆与原机键盘输入。"),
};
