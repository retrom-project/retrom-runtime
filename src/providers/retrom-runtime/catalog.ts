import {ai5Adapter, ai5Target} from "./ai5-declaration.js";
import {artemisAdapter, artemisTarget} from "./artemis-declaration.js";
import {bgiAdapter, bgiTarget} from "./bgi-declaration.js";
import {j2meScreenSizes} from "../../j2me/parameters.js";
import {loveAdapter, loveTarget} from "./love-declaration.js";
import {majiroAdapter, majiroTarget} from "./majiro-declaration.js";
import {mameAdapter, mameAppleTarget, mameApple2eTarget, mameAtomTarget, mameColecoTarget,
  mamePV1000Target, mameSG1000Target, mameArcadeTarget} from "./mame-declaration.js";
import {providerVersion} from "../../provider/version.js";
import {filterVideoModes} from "../../provider/canvas-video-filter.js";
import {standardRenderResolutions} from "../../provider/render-resolution.js";
import {contentLimits} from "../../content-io/limits.js";
import {optionalTranslationContentIO, optionalTranslationInput, panCjkFallbackFontAssetPath} from "../../provider/translation-hook.js";
import {archiveFetchPolicy, discRangeFetchPolicy, eagerPolicy, mkxpFetchPolicy, runtimeGamePolicy} from "../../provider/content-policies.js";
import jsbeebSiteAssets from "../../jsbeeb/site-assets.json" with {type: "json"};
import apple2SiteAssets from "../../apple2js/site-assets.json" with {type: "json"};
import {pspAdapter, pspTarget} from "./psp-declaration.js";
import {gbeAdapter, gbeTarget} from "./gbe-pokemini-declaration.js";
import {storageAdapters} from "../../provider/checkpoint-storage.js";
import {n2systemAdapter, n2systemTarget} from "./n2system-declaration.js";
import {opennexasAdapter, nexasTarget} from "./opennexas-declaration.js";
import {np2kaiAdapter, np2kaiTarget} from "./np2kai-declaration.js";
import {px68kAdapter, px68kTarget} from "./px68k-declaration.js";
import {qlieAdapter, qlieTarget} from "./qlie-declaration.js";
import {scummvmAdapter, scummvmTarget} from "./scummvm-declaration.js";
import {openshiinaAdapter, shiinaTarget} from "./openshiina-declaration.js";
import {dolphinAdapter, dolphinTarget, dolphinWiiTarget} from "./dolphin-declaration.js";
import {pcsx2Adapter, pcsx2Target} from "./pcsx2-declaration.js";
import {playAdapter, playTarget} from "./play-declaration.js";
import {avg32Adapter, avg32Target, realliveAdapter, realliveTarget, siglusAdapter, siglusTarget} from "./siglus-declaration.js";
import {systemnnnAdapter, systemnnnTarget} from "./systemnnn-declaration.js";
import {catsystem2Adapter, catsystem2Target} from "./catsystem2-declaration.js";
import {softpal} from "./native-vn-declaration.js";
import {cmvsAdapter, cmvsTarget} from "./cmvs-declaration.js";
import {livenyanAdapter, livemakerTarget} from "./livenyan-declaration.js";
import {yurisAdapter, yurisTarget} from "./yuris-declaration.js";
import {rfvpAdapter, fvpTarget} from "./fvp-declaration.js";
import {renpyAdapter, renpyTarget} from "./renpy-declaration.js";
import {system3Adapter, system3Target} from "./system3-declaration.js";
import {xsystem35Adapter, xsystem35Target} from "./xsystem35-declaration.js";
import {xsystem4Adapter, xsystem4Target} from "./xsystem4-declaration.js";
import {wolfAdapter, wolfTarget} from "./wolf-declaration.js";
import {vmrpAdapter, vmrpTarget} from "./vmrp-declaration.js";
import {eka2l1Adapter, eka2l1Target} from "./eka2l1-declaration.js";
import {
  defineAdapter,
  defineProvider,
  defineTarget,
  type AdapterDeclaration,
  type FrameMode,
  type ProviderCapabilities,
  type ResourceKind,
  type TargetOptionsSchema,
} from "../../provider/declarations.js";

const noOptionsSchema = {
  additionalProperties: false, properties: {}, required: [], type: "object",
} as const satisfies TargetOptionsSchema;
const j2meOptionsSchema = {
  additionalProperties: false,
  properties: {screenSize: {enum: [...j2meScreenSizes], type: "string"}},
  required: [],
  type: "object",
} as const satisfies TargetOptionsSchema;
const nativeRpgOptionsSchema = {
  additionalProperties: false,
  properties: {
    overlayRoot: {format: "safe-path", maxLength: 240, type: "string"},
  },
  required: [],
  type: "object",
} as const satisfies TargetOptionsSchema;
const onsOptionsSchema = {
  additionalProperties: false,
  properties: {scriptEncoding: {enum: ["gbk", "sjis", "utf8"], type: "string"}},
  required: ["scriptEncoding"],
  type: "object",
} as const satisfies TargetOptionsSchema;
const kirikiriOptionsSchema = {
  additionalProperties: false,
  properties: {
    startupXp3Path: {format: "safe-path", maxLength: 240, type: ["string", "null"]},
    engineMode: {enum: ["AUTO", "KIRIKIRI2", "KIRIKIRI_Z"], type: "string"},
    overlayRoot: {format: "safe-path", maxLength: 240, type: "string"},
    overlayArchives: {type: "array", maxItems: 32, items: {format: "safe-path", maxLength: 240, type: "string"}},
    engineArguments: {type: "array", maxItems: 64, items: {type: "string", minLength: 1, maxLength: 1024}},
    steamService: {enum: ["DISABLED", "LOCAL"], type: "string"},
  },
  required: ["startupXp3Path"],
  type: "object",
} as const satisfies TargetOptionsSchema;

const rpgCapabilities = capabilities(true, true, true);
const nativeCapabilities = capabilities(true, true, true);
const standardCapabilities = capabilities(true, false, true);
const isolatedCapabilities = capabilities(true, true, true);
const wasm4Capabilities = capabilities(true, true, true);

const adapters = [
  ai5Adapter,
  artemisAdapter,
  avg32Adapter,
  bgiAdapter,
  catsystem2Adapter,
  cmvsAdapter, dolphinAdapter, livenyanAdapter, softpal.adapter,
  realliveAdapter,
  siglusAdapter,
  systemnnnAdapter,
  loveAdapter,
  majiroAdapter,
  mameAdapter,
  defineAdapter({id: "nxengine-web", kind: "NXENGINE_WEB", abi: "nxengine-host-v1",
    capabilities: capabilities(true, true, true),
    checkpoint: {writeFormat: "nxengine-game-save-v1", readFormats: ["nxengine-game-save-v1"], semantics: "GAME_SAVE"}}),
  n2systemAdapter,
  opennexasAdapter,
  np2kaiAdapter, gbeAdapter,
  defineAdapter({id: "openbor-web", kind: "OPENBOR_WEB", abi: "openbor-host-v1",
    capabilities: capabilities(true, true, true),
    checkpoint: {writeFormat: "openbor-game-save-v1", readFormats: ["openbor-game-save-v1"], semantics: "GAME_SAVE"}}),
  px68kAdapter,
  qlieAdapter,
  adapter("webmsx-web", "WEBMSX_WEB", "webmsx-host-v1", "webmsx-state-v1", standardCapabilities),
  adapter("jsbeeb-web", "JSBEEB_WEB", "jsbeeb-web-v1", "jsbeeb-snapshot-gzip-v1", capabilities(true, false, true)),
  defineAdapter({id: "apple2js-web", kind: "APPLE2JS_WEB", abi: "apple2js-web-v1",
    capabilities: capabilities(true, false, true),
    checkpoint: {semantics: "INSTANT", writeFormat: "apple2js-state-v1", readFormats: [
      "apple2js-state-v1",
    ]}}),
  defineAdapter({id: "samcoupe-web", kind: "SAMCOUPE_WEB", abi: "samcoupe-web-v1",
    capabilities: capabilities(true, false, true),
    checkpoint: {writeFormat: "samcoupe-disk-save-v1", readFormats: ["samcoupe-disk-save-v1"], semantics: "GAME_SAVE"}}),
  pcsx2Adapter,
  playAdapter,
  pspAdapter,
  defineAdapter({id: "ruffle-web", kind: "RUFFLE_WEB", abi: "ruffle-host-v1",
    capabilities: capabilities(true, false, true),
    checkpoint: {writeFormat: "ruffle-sharedobjects-v1", readFormats: ["ruffle-sharedobjects-v1"], semantics: "GAME_SAVE"}}),
  scummvmAdapter,
  defineAdapter({id: "tic80-web", kind: "TIC80_WEB", abi: "tic80-pmem-v1",
    capabilities: capabilities(true, true, true),
    checkpoint: {writeFormat: "tic80-pmem-v1", readFormats: ["tic80-pmem-v1"], semantics: "GAME_SAVE"}}),
  adapter("fake08-web", "FAKE08_WEB", "fake08-state-v1", "fake08-state-v1", capabilities(true, true, true)),
  defineAdapter({id: "butterscotch-web", kind: "BUTTERSCOTCH_WEB", abi: "butterscotch-native-save-v1",
    capabilities: capabilities(true, false, true),
    checkpoint: {writeFormat: "butterscotch-game-save-v1", readFormats: ["butterscotch-game-save-v1"], semantics: "GAME_SAVE"}}),
  rpgAdapter("easyrpg-web", "EASYRPG_WEB", "easyrpg-save", rpgCapabilities),
  defineAdapter({
    id: "j2me-minijvm-web", kind: "J2ME_MINIJVM_WEB", abi: "j2me-rms",
    capabilities: capabilities(true, true, true),
    checkpoint: {writeFormat: "j2me-rms-bundle-v1", readFormats: ["j2me-rms-bundle-v1"], semantics: "GAME_SAVE"},
  }),
  defineAdapter({id: "kirikiri2-web", kind: "KIRIKIRI2_WEB", abi: "kirikiri-content-io-v1",
    capabilities: capabilities(true, true, true),
    checkpoint: {writeFormat: "kirikiri-game-save-v1", readFormats: ["kirikiri-game-save-v1"], semantics: "GAME_SAVE"}}),
  rpgAdapter("mkxp-libretro-web", "MKXP_LIBRETRO_WEB", "mkxp-content-io-v1", rpgCapabilities),
  rpgAdapter("native-web", "NATIVE_WEB", "native-save", nativeCapabilities),
  defineAdapter({id: "ons-yuri-web", kind: "ONS_YURI_WEB", abi: "ons-content-io-v1",
    capabilities: standardCapabilities,
    checkpoint: {writeFormat: "ons-game-save-v1", readFormats: ["ons-game-save-v1"], semantics: "GAME_SAVE"}}),
  adapter("tyranoscript-web", "TYRANOSCRIPT_WEB", "tyranoscript-snapshot-v1",
    "tyranoscript-snapshot-v1", isolatedCapabilities),
  adapter("wasm4-web", "WASM4_WEB", "wasm4-state-v1", "wasm4-state-v1", wasm4Capabilities),
  yurisAdapter,
  rfvpAdapter,
  renpyAdapter,
  system3Adapter,
  xsystem35Adapter,
  xsystem4Adapter,
  openshiinaAdapter,
  vmrpAdapter,
  eka2l1Adapter,
  wolfAdapter,
] as const;

const targets = [
  ai5Target,
  defineTarget({
    ...target("apple2-apple2js", "Apple IIe (Apple2JS)", "apple2js-web", noOptionsSchema, false,
      "SAME_ORIGIN_BLANK", "ROM_BLOB", 32 * 1024 * 1024,
      apple2SiteAssets.map((path) => `assets/apple2js/site/${path}`)),
    coreAssetPaths: apple2SiteAssets.filter(path => path.endsWith(".js")).map(path => `assets/apple2js/site/${path}`),
    inputs: [
      {cardinality: "ONE", kind: "ROM_BLOB", optional: false, role: "game"},
      {cardinality: "ONE", kind: "EXTERNAL_FILE_SET", optional: false, role: "external"},
    ],
    contentIO: {game: runtimeGamePolicy("apple2-apple2js"), external: eagerPolicy(16 * 1024)},
  }),
  artemisTarget,
  avg32Target,
  defineTarget({
    ...target("bbc-jsbeeb", "BBC Micro (jsbeeb)", "jsbeeb-web", noOptionsSchema, false,
      "SAME_ORIGIN_BLANK", "ROM_BLOB", 32 * 1024 * 1024,
      jsbeebSiteAssets.map((path) => `assets/jsbeeb/site/${path}`)),
    coreAssetPaths: jsbeebSiteAssets.filter(path => path.endsWith(".js")).map(path => `assets/jsbeeb/site/${path}`),
    inputs: [
      {cardinality: "ONE", kind: "ROM_BLOB", optional: false, role: "game"},
      {cardinality: "ONE", kind: "EXTERNAL_FILE_SET", optional: false, role: "external"},
    ],
    contentIO: {game: runtimeGamePolicy("bbc-jsbeeb"), external: eagerPolicy(1024 * 1024)},
    hostKeyboardShortcuts: ["MENU"],
  }),
  bgiTarget,
  defineTarget({...target(
    "butterscotch-gamemaker", "GameMaker (Butterscotch)", "butterscotch-web", noOptionsSchema,
    true, "SAME_ORIGIN_BLANK", "FILE_TREE", 16 * 1024 * 1024,
    ["assets/butterscotch/butterscotch.mjs", "assets/butterscotch/butterscotch.wasm",
      "assets/butterscotch/worker.mjs"],
  ), coreAssetPaths: ["assets/butterscotch/butterscotch.mjs", "assets/butterscotch/butterscotch.wasm"],
  fetchPolicy: discRangeFetchPolicy, videoModes: ["original", "pixel", "smooth"]}),
  catsystem2Target,
  cmvsTarget,
  dolphinTarget,
  dolphinWiiTarget,
  eka2l1Target,
  target("fake08", "PICO-8 (FAKE-08)", "fake08-web", noOptionsSchema, false, "SAME_ORIGIN_BLANK", "ROM_BLOB",
    4194380, ["assets/fake08/fake08-retrom.mjs", "assets/fake08/fake08-retrom.wasm"]),
  defineTarget({...target("flash-ruffle", "Flash (Ruffle)", "ruffle-web", noOptionsSchema, false, "SAME_ORIGIN_BLANK", "ROM_BLOB",
    8 * 1024 * 1024, ["assets/ruffle/ruffle.js", "assets/ruffle/core.ruffle.js", "assets/ruffle/ruffle.wasm"]),
  videoModes: ["original", "pixel", "smooth"]}),
  fvpTarget,
  gbeTarget,
  target(
    "j2me", "Java ME", "j2me-minijvm-web", j2meOptionsSchema,
    true, "SAME_ORIGIN_BLANK", "ROM_BLOB", 2 * 1024 * 1024,
    ["assets/j2me/j2me-runtime.js", "assets/j2me/runtime-loader.js", "assets/j2me/runtime.js",
      "assets/j2me/runtime.wasm", "assets/j2me/runtime.data", "assets/j2me/runtime.worker.js",
      "assets/j2me/audio-transcoder.wasm", "assets/j2me/audio-transcoder.worker.js"],
  ),
  defineTarget({...target(
    "kirikiri2-kag", "KiriKiri2 KAG", "kirikiri2-web", kirikiriOptionsSchema,
    true, "SAME_ORIGIN_BLANK", "FILE_TREE", 64 * 1024 * 1024,
    ["assets/kirikiri/assets.zip", "assets/kirikiri/index.js", "assets/kirikiri/index.wasm",
      "assets/kirikiri/vlfs.js"],
  ), inputs: [{cardinality: "ONE", kind: "FILE_TREE", optional: false, role: "game"}, optionalTranslationInput],
  contentIO: {game: runtimeGamePolicy("kirikiri2-kag"), ...optionalTranslationContentIO()},
  fetchPolicy: archiveFetchPolicy, renderResolutions: standardRenderResolutions,
  videoModes: ["original", "smooth"]}),
  livemakerTarget,
  loveTarget,
  majiroTarget,
  mameAppleTarget, mameApple2eTarget, mameArcadeTarget, mameAtomTarget, mameColecoTarget,
  mamePV1000Target, mameSG1000Target,
  target("msx-webmsx", "MSX (WebMSX)", "webmsx-web", noOptionsSchema, false, "SAME_ORIGIN_BLANK", "ROM_BLOB",
    32 * 1024 * 1024, ["assets/webmsx/webmsx.js"]),
  n2systemTarget,
  nexasTarget,
  np2kaiTarget,
  target("nxengine", "Cave Story (NXEngine)", "nxengine-web", noOptionsSchema, false, "SAME_ORIGIN_BLANK", "FILE_TREE",
    16384, ["assets/nxengine/nxengine-retrom.mjs", "assets/nxengine/nxengine-retrom.wasm"]),
  defineTarget({...target(
    "onscripter-yuri", "ONScripter Yuri", "ons-yuri-web", onsOptionsSchema,
    false, "SAME_ORIGIN_BLANK", "FILE_TREE", 64 * 1024 * 1024,
    ["assets/ons/onsyuri.js", "assets/ons/onsyuri.wasm", "assets/ons/cjk-font.otf"],
  ), inputs: [{cardinality: "ONE", kind: "FILE_TREE", optional: false, role: "game"}, optionalTranslationInput],
  contentIO: {game: runtimeGamePolicy("onscripter-yuri"), ...optionalTranslationContentIO()},
  fetchPolicy: archiveFetchPolicy, videoModes: ["original", "smooth"]}),
  defineTarget({
    ...target("openbor", "OpenBOR", "openbor-web", noOptionsSchema, false, "SAME_ORIGIN_BLANK", "SEEKABLE_BLOB",
      16 * 1024 * 1024, ["assets/openbor/openbor.mjs", "assets/openbor/openbor.wasm"]),
    fetchPolicy: discRangeFetchPolicy,
  }),
  pcsx2Target,
  playTarget,
  pspTarget,
  px68kTarget,
  qlieTarget,
  realliveTarget,
  renpyTarget,
  easyRpgTarget("rpgmaker-2000", "RPG Maker 2000", "rpg2k"),
  easyRpgTarget("rpgmaker-2003", "RPG Maker 2003", "rpg2k3"),
  nativeRpgTarget("rpgmaker-mv", "RPG Maker MV", "RPGMV"),
  nativeRpgTarget("rpgmaker-mz", "RPG Maker MZ", "RPGMZ"),
  mkxpTarget("rpgmaker-vx", "RPG Maker VX", 2),
  mkxpTarget("rpgmaker-vx-ace", "RPG Maker VX Ace", 3),
  mkxpTarget("rpgmaker-xp", "RPG Maker XP", 1),
  defineTarget({
    ...target("samcoupe", "SAM Coupé (SamCoupeWeb)", "samcoupe-web", noOptionsSchema, false,
      "SAME_ORIGIN_BLANK", "ROM_BLOB", 17 * 1024 * 1024,
      ["assets/samcoupeweb/samcoupeweb.js", "assets/samcoupeweb/samcoupeweb.wasm",
        "assets/samcoupeweb/samcoupeweb.data"]),
    inputs: [
      {cardinality: "ONE", kind: "ROM_BLOB", optional: false, role: "game"},
      {cardinality: "ONE", kind: "EXTERNAL_FILE_SET", optional: false, role: "external"},
    ],
    contentIO: {game: runtimeGamePolicy("samcoupe"), external: eagerPolicy(32768)},
    hostKeyboardShortcuts: ["MENU"],
  }),
  scummvmTarget,
  shiinaTarget,
  siglusTarget,
  softpal.target,
  system3Target,
  systemnnnTarget,
  target("tic80", "TIC-80", "tic80-web", noOptionsSchema, false, "SAME_ORIGIN_BLANK", "ROM_BLOB",
    1100, ["assets/tic80/tic80-retrom.mjs", "assets/tic80/tic80-retrom.wasm"]),
  defineTarget({...target(
    "tyranoscript", "TyranoScript", "tyranoscript-web", {
      type: "object",
      additionalProperties: false,
      required: [],
      properties: {
        overlayRoot: {type: "string", format: "safe-path", maxLength: 240},
      },
    }, false,
    "ISOLATED_ORIGIN_RESOURCE", "ISOLATED_WEB", 32 * 1024 * 1024,
    ["assets/tyranoscript/bridge.js"],
  ),
  inputs: [
    {cardinality: "ONE", kind: "ISOLATED_WEB", optional: false, role: "game"},
    {cardinality: "ONE", kind: "ROM_BLOB", optional: true, role: "translation"},
  ],
  contentIO: {
    game: runtimeGamePolicy("tyranoscript"),
    translation: eagerPolicy(contentLimits.translationFile),
  },
  coreAssetPaths: [], videoModes: ["original", "smooth"]}),
  vmrpTarget,
  target(
    "wasm4", "WASM-4", "wasm4-web", noOptionsSchema, false, "SAME_ORIGIN_BLANK", "WASM4_CART",
    132144, ["assets/wasm4/wasm4-retrom.mjs"],
  ),
  wolfTarget,
  xsystem35Target,
  xsystem4Target,
  yurisTarget,
] as const;

export const retromRuntimeProviderDefinition = defineProvider({
  adapters: storageAdapters(adapters),
  providerApiVersion: 1,
  providerId: "retrom-runtime",
  providerVersion,
  targets,
});

function capabilities(
  checkpoint: boolean,
  frameCounter: boolean,
  volume: boolean,
): ProviderCapabilities {
  return {
    checkpoint,
    frameCounter,
    pause: true,
    screenshot: true,
    standardGamepad: true,
    volume,
  };
}

function rpgAdapter(id: string, kind: string, abi: string, capabilities: ProviderCapabilities) {
  return defineAdapter({id, kind, abi, capabilities,
    checkpoint: {semantics: "GAME_SAVE", writeFormat: "rpgmaker-game-save-v1", readFormats: ["rpgmaker-game-save-v1"]}});
}

function adapter(
  id: string,
  kind: string,
  abi: string,
  checkpointFormat: string,
  adapterCapabilities: ProviderCapabilities,
): AdapterDeclaration {
  return defineAdapter({
    abi,
    capabilities: adapterCapabilities,
    checkpoint: {semantics: "INSTANT", readFormats: [checkpointFormat], writeFormat: checkpointFormat},
    id,
    kind,
  });
}

function target(
  id: string,
  displayName: string,
  adapterId: string,
  targetOptionsSchema: TargetOptionsSchema,
  requiresThreads: boolean,
  frameMode: FrameMode,
  resourceKind: ResourceKind,
  checkpointMaxBytes: number,
  assetPaths: readonly string[],
  implementation: Readonly<Record<string, unknown>> = {},
) {
  return defineTarget({
    adapterId,
    assetPaths,
    coreAssetPaths: assetPaths,
    checkpointMaxBytes,
    displayName,
    frameMode,
    id,
    implementation,
    inputFilter: true,
    hostKeyboardShortcuts: ["MENU"],
    inputs: [{cardinality: "ONE", kind: resourceKind, optional: false, role: "game"}],
    contentIO: {game: runtimeGamePolicy(id)},
    nativeSettings: false,
    targetOptionsSchema,
    requiresThreads,
    videoModes: filterVideoModes,
  });
}

function mkxpTarget(id: string, displayName: string, rgssVersion: 1 | 2 | 3) {
  const coreAssetPaths = ["assets/mkxp/mkxp-z_libretro.js", "assets/mkxp/mkxp-z_libretro.wasm"];
  const result = target(
    id, displayName, "mkxp-libretro-web", noOptionsSchema, true, "SAME_ORIGIN_BLANK", "SEEKABLE_BLOB",
    64 * 1024 * 1024,
    [...coreAssetPaths, panCjkFallbackFontAssetPath], {rgssVersion},
  );
  return defineTarget({
    ...result,
    coreAssetPaths,
    contentIO: {game: runtimeGamePolicy(id), rtp: runtimeGamePolicy(id), ...optionalTranslationContentIO()},
    fetchPolicy: mkxpFetchPolicy,
    renderResolutions: standardRenderResolutions,
    inputs: [
      result.inputs[0],
      {cardinality: "MANY", kind: "SEEKABLE_BLOB", optional: true, role: "rtp"},
      optionalTranslationInput,
    ],
  });
}

function easyRpgTarget(
  id: string,
  displayName: string,
  engineMode: "rpg2k" | "rpg2k3",
) {
  const coreAssetPaths = ["assets/easyrpg/easyrpg-player.js", "assets/easyrpg/easyrpg-player.wasm"];
  const result = target(
    id, displayName, "easyrpg-web", noOptionsSchema, false, "SAME_ORIGIN_BLANK", "FILE_TREE",
    64 * 1024 * 1024,
    [...coreAssetPaths, panCjkFallbackFontAssetPath], {engineMode},
  );
  return defineTarget({
    ...result,
    coreAssetPaths,
    contentIO: {game: runtimeGamePolicy(id), rtp: runtimeGamePolicy(id), ...optionalTranslationContentIO()},
    inputs: [
      result.inputs[0],
      {cardinality: "ONE", kind: "FILE_TREE", optional: true, role: "rtp"},
      optionalTranslationInput,
    ],
  });
}

function nativeRpgTarget(id: string, displayName: string, bridgeProfile: "RPGMV" | "RPGMZ") {
  const result = target(
    id, displayName, "native-web", nativeRpgOptionsSchema, false, "ISOLATED_ORIGIN_RESOURCE",
    "NATIVE_WEB", 64 * 1024 * 1024, ["assets/native/bridge.js"], {bridgeProfile},
  );
  return defineTarget({
    ...result,
    coreAssetPaths: [],
    videoModes: ["original", "pixel", "smooth"],
    inputs: [result.inputs[0], optionalTranslationInput],
    contentIO: {game: runtimeGamePolicy(id), ...optionalTranslationContentIO()},
  });
}
