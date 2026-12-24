import type {EmulatorNativeSettingsInstance} from "./native-settings.js";
import type {EmulatorGamepadInstance} from "./startup-gamepads.js";
import type {EmulatorDefaultControls} from "./default-controls.js";
import type {EmulatorVirtualControl} from "./virtual-controls.js";
import type {retromShaders} from "./shaders.js";

type EjsManager = {
  writeFile?: (path: string, bytes: Uint8Array) => void;
  Module?: {
    HEAPU8?: Uint8Array;
    UTF8ToString?: (pointer: number) => string;
    _free?: (pointer: number) => void;
    _save_state_info?: () => number;
    _retrom_dos_state_ready?: () => number;
    _retrom_async_ops_pending?: () => number;
    retromWhenAsyncifyDone?: () => Promise<unknown>;
    EmulatorJSGetState?: () => Uint8Array;
    cwrap?: {
      (name: string, type: "number", args: string[], options: {async: true}): (...args: (string | number)[]) => Promise<number>;
      (name: string, type: "string", args: string[]): () => string;
    };
  };
  FS?: {
    readFile?: (path: string) => ArrayBufferView;
    stat?: (path: string) => {size: number};
    unlink?: (path: string) => void;
    writeFile?: (path: string, bytes: Uint8Array) => void;
  };
  clearEJSResetTimer?: () => void;
  functions?: {restart?: () => void; loadState?: (path: string, slot: number) => unknown; screenshot?: () => void};
  getFrameNum?: () => number;
  getState?: () => Uint8Array | Promise<Uint8Array>;
  getStateAsync?: () => Promise<Uint8Array>;
  loadExplicitStateAndWait?: (state: Uint8Array) => Promise<void>;
  loadStateAndWait?: (state: Uint8Array) => Promise<unknown>;
  loadState?: (state: Uint8Array) => void;
  getVideoDimensions?: (dimension: "aspect" | "width" | "height") => number | undefined;
  getCurrentDisk?: () => number;
  setCurrentDisk?: (disk: number | string) => void;
  simulateInput?: (player: number, control: number, value: number) => void;
  toggleMainLoop?: (running: boolean) => void;
};

export type EjsInstance = EmulatorNativeSettingsInstance & EmulatorGamepadInstance & {
  fileName?: string;
  debug?: boolean;
  Module?: {callMain?: (args: string[]) => unknown};
  startGame?: () => unknown;
  downloadRom?: () => Promise<void>;
  getCores?: () => Record<string, string[]>;
  downloadGameParent?: () => Promise<unknown>;
  config?: {gameUrl?: string | File; gameParentUrl?: string | File};
  checkCompression?: (data: Uint8Array, message: string | undefined,
    callback?: (name: string, data: Uint8Array) => void) => Promise<unknown>;
  canvas?: HTMLCanvasElement;
  elements?: {parent?: HTMLElement};
  capture?: {photo?: {source?: string; format?: string; upscale?: number}};
  gameManager?: EjsManager;
  paused?: boolean;
  muted?: boolean;
  volume?: number;
  settings?: Record<string, unknown>;
  allSettings?: Record<string, unknown>;
  setVolume?: (value: number) => void;
  changeSettingOption?: (name: string, value: string) => void;
  handleSpecialOptions?: (option: string, value: unknown) => unknown;
  enableShader?: (name: string) => void;
  takeScreenshot?: (source: string, format: string, upscale: number) => Promise<{blob?: Blob; screenshot?: unknown; format: string}>;
  downloadType?: {rom?: {dontExtractIfCore?: string[]}; parent?: {dontExtractIfCore?: string[]}};
  on?: (event: string, callback: (...args: unknown[]) => void) => void;
  callEvent?: (event: string, data?: unknown) => number;
};

export type EjsWindow = Window & {
  XMLHttpRequest?: typeof XMLHttpRequest;
  RETROM_NEOCD_RANGE?: ReturnType<typeof import("./neocd-range.js").createNeoCDRange>;
  RETROM_FLYCAST_RANGE?: import("./flycast-files.js").FlycastFiles;
  EJS_player?: string;
  EJS_core?: string;
  EJS_controlScheme?: string;
  EJS_gameUrl?: string | File;
  EJS_gameName?: string;
  EJS_gameID?: number;
  EJS_pathtodata?: string;
  EJS_biosUrl?: string | File;
  EJS_gameParentUrl?: string | File;
  EJS_startOnLoaded?: boolean;
  EJS_dontExtractRom?: boolean;
  EJS_disableBatchBootup?: boolean;
  EJS_disableCue?: boolean;
  EJS_language?: string;
  EJS_disableAutoLang?: boolean;
  EJS_DEBUG_XX?: boolean;
  EJS_EXPERIMENTAL_NETPLAY?: boolean;
  EJS_threads?: boolean;
  EJS_fullscreenOnLoaded?: boolean;
  EJS_disableDatabases?: boolean;
  EJS_disableLocalStorage?: boolean;
  EJS_cacheConfig?: {enabled: boolean};
  EJS_Buttons?: Record<string, boolean>;
  EJS_defaultControls?: EmulatorDefaultControls;
  EJS_VirtualGamepadSettings?: EmulatorVirtualControl[];
  EJS_defaultOptions?: Record<string, string>;
  EJS_shaders?: typeof retromShaders;
  EJS_paths?: Record<string, string>;
  EJS_externalFiles?: Record<string, string>;
  EJS_ready?: () => void;
  EJS_onGameStart?: () => void;
  EJS_emulator?: EjsInstance;
};

export const configuredGlobals = [
  "RETROM_NEOCD_RANGE",
  "RETROM_FLYCAST_RANGE",
  "EJS_player", "EJS_core", "EJS_controlScheme", "EJS_gameUrl", "EJS_gameName", "EJS_gameID", "EJS_pathtodata",
  "EJS_biosUrl", "EJS_gameParentUrl", "EJS_startOnLoaded", "EJS_dontExtractRom",
  "EJS_disableBatchBootup", "EJS_disableCue", "EJS_language", "EJS_disableAutoLang", "EJS_DEBUG_XX",
  "EJS_EXPERIMENTAL_NETPLAY", "EJS_threads", "EJS_fullscreenOnLoaded", "EJS_disableDatabases",
  "EJS_disableLocalStorage", "EJS_cacheConfig", "EJS_Buttons", "EJS_defaultControls",
  "EJS_VirtualGamepadSettings",
  "EJS_defaultOptions", "EJS_shaders", "EJS_paths",
  "EJS_externalFiles", "EJS_ready", "EJS_onGameStart",
] as const;
