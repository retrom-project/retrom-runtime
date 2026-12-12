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

export function vmrpNativeSaves(
  fs: VmrpFS,
  identity: string,
  baseFiles: ReadonlySet<string>,
  restore: Uint8Array | null,
) {
  const restored = restore ? decodeSave(restore, identity) : [];
  let baseline = restore ? signature(encodeSave(identity, restored)) : "";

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
          walk(full, rel);
          continue;
        }
        if (!fs.isFile(st.mode) || baseFiles.has(rel)) {continue;}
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
      return baseline === revision
        ? {available: false, blocker: "UNCHANGED", save}
        : {available: true, blocker: null, revision, save};
    } catch {
      return {available: false, blocker: "FAILED", save};
    }
  };

  return {
    availability,
    importBeforeStart(): void {
      for (const [rel, bytes] of restored) {
        const target = `${ROOT_DIR}/${rel}`;
        const slash = target.lastIndexOf("/");
        if (slash > 0) {fs.mkdirTree(target.slice(0, slash));}
        fs.writeFile(target, bytes);
      }
    },
    capture(): RuntimeCheckpoint {
      if (!availability().available) {throw new Error("VMRP_SAVE_UNAVAILABLE");}
      const bytes = current();
      if (!bytes) {throw new Error("VMRP_SAVE_UNAVAILABLE");}
      return {format: saveFormat, bytes};
    },
    acknowledge(checkpoint: RuntimeCheckpoint): void {
      if (checkpoint.format !== saveFormat) {throw new Error("VMRP_SAVE_INVALID");}
      baseline = signature(encodeSave(identity, decodeSave(checkpoint.bytes, identity)));
    },
  };
}

function signature(bytes: Uint8Array): string {
  return [...sha256(bytes)].map(b => b.toString(16).padStart(2, "0")).join("");
}
