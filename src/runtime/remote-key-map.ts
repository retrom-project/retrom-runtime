type RemoteKeyBindingRef = {
  providerId: string;
  coreId: string;
  targetId: string;
};

const POSITIONAL_EJS_CORES = new Set([
  "daphne", "dosbox_pure", "flycast", "neocd", "o2em", "puae",
  "fbalpha", "fbneo", "fbalpha2012_cps1", "fbalpha2012_cps2", "mame2003", "mame2003_plus",
  "supermodel", "pcsx_rearmed", "mednafen_psx_hw", "ppsspp",
  "atari800", "a5200", "freechaf", "hatarib",
  "vice_x128", "vice_x64", "vice_x64sc", "vice_xpet", "vice_xplus4", "vice_xvic",
]);

const PRIMARY_BUTTON_EJS_CORES = new Set([
  "mednafen_ngp", "smsplus", "prosystem", "stella2014", "81", "theodore",
]);

function faceOverrides(
  j: number,
  k: number,
  l: number,
  i: number,
  extra?: Readonly<Record<string, number>>,
): Record<string, number> {
  return {
    KeyJ: j,
    KeyZ: j,
    KeyK: k,
    KeyX: k,
    KeyL: l,
    KeyU: l,
    KeyI: i,
    KeyC: i,
    ...extra,
  };
}

const SPECIAL_EJS_OVERRIDES: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  mupen64plus_next: faceOverrides(0, 2, 1, 3),
  parallel_n64: faceOverrides(0, 2, 1, 3),
  genesis_plus_gx: faceOverrides(1, 5, 0, 3),
  genesis_plus_gx_wide: faceOverrides(1, 5, 0, 3),
  picodrive: faceOverrides(1, 5, 0, 3),
  yabause: faceOverrides(1, 5, 0, 2),
  opera: faceOverrides(1, 2, 0, 3),
  same_cdi: faceOverrides(1, 2, 0, 3),
  quasi88: faceOverrides(1, 9, 3, 2, {Digit1: 0, Digit2: 0, Enter: 0, NumpadEnter: 0}),
};

const POSITIONAL_OVERRIDES = faceOverrides(0, 1, 2, 3);
const PRIMARY_BUTTON_OVERRIDES = faceOverrides(0, 1, 3, 2);
const LETTER_ORIENTED_OVERRIDES = faceOverrides(1, 0, 3, 2);

const NXENGINE_OVERRIDES = faceOverrides(0, 1, 2, 3, {
  Enter: 0,
  NumpadEnter: 0,
  Space: 0,
  Escape: 8,
});

const CONFIRM_ON_A_OVERRIDES = faceOverrides(0, 1, 2, 3, {
  Enter: 0,
  NumpadEnter: 0,
  Space: 0,
  Escape: 1,
});

const SPACE_ON_A_OVERRIDES = faceOverrides(0, 1, 2, 3, {
  Space: 0,
  Escape: 1,
});

const POKEMINI_OVERRIDES = faceOverrides(0, 1, 2, 3, {
  Space: 8,
});

const CONFIRM_ON_A_RUNTIME_CORES = new Set([
  "butterscotch_gamemaker", "butterscotch",
  "rpgmaker_2000", "rpgmaker_2003", "rpgmaker_xp", "rpgmaker_vx", "rpgmaker_vx_ace",
  "rpgmaker_mv", "rpgmaker_mz", "rpgmaker",
  "wolf", "wolf_web",
  "renpy", "renpy_web",
  "catsystem2", "catsystem2_web",
  "vmrp",
  "j2me",
  "eka2l1",
  "samcoupe", "samcoupeweb",
]);

const SPACE_ON_A_RUNTIME_CORES = new Set([
  "flash_ruffle", "ruffle",
  "msx_webmsx", "webmsx",
]);

/**
 * Declares per-core keyboard-code -> W3C Standard Gamepad button bit overrides
 * for remote multiplayer guests so Retrom Host does not hardcode core IDs.
 */
export function bindingRemoteKeyMap(binding: RemoteKeyBindingRef): Record<string, number> {
  const target = (binding.targetId || binding.coreId).replaceAll("-", "_");
  if (binding.providerId !== "emulatorjs") {
    return {...resolveRuntimeOverrides(target)};
  }
  const core = target.startsWith("flycast_")
    ? "flycast"
    : target === "genesis_plus_gx_cd"
      ? "genesis_plus_gx"
      : target;
  if (POSITIONAL_EJS_CORES.has(core)) {
    return {...POSITIONAL_OVERRIDES};
  }
  if (PRIMARY_BUTTON_EJS_CORES.has(core)) {
    return {...PRIMARY_BUTTON_OVERRIDES};
  }
  return {...(SPECIAL_EJS_OVERRIDES[core] ?? LETTER_ORIENTED_OVERRIDES)};
}

function resolveRuntimeOverrides(core: string): Readonly<Record<string, number>> {
  if (core === "nxengine") {
    return NXENGINE_OVERRIDES;
  }
  if (CONFIRM_ON_A_RUNTIME_CORES.has(core)) {
    return CONFIRM_ON_A_OVERRIDES;
  }
  if (SPACE_ON_A_RUNTIME_CORES.has(core)) {
    return SPACE_ON_A_OVERRIDES;
  }
  if (core === "gbe_pokemini" || core === "gbe_plus") {
    return POKEMINI_OVERRIDES;
  }
  return POSITIONAL_OVERRIDES;
}
