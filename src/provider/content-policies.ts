import type {ContentInputPolicyV1, ManagedInputPolicyV1} from "../../contracts/content-io/v1/content-io.js";
import {MAX_FETCH_BYTES, type FetchPolicy} from "../content-io/fetch-policy.js";
import {contentLimits as limits} from "../content-io/limits.js";
import {BLOCK_BYTES} from "../content-io/source.js";

/** Bounded 256 KiB Range fetch policy for multi-archive / random-read visual novel engines. */
export const archiveFetchPolicy: FetchPolicy = Object.freeze({
  smallFileThresholdBytes: BLOCK_BYTES,
  networkWindowBytes: BLOCK_BYTES,
});

/** Bounded 512 KiB Range fetch policy for multi-archive engines with mixed header and sequential media reads. */
export const largeArchiveFetchPolicy: FetchPolicy = Object.freeze({
  smallFileThresholdBytes: 2 * BLOCK_BYTES,
  networkWindowBytes: 2 * BLOCK_BYTES,
});

/** Bounded 512 KiB Range fetch policy for packaged RPG archives with mixed small/large reads (mkxp-z). */
export const mkxpFetchPolicy: FetchPolicy = Object.freeze({
  smallFileThresholdBytes: 2 * BLOCK_BYTES,
  networkWindowBytes: 2 * BLOCK_BYTES,
});

/** Adaptive 256 KiB-base Range fetch policy (1 MiB whole-file threshold) for arcade ROM/BIOS ZIP archives. */
export const arcadeZipFetchPolicy: FetchPolicy = Object.freeze({
  smallFileThresholdBytes: 4 * BLOCK_BYTES,
  networkWindowBytes: BLOCK_BYTES,
});

/** Fixed 2 MiB Range fetch policy (1 MiB whole-file threshold) for full-unpack arcade ZIP cores with non-sequential region seeks (Supermodel). */
export const supermodelZipFetchPolicy: FetchPolicy = Object.freeze({
  smallFileThresholdBytes: 4 * BLOCK_BYTES,
  networkWindowBytes: MAX_FETCH_BYTES,
});

/** Adaptive 256 KiB-base Range fetch policy (1 MiB whole-file threshold) for on-demand disc/cartridge/PAK Range cores. */
export const discRangeFetchPolicy: FetchPolicy = arcadeZipFetchPolicy;

export const emulatorDiscRangeCores: ReadonlySet<string> = new Set([
  "same_cdi", "pcsx_rearmed", "mednafen_psx_hw", "yabause", "opera",
  "mednafen_pce", "mednafen_pcfx", "azahar", "desmume", "desmume2015", "puae",
]);

export const contentBoundaries = Object.freeze({
  "j2me-loader": "src/j2me/adapter.ts",
});
export function rangePolicy(bridge: Exclude<ManagedInputPolicyV1["bridge"], "NONE">, maxFileBytes: number,
  overrides: Partial<Pick<ManagedInputPolicyV1, "contentLengthPolicy" | "writes">> = {}): ManagedInputPolicyV1 {
  return {mode: "RANGE", bridge, result: "READER", maxFileBytes, workspace: "NONE", writes: "DENY",
    contentLengthPolicy: "EXACT_IF_PRESENT",  ...overrides};
}
export function eagerPolicy(maxFileBytes: number,
  overrides: Partial<Pick<ManagedInputPolicyV1, "mode" | "result" | "workspace" | "writes">> = {}): ManagedInputPolicyV1 {
  return {mode: "EAGER", bridge: "NONE", result: "BYTES", maxFileBytes, workspace: "NONE", writes: "DENY",
    contentLengthPolicy: "EXACT_IF_PRESENT",  ...overrides};
}
const upstream = (boundaryId: keyof typeof contentBoundaries): ContentInputPolicyV1 => ({mode: "UPSTREAM_LOADER", boundaryId});
const mkxp = rangePolicy("WASMFS", limits.indexedFile, {writes: "SESSION_OVERLAY"});
const gamePolicies: Readonly<Record<string, ContentInputPolicyV1>> = {
  "butterscotch-gamemaker": rangePolicy("WASMFS", limits.indexedFile, {writes: "SESSION_OVERLAY"}),
  eka2l1: eagerPolicy(limits.symbianPackage),
  fake08: eagerPolicy(limits.fantasyFile),
  "flash-ruffle": eagerPolicy(limits.ruffleSwf),
  j2me: upstream("j2me-loader"),
  "bbc-jsbeeb": eagerPolicy(32 * 1024 * 1024),
  "apple2-apple2js": eagerPolicy(32 * 1024 * 1024),
  "kirikiri2-kag": rangePolicy("VLFS", limits.indexedFile, { writes: "SESSION_OVERLAY"}),
  "msx-webmsx": eagerPolicy(limits.webmsxMedia),
  nxengine: eagerPolicy(limits.nxengineFile),
  "onscripter-yuri": rangePolicy("ASYNC", limits.indexedFile),
  openbor: rangePolicy("ASYNC", limits.openborPak),
  samcoupe: eagerPolicy(16 * 1024 * 1024),
  "rpgmaker-2000": eagerPolicy(limits.indexedFile, {mode: "ON_OPEN"}),
  "rpgmaker-2003": eagerPolicy(limits.indexedFile, {mode: "ON_OPEN"}),
  "rpgmaker-mv": rangePolicy("ASYNC", limits.indexedFile),
  "rpgmaker-mz": rangePolicy("ASYNC", limits.indexedFile),
  "rpgmaker-vx": mkxp,
  "rpgmaker-vx-ace": mkxp,
  "rpgmaker-xp": mkxp,
  tic80: eagerPolicy(limits.fantasyFile),
  tyranoscript: rangePolicy("ASYNC", limits.indexedFile),
  vmrp: eagerPolicy(limits.vmrpFile),
  wasm4: eagerPolicy(limits.wasm4Cart),
};
export function runtimeGamePolicy(id: string): ContentInputPolicyV1 {
  const policy = gamePolicies[id];
  if (!policy) {throw new Error("PROVIDER_CONTENT_POLICY_MISSING");}
  return {...policy};
}
export function emulatorContentPolicies(core: string): Readonly<Record<string, ContentInputPolicyV1>> {
  const arcadeZip = core === "fbneo" || core === "supermodel";
  const discRange = emulatorDiscRangeCores.has(core);
  const gameMaxBytes = core === "azahar" ? limits.largeRom : limits.signedDisc;
  const game = ["neocd", "genesis_plus_gx_cd", "daphne", "dosbox_pure"].includes(core) || core.startsWith("flycast") || arcadeZip || discRange
    ? rangePolicy("ASYNC", gameMaxBytes) : eagerPolicy(gameMaxBytes);
  return {
    game,
    bios: eagerPolicy(limits.signedDisc),
    parent: arcadeZip ? rangePolicy("ASYNC", limits.signedDisc) : eagerPolicy(limits.signedDisc, {result: "BLOB"}),
    "game-files": core.startsWith("flycast") || discRange
      ? rangePolicy("ASYNC", limits.signedDisc) : eagerPolicy(limits.signedDisc, {result: "BLOB"}),
    external: arcadeZip ? rangePolicy("ASYNC", limits.signedDisc) : eagerPolicy(limits.signedDisc, {result: "BLOB"}),
  };
}
