import {unzipSync} from "fflate";
import type {Eka2l1BiosFile} from "./core.js";

export type Eka2l1RuntimeSis = {
  name: string;
  bytes: Uint8Array;
};

export type Eka2l1AppEntry = {
  uid?: number;
  drive?: string;
  hidden?: boolean;
};

const MAX_PACK_FILES = 32;
const MAX_PACK_UNCOMPRESSED_BYTES = 128 * 1024 * 1024;

function packPriority(name: string): number {
  const base = name.split("/").at(-1)?.toLowerCase() ?? name.toLowerCase();
  if (base.includes("pips")) {return 0;}
  if (base.includes("openc")) {return 1;}
  if (base.includes("stdcpp")) {return 2;}
  if (base === "qt.sis" || base === "qt.sisx" || /^qt[_-]?[0-9]/u.test(base)) {return 3;}
  if (base.includes("qtmobility") || base.includes("qtwebkit")) {return 4;}
  return 5;
}

function compareByPriority(a: string, b: string): number {
  const diff = packPriority(a) - packPriority(b);
  if (diff !== 0) {return diff;}
  return a.toLowerCase().localeCompare(b.toLowerCase());
}

function isRuntimePackName(base: string): boolean {
  return /(?:^|[_-])(?:openc|pips|stdcpp|qt)(?:$|[_.-])/u.test(base);
}

function isRofsArchiveName(name: string): boolean {
  const base = name.split("/").at(-1)?.toLowerCase() ?? name.toLowerCase();
  if (base.endsWith(".rpkg")) {return true;}
  if (!base.endsWith(".zip") || isRuntimePackName(base)) {return false;}
  return base.includes("rofs") || /(?:^|[_-])s60v[0-9]/u.test(base);
}

export function selectEka2l1ExternalFiles(
  bios: readonly Eka2l1BiosFile[],
  options: {requireRom?: boolean} = {},
): {
  rom: Eka2l1BiosFile | null;
  rpkg: Eka2l1BiosFile | null;
  runtimePacks: Eka2l1BiosFile[];
} {
  const rom = bios.find(f => f.logicalName.toLowerCase().endsWith(".rom")) ?? null;
  if (options.requireRom !== false && !rom) {throw new Error("EKA2L1_BIOS_MISSING");}
  const rpkg = bios.find(f => isRofsArchiveName(f.logicalName)) ?? null;
  const runtimePacks = bios
    .filter(f => f !== rom && f !== rpkg && !isRofsArchiveName(f.logicalName) && /\.(?:zip|sis|sisx)$/iu.test(f.logicalName))
    .sort((a, b) => compareByPriority(a.logicalName, b.logicalName));
  return {rom, rpkg, runtimePacks};
}

export function extractRuntimeSisPackages(
  packs: readonly {logicalName: string; bytes: Uint8Array}[],
): Eka2l1RuntimeSis[] {
  const extracted: Eka2l1RuntimeSis[] = [];
  let totalBytes = 0;

  for (const pack of packs) {
    const lower = pack.logicalName.toLowerCase();
    if (lower.endsWith(".sis") || lower.endsWith(".sisx")) {
      if (extracted.length >= MAX_PACK_FILES || totalBytes + pack.bytes.byteLength > MAX_PACK_UNCOMPRESSED_BYTES) {
        throw new Error("EKA2L1_RUNTIME_PACK_INVALID");
      }
      totalBytes += pack.bytes.byteLength;
      extracted.push({name: pack.logicalName, bytes: pack.bytes});
      continue;
    }
    if (!lower.endsWith(".zip")) {continue;}
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(pack.bytes);
    } catch {
      throw new Error("EKA2L1_RUNTIME_PACK_INVALID");
    }
    const sisNames = Object.keys(entries)
      .filter(name => {
        if (name.endsWith("/") || name.startsWith("__MACOSX/") || name.includes("/__MACOSX/")) {return false;}
        const base = name.split("/").at(-1) ?? "";
        if (!base || base.startsWith(".")) {return false;}
        return /\.(?:sis|sisx)$/iu.test(base);
      })
      .sort(compareByPriority);

    for (const name of sisNames) {
      const bytes = entries[name];
      if (!bytes || bytes.byteLength === 0) {continue;}
      if (extracted.length >= MAX_PACK_FILES || totalBytes + bytes.byteLength > MAX_PACK_UNCOMPRESSED_BYTES) {
        throw new Error("EKA2L1_RUNTIME_PACK_INVALID");
      }
      totalBytes += bytes.byteLength;
      extracted.push({name, bytes});
    }
  }

  return extracted.sort((a, b) => compareByPriority(a.name, b.name));
}

export function parseAppEntries(payload: Record<string, unknown> | null | undefined): Eka2l1AppEntry[] {
  if (!payload || !Array.isArray(payload.apps)) {return [];}
  return payload.apps.filter((item): item is Eka2l1AppEntry => Boolean(item && typeof item === "object"));
}

/**
 * Selects the UID of a visible non-Z application newly installed by the game package,
 * avoiding runtime-library helper apps (e.g. qmlviewer.sis) installed prior to the game.
 */
export function selectInstalledGameUid(
  beforeApps: readonly Eka2l1AppEntry[],
  afterApps: readonly Eka2l1AppEntry[],
): number {
  const existing = new Set<number>();
  for (const app of beforeApps) {
    if (typeof app.uid === "number" && app.uid !== 0) {existing.add(app.uid >>> 0);}
  }
  const visibleNew = afterApps.filter(app =>
    typeof app.uid === "number"
    && app.uid !== 0
    && !app.hidden
    && (app.drive ?? "").toUpperCase() !== "Z"
    && !existing.has(app.uid >>> 0));
  const onE = visibleNew.find(app => (app.drive ?? "").toUpperCase() === "E");
  if (onE && typeof onE.uid === "number") {return onE.uid >>> 0;}
  const first = visibleNew[0];
  if (first && typeof first.uid === "number") {return first.uid >>> 0;}
  return 0;
}
