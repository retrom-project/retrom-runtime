import {sha256} from "@noble/hashes/sha2.js";
import type {CheckpointAvailability, RuntimeCheckpoint} from "../contract.js";
import {decodeSave, encodeSave, isSavePath, maximumSaveBytes, maximumSaveFiles, saveFormat, type SaveFile} from "./save.js";

export type VmrpFS = {
  mkdirTree(path: string): void;
  writeFile(path: string, bytes: Uint8Array): void;
  readFile(path: string): Uint8Array;
  readdir(path: string): string[];
  stat(path: string): {size: number; mode: number};
  isDir(mode: number): boolean;
  isFile(mode: number): boolean;
};

const ROOT_DIR = "/mythroad";
const SYSTEM_PREFIXES = ["system/", "plugins/", "vld/"] as const;
const SYSTEM_FILES = new Set(["game.mrp", "time.py.sys"]);

export function isIgnoredRuntimePath(rel: string): boolean {
  const lower = rel.toLowerCase();
  if (SYSTEM_FILES.has(lower) || lower.endsWith(".adl")) {return true;}
  return SYSTEM_PREFIXES.some(prefix => lower.startsWith(prefix));
}

export function vmrpNativeSaves(
  fs: VmrpFS,
  identity: string,
  baseFiles: ReadonlySet<string>,
  restore: Uint8Array | null,
  options?: {coalesceMs?: number; now?: () => number},
) {
  const coalesceMs = options?.coalesceMs ?? 1500;
  const now = options?.now ?? (() => Date.now());
  const restored = restore ? decodeSave(restore, identity) : [];
  let baseline = restore ? signature(encodeSave(identity, restored)) : "";
  let observedRevision = baseline;
  let observedAtMs = 0;

  const scan = (): SaveFile[] => {
    const out: SaveFile[] = [];
    let totalBytes = 0;
    const walk = (dir: string, prefix: string): void => {
      let entries: string[];
      try {entries = fs.readdir(dir);} catch {return;}
      for (const name of entries.sort()) {
        if (name === "." || name === "..") {continue;}
        const full = `${dir}/${name}`;
        const rel = prefix ? `${prefix}/${name}` : name;
        const st = fs.stat(full);
        if (fs.isDir(st.mode)) {
          if (SYSTEM_PREFIXES.includes(`${rel.toLowerCase()}/` as typeof SYSTEM_PREFIXES[number])) {continue;}
          walk(full, rel);
          continue;
        }
        if (!fs.isFile(st.mode) || baseFiles.has(rel) || isIgnoredRuntimePath(rel)) {continue;}
        if (!isSavePath(rel)) {continue;}
        if (out.length >= maximumSaveFiles || st.size > maximumSaveBytes || totalBytes + st.size > maximumSaveBytes) {
          throw new Error("VMRP_SAVE_INVALID");
        }
        totalBytes += st.size;
        out.push([rel, Uint8Array.from(fs.readFile(full))]);
      }
    };
    walk(ROOT_DIR, "");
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
      const revision = signature(bytes);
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
        if (isIgnoredRuntimePath(rel)) {continue;}
        const target = `${ROOT_DIR}/${rel}`;
        const slash = target.lastIndexOf("/");
        if (slash > 0) {fs.mkdirTree(target.slice(0, slash));}
        fs.writeFile(target, bytes);
      }
    },
    capture(): RuntimeCheckpoint {
      const bytes = current();
      if (!bytes) {throw new Error("VMRP_SAVE_UNAVAILABLE");}
      const revision = signature(bytes);
      if (revision === baseline) {throw new Error("VMRP_SAVE_UNAVAILABLE");}
      return {format: saveFormat, bytes};
    },
    acknowledge(checkpoint: RuntimeCheckpoint): void {
      if (checkpoint.format !== saveFormat) {throw new Error("VMRP_SAVE_INVALID");}
      baseline = signature(encodeSave(identity, decodeSave(checkpoint.bytes, identity)));
      observedRevision = baseline;
    },
  };
}

function signature(bytes: Uint8Array): string {
  return [...sha256(bytes)].map(b => b.toString(16).padStart(2, "0")).join("");
}

export function vmrpSaveSnapshotTracker(
  identity: string,
  restore: Uint8Array | null,
  options?: {coalesceMs?: number; now?: () => number},
) {
  const coalesceMs = options?.coalesceMs ?? 1500;
  const now = options?.now ?? (() => Date.now());
  const restored = restore ? decodeSave(restore, identity) : [];
  let baseline = restore ? signature(encodeSave(identity, restored)) : "";
  let observedRevision = baseline;
  let observedAtMs = 0;
  let latestBytes: Uint8Array | null = restore ? encodeSave(identity, restored) : null;
  let latestRevision = baseline;
  let failed = false;

  return {
    restoredFiles: restored,
    update(files: readonly SaveFile[]): void {
      try {
        const filtered = files.filter(([name]) => !isIgnoredRuntimePath(name) && isSavePath(name));
        if (!filtered.length) {
          latestBytes = null;
          latestRevision = "";
          failed = false;
          return;
        }
        const encoded = encodeSave(identity, filtered);
        const rev = signature(encoded);
        latestBytes = encoded;
        latestRevision = rev;
        failed = false;
        if (rev !== observedRevision) {
          observedRevision = rev;
          observedAtMs = now();
        }
      } catch {
        failed = true;
      }
    },
    availability(): CheckpointAvailability {
      const save = {dataKind: "PROGRESS", capture: "IN_GAME", restore: "IN_GAME", captureAvailable: false} as const;
      if (failed) {return {available: false, blocker: "FAILED", save};}
      if (!latestBytes) {return {available: false, blocker: "NO_SAVE", save};}
      if (latestRevision === baseline) {return {available: false, blocker: "UNCHANGED", save};}
      if (coalesceMs > 0 && now() - observedAtMs < coalesceMs) {
        return {available: false, blocker: "BUSY", save};
      }
      return {available: true, blocker: null, revision: latestRevision, save};
    },
    capture(): RuntimeCheckpoint {
      if (failed || !latestBytes || latestRevision === baseline) {throw new Error("VMRP_SAVE_UNAVAILABLE");}
      return {format: saveFormat, bytes: Uint8Array.from(latestBytes)};
    },
    acknowledge(checkpoint: RuntimeCheckpoint): void {
      if (checkpoint.format !== saveFormat) {throw new Error("VMRP_SAVE_INVALID");}
      baseline = signature(encodeSave(identity, decodeSave(checkpoint.bytes, identity)));
      observedRevision = baseline;
    },
  };
}
