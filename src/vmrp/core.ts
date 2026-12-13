import {importVerifiedModule} from "../provider/verified-module.js";
import {materializeFileBytes, type AdapterContentSession} from "../provider/content-inputs.js";
import {eagerPolicy} from "../provider/content-policies.js";
import {ContentIOError} from "../content-io/errors.js";
import {contentLimits} from "../content-io/limits.js";
import type {RuntimeProgressReporter} from "../internal-adapter.js";
import type {AssetIndexV1} from "../provider/module-api.js";
import type {VmrpFS} from "./native-saves.js";

export const vmrpMemoryProfiles = ["legacy600k", "standard"] as const;
export type VmrpMemoryProfile = (typeof vmrpMemoryProfiles)[number];

export function vmrpHeapKb(profile?: VmrpMemoryProfile): number {
  return profile === "legacy600k" ? 600 : 4096;
}

export type VmrpParameters = {
  game: {url: string; sizeBytes: number; sha256: string};
  runtimeBaseUrl: string;
  assetIndex: AssetIndexV1;
  memoryProfile?: VmrpMemoryProfile;
};

export type VmrpHostCallbacks = {
  timerStart(ms: number): void;
  timerStop(): void;
  onExit(): void;
  onFatal(msgPtr: number): void;
  playSound(type: number, ptr: number, len: number, loop: number): number;
  stopSound(type: number): number;
  startShake(ms: number): number;
  stopShake(): number;
  dialogCreate(titlePtr: number, textPtr: number, keyType: number): number;
  dialogRelease(handle: number): number;
  dialogRefresh(handle: number, titlePtr: number, textPtr: number, keyType: number): number;
  textCreate(titlePtr: number, textPtr: number, keyType: number): number;
  textRelease(handle: number): number;
  textRefresh(handle: number, titlePtr: number, textPtr: number): number;
  editCreate(titlePtr: number, textPtr: number, editType: number, maxSize: number): number;
  editRelease(handle: number): number;
  menuCreate(titlePtr: number, count: number): number;
  menuSetItem(handle: number, textPtr: number, index: number): number;
  menuShow(handle: number): number;
  menuRelease(handle: number): number;
  menuRefresh(handle: number): number;
};

export type VmrpCore = {
  HEAPU8: Uint8Array;
  FS: VmrpFS;
  stringToUTF8(str: string, outPtr: number, maxBytes: number): void;
  lengthBytesUTF8(str: string): number;
  UTF8ToString(ptr: number): string;
  _malloc(size: number): number;
  _free(ptr: number): void;
  _retrom_set_heap_kb?(heapKb: number): void;
  _retrom_init(mrpFilenamePtr: number, extNamePtr: number): number;
  _retrom_shutdown(): void;
  _retrom_event(code: number, p0: number, p1: number): number;
  _retrom_timer_fire(): number;
  _retrom_set_edit_text(bytesPtr: number, byteLen: number): number;
  _retrom_width(): number;
  _retrom_height(): number;
  _retrom_pixels(): number;
  _retrom_frame_seq(): number;
  _retrom_get_exit_requested(): number;
  _retrom_get_fatal_error(): number;
};

export type ModuleLoader = (url: string) => Promise<unknown>;

export const vmrpCoreAssetFiles = [
  "vmrp.mjs",
  "vmrp.wasm",
  "cfunction.ext",
  "gb12.uc2",
  "gb12v2.uc2",
  "gb16.uc2",
  "netpay.mrp",
  "flaengine.mrp",
  "brwcore.mrp",
] as const;

// Pre-verified skyfont.ext cache headers for the bundled immutable gb12.uc2 and gb12v2.uc2
// (1,179,630 bytes each), avoiding a ~3.5s full-file ARM software checksum scan on every cold launch.
const GB12_EXPECTED_SIZE = 1_179_630;
const GB12_ADL_BYTES = new Uint8Array([0x01, 0x00, 0x00, 0x00, 0xa0, 0xd9, 0x08, 0x00]);
const GB12V2_ADL_BYTES = new Uint8Array([0x02, 0x00, 0x00, 0x00, 0xe4, 0x7a, 0x07, 0x00]);

export const vmrpBaseSystemFiles: ReadonlySet<string> = new Set([
  "system/gb12.uc2",
  "system/gb12_uc2.adl",
  "system/gb12v2.uc2",
  "system/gb12v2.adl",
  "system/gb16.uc2",
  "plugins/netpay.mrp",
  "plugins/flaengine.mrp",
  "plugins/ose/brwcore.mrp",
  "game.mrp",
]);

export type VmrpFetchedBundle = {
  assetBytes: Uint8Array[];
  mrpBytes: Uint8Array;
  base: URL;
};

export async function fetchVmrpBundle(
  config: VmrpParameters,
  progress: RuntimeProgressReporter,
  signal?: AbortSignal,
  session?: AdapterContentSession,
): Promise<VmrpFetchedBundle> {
  if (!Number.isSafeInteger(config.game.sizeBytes) || config.game.sizeBytes < 240 ||
    config.game.sizeBytes > contentLimits.vmrpFile || !/^[a-f0-9]{64}$/u.test(config.game.sha256)) {
    throw new Error("VMRP_CONTENT_INVALID");
  }
  if (!session) {throw new ContentIOError("ABI_MISMATCH");}
  const base = new URL(config.runtimeBaseUrl, window.location.href);
  const assets = vmrpCoreAssetFiles.map(name => {
    const info = config.assetIndex[`assets/vmrp/${name}`];
    if (!info || info.sizeBytes > 16 * 1024 * 1024) {throw new Error("VMRP_ASSET_MISSING");}
    return {...info, url: new URL(name, base).href};
  });
  const [assetBytes, mrpBytes] = await Promise.all([
    Promise.all(assets.map(asset => materializeFileBytes(session, asset, eagerPolicy(16 * 1024 * 1024), "CORE_ASSET", signal))),
    materializeFileBytes(session, config.game, session.inputPolicy("game"), "GAME", signal,
      value => progress({phase: "PROJECT_CONTENT", loadedBytes: value.readyBytes, totalBytes: config.game.sizeBytes})),
  ]);
  if (mrpBytes.byteLength < 240 || String.fromCharCode(...mrpBytes.subarray(0, 4)) !== "MRPG") {
    throw new Error("VMRP_CONTENT_INVALID");
  }
  return {assetBytes, mrpBytes, base};
}

export async function loadVmrpCore(
  config: VmrpParameters,
  hostCallbacks: VmrpHostCallbacks,
  progress: RuntimeProgressReporter,
  signal?: AbortSignal,
  loader: ModuleLoader = (url) => import(/* webpackIgnore: true */ /* @vite-ignore */ url),
  session?: AdapterContentSession,
): Promise<{core: VmrpCore; mrpBytes: Uint8Array}> {
  const {assetBytes, mrpBytes, base} = await fetchVmrpBundle(config, progress, signal, session);
  const module = await importVerifiedModule(assetBytes[0], loader, signal);
  if (!module || typeof module !== "object" || !("default" in module) || typeof module.default !== "function") {
    throw new Error("VMRP_CORE_ABI_MISMATCH");
  }
  signal?.throwIfAborted();
  const value: unknown = await module.default({
    noInitialRun: true,
    wasmBinary: assetBytes[1],
    locateFile: (path: string) => new URL(path, base).href,
    retromHost: hostCallbacks,
    print: () => {},
    printErr: (line: string) => console.warn("VMRP", line),
  });
  if (!validCore(value)) {throw new Error("VMRP_CORE_ABI_MISMATCH");}
  const core = value;
  try {
    core.FS.mkdirTree("/mythroad/system");
    core.FS.mkdirTree("/mythroad/plugins/ose");
    core.FS.writeFile("/cfunction.ext", assetBytes[2]);
    core.FS.writeFile("/mythroad/system/gb12.uc2", assetBytes[3]);
    if (assetBytes[3].byteLength === GB12_EXPECTED_SIZE) {
      core.FS.writeFile("/mythroad/system/gb12_uc2.adl", GB12_ADL_BYTES);
    }
    core.FS.writeFile("/mythroad/system/gb12v2.uc2", assetBytes[4]);
    if (assetBytes[4].byteLength === GB12_EXPECTED_SIZE) {
      core.FS.writeFile("/mythroad/system/gb12v2.adl", GB12V2_ADL_BYTES);
    }
    core.FS.writeFile("/mythroad/system/gb16.uc2", assetBytes[5]);
    core.FS.writeFile("/mythroad/plugins/netpay.mrp", assetBytes[6]);
    core.FS.writeFile("/mythroad/plugins/flaengine.mrp", assetBytes[7]);
    core.FS.writeFile("/mythroad/plugins/ose/brwcore.mrp", assetBytes[8]);
    core.FS.writeFile("/mythroad/game.mrp", mrpBytes);
    signal?.throwIfAborted();
    return {core, mrpBytes};
  } catch (error) {
    core._retrom_shutdown();
    throw error;
  }
}

export function withCString<T>(core: VmrpCore, text: string, use: (ptr: number) => T): T {
  const bytes = core.lengthBytesUTF8(text) + 1;
  const ptr = core._malloc(bytes);
  if (!ptr) {throw new Error("VMRP_ALLOCATION_FAILED");}
  try {
    core.stringToUTF8(text, ptr, bytes);
    return use(ptr);
  } finally {core._free(ptr);}
}

function validCore(value: unknown): value is VmrpCore {
  if (!value || typeof value !== "object") {return false;}
  const core = value as Partial<VmrpCore>;
  const fns: (keyof VmrpCore)[] = [
    "stringToUTF8", "lengthBytesUTF8", "UTF8ToString", "_malloc", "_free",
    "_retrom_init", "_retrom_shutdown", "_retrom_event", "_retrom_timer_fire",
    "_retrom_set_edit_text", "_retrom_width", "_retrom_height", "_retrom_pixels",
    "_retrom_frame_seq", "_retrom_get_exit_requested", "_retrom_get_fatal_error",
  ];
  return ArrayBuffer.isView(core.HEAPU8) && !!core.FS &&
    [core.FS.mkdirTree, core.FS.writeFile, core.FS.readFile, core.FS.readdir, core.FS.stat, core.FS.isDir, core.FS.isFile]
      .every(fn => typeof fn === "function") &&
    fns.every(key => typeof core[key] === "function");
}
