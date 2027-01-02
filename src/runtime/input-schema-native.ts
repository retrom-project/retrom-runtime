import {defaultStandardGamepadBindings} from "../provider/input-mapping.js";
import type {RuntimeCanonicalActionV1, RuntimeInputMappingV1, RuntimePortInputMappingV1} from "../provider/module-api.js";
import type {InputActionSpec, InputProfileMode, InputSchemaVariant} from "./input-schema.js";

const dpadActions: readonly InputActionSpec[] = [
  {id: "dpad_up", label: "方向上", group: "direction"},
  {id: "dpad_down", label: "方向下", group: "direction"},
  {id: "dpad_left", label: "方向左", group: "direction"},
  {id: "dpad_right", label: "方向右", group: "direction"},
];

const leftStickActions: readonly InputActionSpec[] = [
  {id: "lstick_up", label: "左摇杆上", group: "analog"},
  {id: "lstick_down", label: "左摇杆下", group: "analog"},
  {id: "lstick_left", label: "左摇杆左", group: "analog"},
  {id: "lstick_right", label: "左摇杆右", group: "analog"},
];

const rightStickActions: readonly InputActionSpec[] = [
  {id: "rstick_up", label: "右摇杆上", group: "analog"},
  {id: "rstick_down", label: "右摇杆下", group: "analog"},
  {id: "rstick_left", label: "右摇杆左", group: "analog"},
  {id: "rstick_right", label: "右摇杆右", group: "analog"},
];

function buildPorts(
  maxLocalPorts: 1 | 2 | 3 | 4,
  actions: readonly InputActionSpec[],
  p1Keyboard: Partial<Record<RuntimeCanonicalActionV1, readonly string[]>>,
  p2Keyboard?: Partial<Record<RuntimeCanonicalActionV1, readonly string[]>>,
): RuntimeInputMappingV1 {
  const ids = actions.map((item) => item.id);
  const ports: RuntimeInputMappingV1["ports"] = {};
  for (let port = 0; port < maxLocalPorts; port += 1) {
    const key = port as 0 | 1 | 2 | 3;
    const keyboard: NonNullable<RuntimePortInputMappingV1["keyboard"]> = {};
    const sourceKb = port === 0 ? p1Keyboard : port === 1 ? (p2Keyboard ?? {}) : {};
    for (const id of ids) {
      keyboard[id] = [...(sourceKb[id] ?? [])];
    }
    ports[key] = {
      keyboard,
      gamepad: defaultStandardGamepadBindings(ids),
    };
  }
  return {ports};
}

function variant(
  mode: InputProfileMode,
  maxLocalPorts: 1 | 2 | 3 | 4,
  actions: readonly InputActionSpec[],
  p1Keyboard: Partial<Record<RuntimeCanonicalActionV1, readonly string[]>> = {},
  p2Keyboard?: Partial<Record<RuntimeCanonicalActionV1, readonly string[]>>,
): InputSchemaVariant {
  return {
    mode,
    maxLocalPorts,
    actions,
    defaults: buildPorts(maxLocalPorts, actions, mode === "STANDARD_PAD" ? p1Keyboard : {}, mode === "STANDARD_PAD" ? p2Keyboard : undefined),
  };
}

const arrowDirs = {
  dpad_up: ["ArrowUp"],
  dpad_down: ["ArrowDown"],
  dpad_left: ["ArrowLeft"],
  dpad_right: ["ArrowRight"],
} as const;

const wasdDirs = {
  dpad_up: ["KeyW"],
  dpad_down: ["KeyS"],
  dpad_left: ["KeyA"],
  dpad_right: ["KeyD"],
} as const;

const vnCursorVariant = (): InputSchemaVariant => variant("RAW_KEYBOARD_WITH_PAD", 1, [
  ...dpadActions,
  ...leftStickActions,
  {id: "south", label: "确认 / 左键点击", group: "action"},
  {id: "east", label: "取消 / 右键菜单", group: "action"},
  {id: "l1", label: "指针减速微调", group: "shoulder"},
]);

const vnConfirmVariant = (): InputSchemaVariant => variant("RAW_KEYBOARD_WITH_PAD", 1, [
  ...dpadActions,
  ...leftStickActions,
  {id: "south", label: "确认 / 推进对话", group: "action"},
  {id: "east", label: "返回 / 游戏菜单", group: "action"},
]);

const rpgMakerVariant = (isolated: boolean): InputSchemaVariant => variant(
  isolated ? "GAMEPAD_ONLY" : "STANDARD_PAD",
  1,
  [
    ...dpadActions,
    {id: "south", label: "确认 / 调查", group: "action"},
    {id: "east", label: "取消 / 菜单", group: "action"},
    {id: "west", label: "奔跑 / Shift", group: "action"},
    {id: "north", label: "辅助功能", group: "action"},
    {id: "l1", label: "上一页 / 切换角色", group: "shoulder"},
    {id: "r1", label: "下一页 / 切换角色", group: "shoulder"},
  ],
  {...arrowDirs, south: ["KeyZ", "Enter", "Space"], east: ["KeyX"], west: ["ShiftLeft"]},
);

const phoneVariant = (symbian: boolean): InputSchemaVariant => variant("RAW_KEYBOARD_WITH_PAD", 1, [
  ...dpadActions,
  {id: "south", label: "确认 / OK", group: "action"},
  {id: "east", label: "右软键", group: "action"},
  {id: "west", label: "左软键", group: "action"},
  {id: "north", label: symbian ? "数字 5" : "数字 1", group: "action"},
  {id: "l1", label: symbian ? "数字 1" : "数字 3", group: "shoulder"},
  {id: "r1", label: symbian ? "数字 3" : "数字 7", group: "shoulder"},
  {id: "l2", label: symbian ? "数字 7" : "数字 9", group: "shoulder"},
  {id: "r2", label: symbian ? "数字 9" : "数字 0", group: "shoulder"},
  {id: "select", label: "星号键（*）", group: "system"},
  {id: "start", label: "井号键（#）", group: "system"},
]);

const computerJoystickVariant = (extra: readonly InputActionSpec[] = []): InputSchemaVariant => variant("RAW_KEYBOARD_WITH_PAD", 1, [
  ...dpadActions,
  {id: "south", label: "动作键 1 / 确认", group: "action"},
  {id: "east", label: "动作键 2 / 返回", group: "action"},
  ...extra,
]);

const ps2Variant = (): InputSchemaVariant => variant("STANDARD_PAD", 1, [
  ...dpadActions,
  {id: "south", label: "×（下键）", group: "action"},
  {id: "east", label: "○（右键）", group: "action"},
  {id: "west", label: "□（左键）", group: "action"},
  {id: "north", label: "△（上键）", group: "action"},
  {id: "l1", label: "L1", group: "shoulder"},
  {id: "r1", label: "R1", group: "shoulder"},
  {id: "l2", label: "L2", group: "shoulder"},
  {id: "r2", label: "R2", group: "shoulder"},
  {id: "l3", label: "L3", group: "shoulder"},
  {id: "r3", label: "R3", group: "shoulder"},
  {id: "select", label: "Select", group: "system"},
  {id: "start", label: "Start", group: "system"},
  ...leftStickActions,
  ...rightStickActions,
], {
  ...arrowDirs,
  south: ["KeyZ"],
  east: ["KeyX"],
  west: ["KeyA"],
  north: ["KeyS"],
  l1: ["KeyQ"],
  r1: ["KeyE"],
  l2: ["Digit1"],
  r2: ["Digit3"],
  select: ["Backspace"],
  start: ["Enter"],
});

const actionPadActions: readonly InputActionSpec[] = [
  ...dpadActions,
  {id: "south", label: "A 键 / 确认", group: "action"},
  {id: "east", label: "B 键 / 取消", group: "action"},
  {id: "west", label: "X 键", group: "action"},
  {id: "north", label: "Y 键", group: "action"},
  {id: "l1", label: "L1", group: "shoulder"},
  {id: "r1", label: "R1", group: "shoulder"},
  {id: "select", label: "Select", group: "system"},
  {id: "start", label: "Start", group: "system"},
  ...leftStickActions,
];

const consoleNativeSpecs: Readonly<Record<string, () => InputSchemaVariant>> = {
  dolphin: () => variant("STANDARD_PAD", 1, [
    ...dpadActions,
    {id: "south", label: "A 键", group: "action"},
    {id: "east", label: "B 键", group: "action"},
    {id: "west", label: "X 键", group: "action"},
    {id: "north", label: "Y 键", group: "action"},
    {id: "r1", label: "Z 肩键", group: "shoulder"},
    {id: "l2", label: "L 扳机", group: "shoulder"},
    {id: "r2", label: "R 扳机", group: "shoulder"},
    {id: "start", label: "Start", group: "system"},
    {id: "lstick_up", label: "主摇杆上", group: "analog"},
    {id: "lstick_down", label: "主摇杆下", group: "analog"},
    {id: "lstick_left", label: "主摇杆左", group: "analog"},
    {id: "lstick_right", label: "主摇杆右", group: "analog"},
    {id: "rstick_up", label: "C 摇杆上", group: "analog"},
    {id: "rstick_down", label: "C 摇杆下", group: "analog"},
    {id: "rstick_left", label: "C 摇杆左", group: "analog"},
    {id: "rstick_right", label: "C 摇杆右", group: "analog"},
  ], {
    ...arrowDirs,
    lstick_up: ["KeyW"],
    lstick_down: ["KeyS"],
    lstick_left: ["KeyA"],
    lstick_right: ["KeyD"],
    rstick_up: ["KeyI"],
    rstick_down: ["KeyK"],
    rstick_left: ["KeyJ"],
    rstick_right: ["KeyL"],
    south: ["KeyX"],
    east: ["KeyZ"],
    west: ["KeyV"],
    north: ["KeyB"],
    l2: ["KeyQ"],
    r2: ["KeyE"],
    r1: ["KeyC"],
    start: ["Enter"],
  }),
  pcsx2: ps2Variant,
  play: ps2Variant,
  ppsspp: () => variant("STANDARD_PAD", 1, [
    ...dpadActions,
    {id: "south", label: "×（下键）", group: "action"},
    {id: "east", label: "○（右键）", group: "action"},
    {id: "west", label: "□（左键）", group: "action"},
    {id: "north", label: "△（上键）", group: "action"},
    {id: "l1", label: "L 肩键", group: "shoulder"},
    {id: "r1", label: "R 肩键", group: "shoulder"},
    {id: "select", label: "Select", group: "system"},
    {id: "start", label: "Start", group: "system"},
    ...leftStickActions,
  ], {
    ...arrowDirs,
    lstick_up: ["KeyI"],
    lstick_down: ["KeyK"],
    lstick_left: ["KeyJ"],
    lstick_right: ["KeyL"],
    south: ["KeyZ"],
    east: ["KeyX"],
    west: ["KeyA"],
    north: ["KeyS"],
    l1: ["KeyQ"],
    r1: ["KeyW"],
    select: ["KeyV"],
    start: ["Space"],
  }),
  mame_arcade: () => variant("STANDARD_PAD", 1, [
    ...dpadActions,
    {id: "south", label: "按键 1", group: "action"},
    {id: "east", label: "按键 2", group: "action"},
    {id: "west", label: "按键 3", group: "action"},
    {id: "north", label: "按键 4", group: "action"},
    {id: "l1", label: "按键 5", group: "shoulder"},
    {id: "r1", label: "按键 6", group: "shoulder"},
    {id: "select", label: "投币（Coin）", group: "system"},
    {id: "start", label: "开始（Start）", group: "system"},
  ], {
    ...wasdDirs,
    south: ["KeyJ"],
    east: ["KeyK"],
    west: ["KeyL"],
    north: ["KeyI"],
    l1: ["KeyU"],
    r1: ["KeyO"],
    select: ["Digit5"],
    start: ["Digit1"],
  }),
  openbor: () => variant("STANDARD_PAD", 4, [
    ...dpadActions,
    {id: "south", label: "攻击 1", group: "action"},
    {id: "east", label: "跳跃", group: "action"},
    {id: "west", label: "必杀 / 特殊", group: "action"},
    {id: "north", label: "攻击 2", group: "action"},
    {id: "l1", label: "攻击 3", group: "shoulder"},
    {id: "r1", label: "攻击 4", group: "shoulder"},
    {id: "select", label: "返回 / 取消", group: "system"},
    {id: "start", label: "开始 / 确认", group: "system"},
  ], {
    ...arrowDirs,
    south: ["KeyA"],
    east: ["KeyS"],
    west: ["KeyD"],
    north: ["KeyF"],
    l1: ["KeyZ"],
    r1: ["KeyX"],
    start: ["Enter"],
  }),
  wasm4: () => variant("STANDARD_PAD", 4, [
    ...dpadActions,
    {id: "south", label: "按键 1（X）", group: "action"},
    {id: "east", label: "按键 2（Z）", group: "action"},
  ], {
    ...arrowDirs,
    south: ["KeyX"],
    east: ["KeyZ"],
  }),
  butterscotch: () => variant("STANDARD_PAD", 4, actionPadActions, {
    ...arrowDirs,
    south: ["KeyZ", "Enter", "Space"],
    east: ["KeyX"],
    west: ["KeyC"],
    north: ["KeyA"],
  }),
  fake08: () => variant("STANDARD_PAD", 1, [
    ...dpadActions,
    {id: "south", label: "O 键（动作 1）", group: "action"},
    {id: "east", label: "X 键（动作 2）", group: "action"},
    {id: "start", label: "游戏内菜单", group: "system"},
  ], {...arrowDirs, south: ["KeyZ"], east: ["KeyX"], start: ["Enter"]}),
  tic80: () => variant("STANDARD_PAD", 1, [
    ...dpadActions,
    {id: "south", label: "A 键", group: "action"},
    {id: "east", label: "B 键", group: "action"},
    {id: "west", label: "X 键", group: "action"},
    {id: "north", label: "Y 键", group: "action"},
  ], {...arrowDirs, south: ["KeyZ"], east: ["KeyX"], west: ["KeyA"], north: ["KeyS"]}),
  nxengine: () => variant("STANDARD_PAD", 1, [
    ...dpadActions,
    {id: "south", label: "跳跃 / 确认", group: "action"},
    {id: "east", label: "射击 / 取消", group: "action"},
    {id: "west", label: "切换武器（左）", group: "action"},
    {id: "north", label: "切换武器（右）", group: "action"},
    {id: "l1", label: "切换武器（左）", group: "shoulder"},
    {id: "r1", label: "切换武器（右）", group: "shoulder"},
    {id: "select", label: "地图", group: "system"},
    {id: "start", label: "物品栏 / 暂停", group: "system"},
  ], {...arrowDirs, south: ["KeyZ"], east: ["KeyX"], l1: ["KeyA"], r1: ["KeyS"], select: ["KeyW"], start: ["KeyQ"]}),
  wolf_web: () => variant("STANDARD_PAD", 1, [
    ...dpadActions,
    {id: "south", label: "确认 / 对话", group: "action"},
    {id: "east", label: "取消 / 菜单", group: "action"},
    {id: "west", label: "冲刺 / 辅助 1", group: "action"},
    {id: "north", label: "辅助 2", group: "action"},
    {id: "l1", label: "L 键", group: "shoulder"},
    {id: "r1", label: "R 键", group: "shoulder"},
  ], {...arrowDirs, south: ["KeyZ", "Enter", "Space"], east: ["KeyX", "KeyC"], west: ["ShiftLeft"]}),
  gbe_plus: () => variant("STANDARD_PAD", 1, [
    ...dpadActions,
    {id: "south", label: "A 键", group: "action"},
    {id: "east", label: "B 键", group: "action"},
    {id: "west", label: "C 键", group: "action"},
    {id: "select", label: "摇晃（Shake）", group: "system"},
    {id: "start", label: "电源 / 菜单", group: "system"},
  ], {...arrowDirs, south: ["KeyZ"], east: ["KeyX"], west: ["KeyC"], select: ["Space"]}),
  px68k: () => variant("STANDARD_PAD", 1, [
    ...dpadActions,
    {id: "south", label: "按键 1（TRIG1）", group: "action"},
    {id: "east", label: "按键 2（TRIG2）", group: "action"},
    {id: "west", label: "扩展键 3", group: "action"},
    {id: "north", label: "扩展键 4", group: "action"},
    {id: "l1", label: "L 键", group: "shoulder"},
    {id: "r1", label: "R 键", group: "shoulder"},
    {id: "select", label: "Select", group: "system"},
    {id: "start", label: "Start", group: "system"},
  ], {...arrowDirs, south: ["KeyZ"], east: ["KeyX"]}),
  mame_coleco: () => variant("STANDARD_PAD", 1, [
    ...dpadActions,
    {id: "south", label: "左动作键", group: "action"},
    {id: "east", label: "右动作键", group: "action"},
    {id: "select", label: "数字键 2", group: "system"},
    {id: "start", label: "数字键 1", group: "system"},
  ], {...arrowDirs, south: ["ControlLeft"], east: ["AltLeft"], start: ["Digit1"], select: ["Digit2"]}),
  mame_pv1000: () => variant("STANDARD_PAD", 1, [
    ...dpadActions,
    {id: "south", label: "动作键 1", group: "action"},
    {id: "east", label: "动作键 2", group: "action"},
    {id: "select", label: "Select", group: "system"},
    {id: "start", label: "Start", group: "system"},
  ], {...arrowDirs, south: ["ControlLeft"], east: ["AltLeft"], start: ["Digit1"], select: ["Digit2"]}),
  mame_sg1000: () => variant("STANDARD_PAD", 1, [
    ...dpadActions,
    {id: "south", label: "动作键 1", group: "action"},
    {id: "east", label: "动作键 2", group: "action"},
    {id: "start", label: "暂停 / 1", group: "system"},
  ], {...arrowDirs, south: ["ControlLeft"], east: ["AltLeft"], start: ["Digit1"]}),
  love: () => variant("STANDARD_PAD", 1, actionPadActions, {...arrowDirs, south: ["KeyZ", "Space"], east: ["KeyX"], start: ["Enter"]}),
};

const computerCores = new Set([
  "apple2js", "jsbeeb", "mame_apple2", "mame_apple2e", "mame_atom",
  "webmsx", "np2kai", "samcoupeweb", "scummvm", "ruffle",
]);

const vnConfirmCores = new Set(["renpy_web", "onscripter_yuri"]);

const vnCursorCores = new Set([
  "kirikiri2", "siglus", "ethornell", "catsystem2_web", "artemis", "yuris",
  "cmvs", "systemnnn", "xsystem4", "xsystem35", "system3", "rfvp", "ai5",
  "openshiina", "softpal", "livenyan", "qlie", "n2system", "majiro", "opennexas",
]);

export function nativeInputSchema(coreId: string, engine?: string): InputSchemaVariant {
  if (coreId === "rpgmaker") {
    return rpgMakerVariant(engine === "RPGMV" || engine === "RPGMZ");
  }
  if (coreId === "tyranoscript") {
    return variant("GAMEPAD_ONLY", 1, [
      ...dpadActions,
      ...leftStickActions,
      {id: "south", label: "确认 / 左键点击", group: "action"},
      {id: "east", label: "取消 / 右键菜单", group: "action"},
    ]);
  }
  if (coreId === "j2me" || coreId === "vmrp") {return phoneVariant(false);}
  if (coreId === "eka2l1") {return phoneVariant(true);}
  const spec = consoleNativeSpecs[coreId];
  if (spec) {return spec();}
  if (computerCores.has(coreId)) {
    return computerJoystickVariant([
      {id: "west", label: "辅助键 3", group: "action"},
      {id: "north", label: "辅助键 4", group: "action"},
      {id: "start", label: "回车 / 菜单", group: "system"},
    ]);
  }
  if (vnConfirmCores.has(coreId)) {return vnConfirmVariant();}
  if (vnCursorCores.has(coreId)) {return vnCursorVariant();}
  throw new Error(`INPUT_SCHEMA_MISSING:${coreId}${engine ? `:${engine}` : ""}`);
}

const nativeTargetToCore: Readonly<Record<string, {coreId: string; engine?: string}>> = {
  "dolphin-gamecube": {coreId: "dolphin"},
  "dolphin-wii": {coreId: "dolphin"},
  "apple2-apple2js": {coreId: "apple2js"},
  "bbc-jsbeeb": {coreId: "jsbeeb"},
  "butterscotch-gamemaker": {coreId: "butterscotch"},
  "flash-ruffle": {coreId: "ruffle"},
  "gbe-pokemini": {coreId: "gbe_plus"},
  "kirikiri2-kag": {coreId: "kirikiri2"},
  love2d: {coreId: "love"},
  "mame-apple2": {coreId: "mame_apple2"},
  "mame-apple2e": {coreId: "mame_apple2e"},
  "mame-arcade": {coreId: "mame_arcade"},
  "mame-atom": {coreId: "mame_atom"},
  "mame-coleco": {coreId: "mame_coleco"},
  "mame-pv1000": {coreId: "mame_pv1000"},
  "mame-sg1000": {coreId: "mame_sg1000"},
  "msx-webmsx": {coreId: "webmsx"},
  "np2kai-pc98": {coreId: "np2kai"},
  "onscripter-yuri": {coreId: "onscripter_yuri"},
  "pcsx2-ps2": {coreId: "pcsx2"},
  "play-ps2": {coreId: "play"},
  "rpgmaker-2000": {coreId: "rpgmaker", engine: "RPG2000"},
  "rpgmaker-2003": {coreId: "rpgmaker", engine: "RPG2003"},
  "rpgmaker-mv": {coreId: "rpgmaker", engine: "RPGMV"},
  "rpgmaker-mz": {coreId: "rpgmaker", engine: "RPGMZ"},
  "rpgmaker-vx": {coreId: "rpgmaker", engine: "RPGVX"},
  "rpgmaker-vx-ace": {coreId: "rpgmaker", engine: "RPGVXACE"},
  "rpgmaker-xp": {coreId: "rpgmaker", engine: "RPGXP"},
  samcoupe: {coreId: "samcoupeweb"},
  reallive: {coreId: "siglus"},
  avg32: {coreId: "siglus"},
  bgi: {coreId: "ethornell"},
  catsystem2: {coreId: "catsystem2_web"},
  renpy: {coreId: "renpy_web"},
  fvp: {coreId: "rfvp"},
  shiina: {coreId: "openshiina"},
  wolf: {coreId: "wolf_web"},
  livemaker: {coreId: "livenyan"},
  qlie: {coreId: "qlie"},
  n2system: {coreId: "n2system"},
  majiro: {coreId: "majiro"},
  nexas: {coreId: "opennexas"},
};

export function nativeTargetInputSchema(targetId: string): InputSchemaVariant | null {
  const mapped = nativeTargetToCore[targetId];
  try {
    return nativeInputSchema(mapped?.coreId ?? targetId, mapped?.engine);
  } catch {
    return null;
  }
}
