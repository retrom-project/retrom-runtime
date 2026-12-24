import {sha256} from "@noble/hashes/sha2.js";
import type {CheckpointAvailability, RuntimeCheckpoint} from "../contract.js";
import {decodeSave, encodeSave, isSavePath, maximumSaveBytes, maximumSaveFiles, saveFormat, type SaveFile} from "./save.js";

export type Eka2l1FS = {
  mkdirTree(path: string): void;
  writeFile(path: string, bytes: Uint8Array, opts?: {flags?: string | number; mode?: number}): void;
  readFile(path: string): Uint8Array;
  readdir(path: string): string[];
  stat(path: string): {size: number; mode: number; mtime?: Date | number};
  isDir(mode: number): boolean;
  isFile(mode: number): boolean;
};

const DRIVES_ROOT = "/data/drives";
const SAVE_DRIVES = ["c", "e"] as const;
const SAFE_FIRMWARE_CODE = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
const IGNORED_PREFIXES = [
  "c/system/temp/",
  "e/system/temp/",
  "c/logs/",
  "e/logs/",
  "c/cache/",
  "e/cache/",
] as const;

export function resolveDrivesRoot(fs: Eka2l1FS, firmwareCode?: string): string {
  const code = firmwareCode?.trim().toLowerCase() ?? "";
  if (SAFE_FIRMWARE_CODE.test(code)) {
    const isolated = `${DRIVES_ROOT}/${code}`;
    try {
      if (fs.isDir(fs.stat(isolated).mode)) {return isolated;}
    } catch { /* fall back to shared drives root */ }
  }
  return DRIVES_ROOT;
}

export function isIgnoredRuntimePath(rel: string): boolean {
  const lower = rel.toLowerCase();
  if (lower.endsWith(".tmp") || lower.endsWith(".lock")) {return true;}
  return IGNORED_PREFIXES.some(prefix => lower.startsWith(prefix));
}

function digestBytes(bytes: Uint8Array): string {
  return [...sha256(bytes)].map(b => b.toString(16).padStart(2, "0")).join("");
}

function extractMtimeMs(st: {mtime?: Date | number}): number | null {
  if (st.mtime instanceof Date) {
    const t = st.mtime.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof st.mtime === "number" && Number.isFinite(st.mtime)) {
    return st.mtime;
  }
  return null;
}

type DriveMetaEntry = {rel: string; full: string; size: number; mtimeMs: number | null};

function walkDriveMetadata(fs: Eka2l1FS, drivesRoot: string): DriveMetaEntry[] {
  const out: DriveMetaEntry[] = [];
  const walk = (dir: string, prefix: string): void => {
    let entries: string[];
    try {entries = fs.readdir(dir);} catch {return;}
    for (const name of entries.sort()) {
      if (name === "." || name === "..") {continue;}
      const full = `${dir}/${name}`;
      const rel = `${prefix}/${name}`;
      let st: {size: number; mode: number; mtime?: Date | number};
      try {st = fs.stat(full);} catch {continue;}
      if (fs.isDir(st.mode)) {
        if (IGNORED_PREFIXES.includes(`${rel.toLowerCase()}/` as typeof IGNORED_PREFIXES[number])) {continue;}
        walk(full, rel);
        continue;
      }
      if (!fs.isFile(st.mode) || isIgnoredRuntimePath(rel) || !isSavePath(rel)) {continue;}
      out.push({rel, full, size: st.size, mtimeMs: extractMtimeMs(st)});
    }
  };
  for (const drive of SAVE_DRIVES) {
    walk(`${drivesRoot}/${drive}`, drive);
  }
  return out;
}

/**
 * Tracks native Symbian C:/ and E:/ files created or modified after firmware boot
 * and package installation, excluding unchanged baseline files and OS temp paths.
 */
export function eka2l1NativeSaves(
  fs: Eka2l1FS,
  identity: string,
  restore: Uint8Array | null,
  options?: {coalesceMs?: number; now?: () => number; firmwareCode?: string; writeSeq?: () => number},
) {
  const coalesceMs = options?.coalesceMs ?? 1500;
  const now = options?.now ?? (() => Date.now());
  const writeSeq = options?.writeSeq;
  const drivesRoot = resolveDrivesRoot(fs, options?.firmwareCode);
  const restored = restore ? decodeSave(restore, identity) : [];
  const baseMeta = new Map<string, {size: number; mtimeMs: number | null}>();
  const baseHashes = new Map<string, string>();
  for (const entry of walkDriveMetadata(fs, drivesRoot)) {
    baseMeta.set(entry.rel, {size: entry.size, mtimeMs: entry.mtimeMs});
    // When stat() lacks mtime (e.g. lightweight mock FS), fall back to content hashing.
    if (entry.mtimeMs === null) {
      let data: Uint8Array;
      try {data = Uint8Array.from(fs.readFile(entry.full));} catch {continue;}
      baseHashes.set(entry.rel, digestBytes(data));
    }
  }
  let baseline = restore ? digestBytes(encodeSave(identity, restored)) : "";
  let observedRevision = baseline;
  let observedAtMs = 0;
  let lastScannedSeq: number | null = null;
  let lastScanSummary: {kind: "NO_SAVE" | "UNCHANGED" | "CHANGED"; revision?: string} | null = null;

  const scan = (): SaveFile[] => {
    const out: SaveFile[] = [];
    let totalBytes = 0;
    for (const entry of walkDriveMetadata(fs, drivesRoot)) {
      const meta = baseMeta.get(entry.rel);
      if (meta && meta.mtimeMs !== null && entry.mtimeMs !== null
          && meta.size === entry.size && meta.mtimeMs === entry.mtimeMs) {
        continue;
      }
      let data: Uint8Array;
      try {data = Uint8Array.from(fs.readFile(entry.full));} catch {continue;}
      const baseHash = baseHashes.get(entry.rel);
      if (baseHash !== undefined && baseHash === digestBytes(data)) {continue;}
      if (out.length >= maximumSaveFiles || data.byteLength > maximumSaveBytes || totalBytes + data.byteLength > maximumSaveBytes) {
        throw new Error("EKA2L1_SAVE_INVALID");
      }
      totalBytes += data.byteLength;
      out.push([entry.rel, data]);
    }
    return out;
  };

  const current = (): Uint8Array | null => {
    const files = scan();
    return files.length ? encodeSave(identity, files) : null;
  };

  const availability = (): CheckpointAvailability => {
    const save = {dataKind: "PROGRESS", capture: "IN_GAME", restore: "IN_GAME", captureAvailable: false} as const;
    try {
      const seq = writeSeq ? writeSeq() : null;
      if (seq !== null && seq === lastScannedSeq && lastScanSummary !== null) {
        if (lastScanSummary.kind === "NO_SAVE") {return {available: false, blocker: "NO_SAVE", save};}
        if (lastScanSummary.kind === "UNCHANGED") {return {available: false, blocker: "UNCHANGED", save};}
        const ts = now();
        if (coalesceMs > 0 && ts - observedAtMs < coalesceMs) {
          return {available: false, blocker: "BUSY", save};
        }
        return {available: true, blocker: null, revision: lastScanSummary.revision!, save};
      }

      const bytes = current();
      if (!bytes) {
        if (seq !== null) {lastScannedSeq = seq; lastScanSummary = {kind: "NO_SAVE"};}
        return {available: false, blocker: "NO_SAVE", save};
      }
      const revision = digestBytes(bytes);
      if (baseline === revision) {
        if (seq !== null) {lastScannedSeq = seq; lastScanSummary = {kind: "UNCHANGED"};}
        return {available: false, blocker: "UNCHANGED", save};
      }
      const ts = now();
      if (revision !== observedRevision) {
        observedRevision = revision;
        observedAtMs = ts;
      }
      if (seq !== null) {lastScannedSeq = seq; lastScanSummary = {kind: "CHANGED", revision};}
      if (coalesceMs > 0 && ts - observedAtMs < coalesceMs) {
        return {available: false, blocker: "BUSY", save};
      }
      return {available: true, blocker: null, revision, save};
    } catch {
      return {available: false, blocker: "FAILED", save};
    }
  };

  return {
    availability,
    importBeforeStart(): void {
      for (const [rel, bytes] of restored) {
        if (isIgnoredRuntimePath(rel) || !isSavePath(rel)) {continue;}
        baseMeta.delete(rel);
        baseHashes.delete(rel);
        const target = `${drivesRoot}/${rel}`;
        const slash = target.lastIndexOf("/");
        if (slash > 0) {fs.mkdirTree(target.slice(0, slash));}
        fs.writeFile(target, bytes);
      }
      lastScannedSeq = null;
      lastScanSummary = null;
    },
    capture(): RuntimeCheckpoint {
      const bytes = current();
      if (!bytes) {throw new Error("EKA2L1_SAVE_UNAVAILABLE");}
      const revision = digestBytes(bytes);
      if (revision === baseline) {throw new Error("EKA2L1_SAVE_UNAVAILABLE");}
      return {format: saveFormat, bytes};
    },
    captureIfChanged(): RuntimeCheckpoint | null {
      try {
        const bytes = current();
        if (!bytes) {return null;}
        const revision = digestBytes(bytes);
        if (revision === baseline) {return null;}
        return {format: saveFormat, bytes};
      } catch {
        return null;
      }
    },
    acknowledge(checkpoint: RuntimeCheckpoint): void {
      if (checkpoint.format !== saveFormat) {throw new Error("EKA2L1_SAVE_INVALID");}
      baseline = digestBytes(encodeSave(identity, decodeSave(checkpoint.bytes, identity)));
      observedRevision = baseline;
      lastScannedSeq = null;
      lastScanSummary = null;
    },
  };
}
