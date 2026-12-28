import type {
  RuntimeCanonicalActionV1,
  RuntimeGamepadSourceV1,
  RuntimeInputMappingV1,
  RuntimePortInputMappingV1,
  RuntimePortRoutingV1,
} from "./generated/provider-module-v1.js";

export const CANONICAL_ACTIONS: readonly RuntimeCanonicalActionV1[] = [
  "dpad_up", "dpad_down", "dpad_left", "dpad_right",
  "south", "east", "west", "north",
  "l1", "r1", "l2", "r2", "l3", "r3",
  "select", "start",
  "lstick_up", "lstick_down", "lstick_left", "lstick_right",
  "rstick_up", "rstick_down", "rstick_left", "rstick_right",
] as const;

export const CANONICAL_ACTION_SET: ReadonlySet<string> = new Set(CANONICAL_ACTIONS);

export const ACTION_TO_STANDARD_BUTTON: Readonly<Partial<Record<RuntimeCanonicalActionV1, number>>> = {
  south: 0,
  east: 1,
  west: 2,
  north: 3,
  l1: 4,
  r1: 5,
  l2: 6,
  r2: 7,
  select: 8,
  start: 9,
  l3: 10,
  r3: 11,
  dpad_up: 12,
  dpad_down: 13,
  dpad_left: 14,
  dpad_right: 15,
};

export const ACTION_TO_STANDARD_AXIS: Readonly<
  Partial<Record<RuntimeCanonicalActionV1, {readonly axis: 0 | 1 | 2 | 3; readonly dir: -1 | 1}>>
> = {
  lstick_left: {axis: 0, dir: -1},
  lstick_right: {axis: 0, dir: 1},
  lstick_up: {axis: 1, dir: -1},
  lstick_down: {axis: 1, dir: 1},
  rstick_left: {axis: 2, dir: -1},
  rstick_right: {axis: 2, dir: 1},
  rstick_up: {axis: 3, dir: -1},
  rstick_down: {axis: 3, dir: 1},
};

export const EJS_LABEL_TO_CANONICAL: Readonly<Record<string, RuntimeCanonicalActionV1>> = {
  BUTTON_1: "south",
  BUTTON_2: "east",
  BUTTON_3: "west",
  BUTTON_4: "north",
  LEFT_TOP_SHOULDER: "l1",
  RIGHT_TOP_SHOULDER: "r1",
  LEFT_BOTTOM_SHOULDER: "l2",
  RIGHT_BOTTOM_SHOULDER: "r2",
  SELECT: "select",
  START: "start",
  LEFT_STICK: "l3",
  RIGHT_STICK: "r3",
  DPAD_UP: "dpad_up",
  DPAD_DOWN: "dpad_down",
  DPAD_LEFT: "dpad_left",
  DPAD_RIGHT: "dpad_right",
  "LEFT_STICK_X:-1": "lstick_left",
  "LEFT_STICK_X:+1": "lstick_right",
  "LEFT_STICK_Y:-1": "lstick_up",
  "LEFT_STICK_Y:+1": "lstick_down",
  "RIGHT_STICK_X:-1": "rstick_left",
  "RIGHT_STICK_X:+1": "rstick_right",
  "RIGHT_STICK_Y:-1": "rstick_up",
  "RIGHT_STICK_Y:+1": "rstick_down",
};

const KEY_CODE_PATTERN = /^[A-Za-z0-9_]{1,32}$/u;
const MAX_KEYS_PER_ACTION = 4;
const MAX_GAMEPAD_SOURCES_PER_ACTION = 2;

export function defaultGamepadSource(action: RuntimeCanonicalActionV1): RuntimeGamepadSourceV1 | null {
  const button = ACTION_TO_STANDARD_BUTTON[action];
  if (button !== undefined) {return {kind: "button", index: button};}
  const axis = ACTION_TO_STANDARD_AXIS[action];
  if (axis) {return {kind: "axis", index: axis.axis, dir: axis.dir};}
  return null;
}

export function defaultStandardGamepadBindings(
  actions: readonly RuntimeCanonicalActionV1[] = CANONICAL_ACTIONS,
): Partial<Record<RuntimeCanonicalActionV1, RuntimeGamepadSourceV1[]>> {
  const result: Partial<Record<RuntimeCanonicalActionV1, RuntimeGamepadSourceV1[]>> = {};
  for (const action of actions) {
    const source = defaultGamepadSource(action);
    if (source) {result[action] = [source];}
  }
  return result;
}

export function validGamepadSource(value: unknown): value is RuntimeGamepadSourceV1 {
  if (!isRecord(value)) {return false;}
  if (value.kind === "button") {
    return Object.keys(value).length === 2 &&
      typeof value.index === "number" && Number.isInteger(value.index) && value.index >= 0 && value.index <= 16;
  }
  if (value.kind === "axis") {
    return Object.keys(value).length === 3 &&
      typeof value.index === "number" && Number.isInteger(value.index) && value.index >= 0 && value.index <= 3 &&
      (value.dir === -1 || value.dir === 1);
  }
  return false;
}

function validPortMapping(value: unknown): value is RuntimePortInputMappingV1 {
  if (!isRecord(value)) {return false;}
  for (const key of Object.keys(value)) {
    if (key !== "keyboard" && key !== "gamepad") {return false;}
  }
  if (value.keyboard !== undefined && !validKeyboardMap(value.keyboard)) {return false;}
  if (value.gamepad !== undefined && !validGamepadMap(value.gamepad)) {return false;}
  return true;
}

function validKeyboardMap(value: unknown): boolean {
  if (!isRecord(value)) {return false;}
  for (const [action, codes] of Object.entries(value)) {
    if (!CANONICAL_ACTION_SET.has(action) || !Array.isArray(codes) || codes.length > MAX_KEYS_PER_ACTION) {return false;}
    if (!codes.every((code) => typeof code === "string" && KEY_CODE_PATTERN.test(code))) {return false;}
  }
  return true;
}

function validGamepadMap(value: unknown): boolean {
  if (!isRecord(value)) {return false;}
  for (const [action, sources] of Object.entries(value)) {
    if (!CANONICAL_ACTION_SET.has(action) || !Array.isArray(sources) || sources.length > MAX_GAMEPAD_SOURCES_PER_ACTION) {return false;}
    if (!sources.every(validGamepadSource)) {return false;}
  }
  return true;
}

export function validInputMapping(value: unknown): value is RuntimeInputMappingV1 {
  if (!isRecord(value) || Object.keys(value).length !== 1 || !isRecord(value.ports)) {return false;}
  for (const [portKey, portMapping] of Object.entries(value.ports)) {
    if (!["0", "1", "2", "3"].includes(portKey)) {return false;}
    if (portMapping !== undefined && !validPortMapping(portMapping)) {return false;}
  }
  return true;
}

export function validPortRouting(value: unknown): value is RuntimePortRoutingV1 {
  if (!isRecord(value)) {return false;}
  for (const key of Object.keys(value)) {
    if (key !== "gamepadAssignments" && key !== "remoteOwnedPorts") {return false;}
  }
  if (value.gamepadAssignments !== undefined && !validGamepadAssignments(value.gamepadAssignments)) {return false;}
  if (value.remoteOwnedPorts !== undefined && !validRemoteOwnedPorts(value.remoteOwnedPorts)) {return false;}
  return true;
}

function validGamepadAssignments(value: unknown): boolean {
  if (!isRecord(value)) {return false;}
  for (const [portKey, target] of Object.entries(value)) {
    if (!["0", "1", "2", "3"].includes(portKey)) {return false;}
    if (target !== undefined && target !== null && target !== "auto" &&
      !(typeof target === "number" && Number.isInteger(target) && target >= 0 && target <= 255)) {return false;}
  }
  return true;
}

function validRemoteOwnedPorts(value: unknown): boolean {
  return Array.isArray(value) && value.length <= 4 &&
    value.every((port) => typeof port === "number" && Number.isInteger(port) && port >= 0 && port <= 3);
}

export function cloneInputMapping(mapping: RuntimeInputMappingV1 | null | undefined): RuntimeInputMappingV1 | null {
  if (!mapping) {return null;}
  const ports: RuntimeInputMappingV1["ports"] = {};
  for (const port of [0, 1, 2, 3] as const) {
    const entry = mapping.ports[port];
    if (!entry) {continue;}
    const keyboard: NonNullable<RuntimePortInputMappingV1["keyboard"]> = {};
    if (entry.keyboard) {
      for (const [action, codes] of Object.entries(entry.keyboard)) {
        if (codes) {keyboard[action as RuntimeCanonicalActionV1] = [...codes];}
      }
    }
    const gamepad: NonNullable<RuntimePortInputMappingV1["gamepad"]> = {};
    if (entry.gamepad) {
      for (const [action, sources] of Object.entries(entry.gamepad)) {
        if (sources) {gamepad[action as RuntimeCanonicalActionV1] = sources.map((s) => ({...s}));}
      }
    }
    ports[port] = {
      ...(entry.keyboard ? {keyboard} : {}),
      ...(entry.gamepad ? {gamepad} : {}),
    };
  }
  return {ports};
}

export function clonePortRouting(routing: RuntimePortRoutingV1 | null | undefined): RuntimePortRoutingV1 | null {
  if (!routing) {return null;}
  return {
    ...(routing.gamepadAssignments ? {gamepadAssignments: {...routing.gamepadAssignments}} : {}),
    ...(routing.remoteOwnedPorts ? {remoteOwnedPorts: [...new Set(routing.remoteOwnedPorts)].sort((a, b) => a - b)} : {}),
  };
}

export function hasKeyboardMapping(mapping: RuntimeInputMappingV1 | null | undefined): boolean {
  if (!mapping) {return false;}
  return ([0, 1, 2, 3] as const).some((port) => mapping.ports[port]?.keyboard !== undefined);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
