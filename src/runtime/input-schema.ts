import {createRetromDefaultControls, gamepadControls} from "../providers/emulatorjs/default-controls.js";
import {defaultStandardGamepadBindings, EJS_LABEL_TO_CANONICAL} from "../provider/input-mapping.js";
import type {RuntimeCanonicalActionV1, RuntimeInputMappingV1, RuntimePortInputMappingV1} from "../provider/module-api.js";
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
import {nativeInputSchema} from "./input-schema-native.js";

export type InputProfileMode = "STANDARD_PAD" | "RAW_KEYBOARD_WITH_PAD" | "GAMEPAD_ONLY";
export type InputActionGroup = "direction" | "action" | "shoulder" | "system" | "analog";

export type InputActionSpec = {
  id: RuntimeCanonicalActionV1;
  label: string;
  group: InputActionGroup;
  note?: string;
};

export type InputSchemaVariant = {
  mode: InputProfileMode;
  maxLocalPorts: 1 | 2 | 3 | 4;
  actions: readonly InputActionSpec[];
  defaults: RuntimeInputMappingV1;
};

export type InputSchema = InputSchemaVariant & {
  byPlatform?: Readonly<Record<string, InputSchemaVariant>>;
};

const ejsKeyToCode: Readonly<Record<string, string>> = {
  "up arrow": "ArrowUp",
  "down arrow": "ArrowDown",
  "left arrow": "ArrowLeft",
  "right arrow": "ArrowRight",
  "numpad 0": "Numpad0",
  "numpad 1": "Numpad1",
  "numpad 2": "Numpad2",
  "numpad 3": "Numpad3",
  "numpad 4": "Numpad4",
  "numpad 5": "Numpad5",
  "numpad 6": "Numpad6",
  "numpad 7": "Numpad7",
  "numpad 8": "Numpad8",
  "numpad 9": "Numpad9",
  space: "Space",
  enter: "Enter",
  shift: "ShiftLeft",
  ctrl: "ControlLeft",
  alt: "AltLeft",
  tab: "Tab",
  backspace: "Backspace",
};

function convertEjsKeyName(raw: string | undefined): string | null {
  if (!raw) {return null;}
  const lower = raw.trim().toLowerCase();
  if (!lower) {return null;}
  if (lower in ejsKeyToCode) {return ejsKeyToCode[lower];}
  if (/^[a-z]$/u.test(lower)) {return `Key${lower.toUpperCase()}`;}
  if (/^[0-9]$/u.test(lower)) {return `Digit${lower}`;}
  return null;
}

const fourPlayerEjsCores = new Set([
  "fceumm", "nestopia", "snes9x", "bsnes", "mupen64plus_next", "parallel_n64",
  "pcsx_rearmed", "mednafen_psx_hw", "flycast", "flycast-atomiswave", "flycast-naomi", "flycast-naomi2",
  "fbneo", "fbalpha", "fbalpha2012_cps1", "fbalpha2012_cps2", "mame2003", "mame2003_plus", "supermodel",
  "neocd", "genesis_plus_gx", "genesis_plus_gx_wide", "picodrive", "yabause", "mednafen_pce", "opera",
]);

const singlePlayerEjsCores = new Set([
  "gambatte", "gearboy", "sameduck", "potator", "ardens", "mgba", "beetle_vb",
  "desmume", "desmume2015", "melonds", "azahar", "ppsspp", "mednafen_wswan",
  "mednafen_ngp", "handy", "gam4980", "lavaxemu", "prboom", "same_cdi", "daphne",
]);

function ejsMaxLocalPorts(coreId: string, profile: EjsProfile): 1 | 2 | 3 | 4 {
  if (singlePlayerEjsCores.has(coreId)) {return 1;}
  if (fourPlayerEjsCores.has(coreId)) {return 4;}
  return profile.p2Keyboard || profile.computerKeyboard ? 2 : 2;
}

function appendSlotActions(
  out: InputActionSpec[],
  seen: Set<RuntimeCanonicalActionV1>,
  slots: readonly SlotAction[],
  group: InputActionGroup,
  padMap: Readonly<Record<number, string>>,
) {
  for (const item of slots) {
    const label = padMap[item.slot];
    const actionId = label ? EJS_LABEL_TO_CANONICAL[label] : undefined;
    if (!actionId || seen.has(actionId)) {continue;}
    seen.add(actionId);
    out.push({id: actionId, label: item.action, group, ...(item.note ? {note: item.note} : {})});
  }
}

function appendAnalogActions(
  out: InputActionSpec[],
  seen: Set<RuntimeCanonicalActionV1>,
  analog: EjsProfile["analog"],
) {
  if (!analog) {return;}
  const left: readonly [RuntimeCanonicalActionV1, string][] = [
    ["lstick_up", "左摇杆上"], ["lstick_down", "左摇杆下"],
    ["lstick_left", "左摇杆左"], ["lstick_right", "左摇杆右"],
  ];
  const rightPrefix = analog === "c-buttons" ? "C 方向" : "右摇杆";
  const right: readonly [RuntimeCanonicalActionV1, string][] = [
    ["rstick_up", `${rightPrefix}上`], ["rstick_down", `${rightPrefix}下`],
    ["rstick_left", `${rightPrefix}左`], ["rstick_right", `${rightPrefix}右`],
  ];
  for (const [id, label] of left) {
    if (!seen.has(id)) {seen.add(id); out.push({id, label, group: "analog"});}
  }
  if (analog === "both" || analog === "c-buttons") {
    for (const [id, label] of right) {
      if (!seen.has(id)) {seen.add(id); out.push({id, label, group: "analog"});}
    }
  }
}

function buildEjsVariant(
  coreId: string,
  runtimeCore: string,
  gameUrl: string,
  profile: EjsProfile,
  maxPortsOverride?: 1 | 2 | 3 | 4,
): InputSchemaVariant {
  const padMap = gamepadControls(runtimeCore, gameUrl);
  const rawDefaults = createRetromDefaultControls(runtimeCore, gameUrl);
  const maxLocalPorts = maxPortsOverride ?? ejsMaxLocalPorts(coreId, profile);
  const mode: InputProfileMode = profile.computerKeyboard ? "RAW_KEYBOARD_WITH_PAD" : "STANDARD_PAD";

  const actions: InputActionSpec[] = [
    {id: "dpad_up", label: "方向上", group: "direction"},
    {id: "dpad_down", label: "方向下", group: "direction"},
    {id: "dpad_left", label: "方向左", group: "direction"},
    {id: "dpad_right", label: "方向右", group: "direction"},
  ];
  const seen = new Set<RuntimeCanonicalActionV1>(["dpad_up", "dpad_down", "dpad_left", "dpad_right"]);
  appendSlotActions(actions, seen, profile.actions, "action", padMap);
  appendSlotActions(actions, seen, profile.shoulders ?? [], "shoulder", padMap);
  appendSlotActions(actions, seen, profile.system ?? defaultSystem, "system", padMap);
  appendAnalogActions(actions, seen, profile.analog);

  const actionIds = actions.map((item) => item.id);
  const ports: RuntimeInputMappingV1["ports"] = {};
  for (let port = 0; port < maxLocalPorts; port += 1) {
    const key = port as 0 | 1 | 2 | 3;
    const keyboard: NonNullable<RuntimePortInputMappingV1["keyboard"]> = {};
    for (const id of actionIds) {keyboard[id] = [];}
    if (mode === "STANDARD_PAD") {
      const playerControls = rawDefaults[port] ?? {};
      for (const [slotKey, binding] of Object.entries(playerControls)) {
        const label = padMap[Number(slotKey)];
        const actionId = label ? EJS_LABEL_TO_CANONICAL[label] : undefined;
        const code = convertEjsKeyName(binding.value);
        if (actionId && code && seen.has(actionId) && !keyboard[actionId]!.includes(code)) {
          keyboard[actionId] = [...keyboard[actionId]!, code];
        }
      }
    }
    ports[key] = {
      keyboard,
      gamepad: defaultStandardGamepadBindings(actionIds),
    };
  }
  return {mode, maxLocalPorts, actions, defaults: {ports}};
}

function runtimeCoreFromBinding(coreId: string, targetId: string): string {
  if (targetId.startsWith("flycast-")) {return "flycast";}
  if (targetId === "genesis-plus-gx-cd") {return "genesis_plus_gx";}
  if (targetId === "atari800-xegs") {return "atari800";}
  return coreId;
}

export function bindingInputSchema(binding: {
  coreId: string;
  providerId: string;
  targetId: string;
  platformIds: readonly string[];
  engine?: string;
}): InputSchema {
  if (binding.providerId !== "emulatorjs") {
    return nativeInputSchema(binding.coreId, binding.engine);
  }
  const profileKey = binding.targetId.startsWith("flycast-") || binding.targetId === "atari800-xegs"
    ? binding.targetId : binding.coreId;
  const runtimeCore = runtimeCoreFromBinding(binding.coreId, binding.targetId);
  const profile = ejsCoreProfiles[profileKey] ?? twoButtonNintendo;
  const base = buildEjsVariant(profileKey, runtimeCore, "game.bin", profile);
  const byPlatform: Record<string, InputSchemaVariant> = {};

  if (binding.coreId === "genesis_plus_gx") {
    for (const [platform, url, maxPorts] of [
      ["gamegear", "game.gg", 1],
      ["sg1000", "game.sg", 2],
      ["multivision", "game.sg", 2],
    ] as const) {
      if (binding.platformIds.includes(platform)) {
        byPlatform[platform] = buildEjsVariant(profileKey, runtimeCore, url, segaTwoButtonProfile, maxPorts);
      }
    }
  }
  if (binding.coreId === "mgba" && binding.platformIds.includes("gbc")) {
    byPlatform.gbc = buildEjsVariant(profileKey, runtimeCore, "game.gbc", handheldTwoButton, 1);
  }
  if (binding.coreId === "puae" && binding.platformIds.includes("amigacd32")) {
    byPlatform.amigacd32 = buildEjsVariant(profileKey, runtimeCore, "game.cue", {
      ...snesProfile,
      summary: "Amiga CD32",
      actions: [
        {slot: 0, action: "红键（确认 / 射击）"}, {slot: 8, action: "蓝键（跳跃 / 取消）"},
        {slot: 1, action: "绿键"}, {slot: 9, action: "黄键"},
      ],
      system: [{slot: 3, action: "Play / 暂停"}],
      p2Keyboard: false,
    }, 2);
  }
  if (binding.coreId === "cap32" && binding.platformIds.includes("gx4000")) {
    byPlatform.gx4000 = buildEjsVariant(profileKey, runtimeCore, "game.cpr", {
      summary: "GX4000",
      actions: [{slot: 8, action: "Fire 1"}, {slot: 0, action: "Fire 2"}],
      system: [{slot: 3, action: "Start"}],
    }, 2);
  }

  return Object.keys(byPlatform).length > 0 ? {...base, byPlatform} : base;
}
