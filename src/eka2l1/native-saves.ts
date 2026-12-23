import {sha256} from "@noble/hashes/sha2.js";
import type {CheckpointAvailability, RuntimeCheckpoint} from "../contract.js";
import {decodeSave, encodeSave, isSavePath, maximumSaveBytes, maximumSaveFiles, saveFormat, type SaveFile} from "./save.js";

export type Eka2l1FS = {
  mkdirTree(path: string): void;
  writeFile(path: string, bytes: Uint8Array): void;
  readFile(path: string): Uint8Array;
  readdir(path: string): string[];
  stat(path: string): {size: number; mode: number};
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

function collectDriveFiles(fs: Eka2l1FS, drivesRoot: string): SaveFile[] {
  const out: SaveFile[] = [];
  const walk = (dir: string, prefix: string): void => {
    let entries: string[];
    try {entries = fs.readdir(dir);} catch {return;}
    for (const name of entries.sort()) {
      if (name === "." || name === "..") {continue;}
      const full = `${dir}/${name}`;
      const rel = `${prefix}/${name}`;
      let st: {size: number; mode: number};
      try {st = fs.stat(full);} catch {continue;}
      if (fs.isDir(st.mode)) {
        if (IGNORED_PREFIXES.includes(`${rel.toLowerCase()}/` as typeof IGNORED_PREFIXES[number])) {continue;}
        walk(full, rel);
        continue;
      }
      if (!fs.isFile(st.mode) || isIgnoredRuntimePath(rel) || !isSavePath(rel)) {continue;}
      let data: Uint8Array;
      try {data = Uint8Array.from(fs.readFile(full));} catch {continue;}
      out.push([rel, data]);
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
  options?: {coalesceMs?: number; now?: () => number; firmwareCode?: string},
) {
  const coalesceMs = options?.coalesceMs ?? 1500;
  const now = options?.now ?? (() => Date.now());
  const drivesRoot = resolveDrivesRoot(fs, options?.firmwareCode);
  const restored = restore ? decodeSave(restore, identity) : [];
  const baseHashes = new Map<string, string>();
  for (const [rel, data] of collectDriveFiles(fs, drivesRoot)) {
    baseHashes.set(rel, digestBytes(data));
  }
  let baseline = restore ? digestBytes(encodeSave(identity, restored)) : "";
  let observedRevision = baseline;
  let observedAtMs = 0;

  const scan = (): SaveFile[] => {
    const out: SaveFile[] = [];
    let totalBytes = 0;
    for (const [rel, data] of collectDriveFiles(fs, drivesRoot)) {
      const baseHash = baseHashes.get(rel);
      if (baseHash !== undefined && baseHash === digestBytes(data)) {continue;}
      if (out.length >= maximumSaveFiles || data.byteLength > maximumSaveBytes || totalBytes + data.byteLength > maximumSaveBytes) {
        throw new Error("EKA2L1_SAVE_INVALID");
      }
      totalBytes += data.byteLength;
      out.push([rel, data]);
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
      const bytes = current();
      if (!bytes) {return {available: false, blocker: "NO_SAVE", save};}
      const revision = digestBytes(bytes);
      if (baseline === revision) {return {available: false, blocker: "UNCHANGED", save};}
      const ts = now();
      if (revision !== observedRevision) {
        observedRevision = revision;
        observedAtMs = ts;
      }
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
        const target = `${drivesRoot}/${rel}`;
        const slash = target.lastIndexOf("/");
        if (slash > 0) {fs.mkdirTree(target.slice(0, slash));}
        fs.writeFile(target, bytes);
      }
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
    },
  };
}
