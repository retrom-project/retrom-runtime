import type {CheckpointAvailability, RuntimeCheckpoint} from "../contract.js";
import {hashBytes} from "../runtime/identity.js";
import {
  decodeRenpyGameSave,
  encodeRenpyGameSave,
  extractRenpySaveScreenshot,
  isRenpyManualSavePath,
  isRenpyProgressPath,
  isRenpySaveEntryPath,
  renpyGameSaveFormat,
  type RenpySaveEntry,
} from "./game-save.js";

const saveCapabilities = {dataKind: "PROGRESS", capture: "IN_GAME", restore: "IN_GAME", captureAvailable: false} as const;
const unavailableError = () => new Error("RUNTIME_RENPY_SAVE_UNAVAILABLE");

export const RENPY_MANUAL_COALESCE_MS = 500;
export const RENPY_BACKGROUND_COOLDOWN_MS = 60_000;

export type EmscriptenFS = {
  readdir(path: string): string[];
  stat(path: string): {mode: number; size: number; mtime?: Date};
  isDir(mode: number): boolean;
  isFile(mode: number): boolean;
  readFile(path: string, opts?: {encoding?: "binary" | "utf8"}): Uint8Array;
  writeFile(path: string, data: Uint8Array, opts?: {canOwn?: boolean}): void;
  mkdir(path: string): void;
  unlink(path: string): void;
  analyzePath(path: string): {exists: boolean};
};

export type RenpySaveSnapshot = {
  entries: RenpySaveEntry[];
  revision: string;
  hasProgress: boolean;
  manualHashes: Map<string, string>;
};

function ensureDir(fs: EmscriptenFS, dirPath: string) {
  const parts = dirPath.split("/").filter(Boolean);
  let cur = "";
  for (const part of parts) {
    cur += "/" + part;
    if (!fs.analyzePath(cur).exists) {
      try {fs.mkdir(cur);} catch { /* ignore race */ }
    }
  }
}

export function restoreRenpySavesToFS(
  fs: EmscriptenFS,
  entries: readonly RenpySaveEntry[],
  saveRoot = "/home/web_user/.renpy",
): {overlayEntries: RenpySaveEntry[]; deletedRootPaths: string[]} {
  ensureDir(fs, saveRoot);
  const overlayEntries: RenpySaveEntry[] = [];
  const deletedRootPaths: string[] = [];
  for (const [path, bytes] of entries) {
    if (path.startsWith("saves/")) {
      const rel = path.slice(6);
      const full = `${saveRoot}/${rel}`;
      const dir = full.slice(0, full.lastIndexOf("/"));
      if (dir) {ensureDir(fs, dir);}
      fs.writeFile(full, bytes);
    } else if (path.startsWith("overlay/")) {
      overlayEntries.push([path.slice(8), bytes]);
    } else if (path.startsWith("deleted/")) {
      deletedRootPaths.push(path.slice(8));
    }
  }
  return {overlayEntries, deletedRootPaths};
}

export function applyRootOverlayToFS(
  fs: EmscriptenFS,
  overlayEntries: readonly RenpySaveEntry[],
  deletedRootPaths: readonly string[],
) {
  for (const [rel, bytes] of overlayEntries) {
    const full = `/${rel}`;
    const dir = full.slice(0, full.lastIndexOf("/"));
    if (dir) {ensureDir(fs, dir);}
    fs.writeFile(full, bytes);
  }
  for (const rel of deletedRootPaths) {
    const full = `/${rel}`;
    if (fs.analyzePath(full).exists) {
      try {fs.unlink(full);} catch { /* ignore */ }
    }
  }
}

const systemRootEntries = new Set([
  "bin", "common", "dev", "etc", "game", "game.zip", "home", "lib",
  "main.py", "main.pyc", "main.pyo", "proc", "renpy", "renpy_entry.py",
  "renpy_entry.pyc", "renpy_entry.pyo", "sbin", "sys", "tmp", "usr", "var",
]);
const maxOverlayDepth = 4;
const maxOverlayFiles = 256;

function collectRootOverlayMutations(
  fs: EmscriptenFS,
  initialRootHashes: ReadonlyMap<string, string>,
  entries: RenpySaveEntry[],
) {
  const seen = new Set<string>();
  for (const [rel, initHash] of initialRootHashes) {
    seen.add(rel);
    const full = `/${rel}`;
    if (!fs.analyzePath(full).exists) {
      const delPath = `deleted/${rel}`;
      if (isRenpySaveEntryPath(delPath)) {entries.push([delPath, new Uint8Array([1])]);}
      continue;
    }
    try {
      const bytes = fs.readFile(full);
      if (hashBytes(bytes) !== initHash) {
        const ovPath = `overlay/${rel}`;
        if (isRenpySaveEntryPath(ovPath)) {entries.push([ovPath, bytes]);}
      }
    } catch { /* ignore */ }
  }
  collectNewRootOverlayTree(fs, "", 0, seen, entries, {count: 0});
}

function shouldSkipOverlayName(name: string, depth: number): boolean {
  if (depth === 0 && systemRootEntries.has(name)) {return true;}
  return name.startsWith(".") || name.endsWith(".pyc") || name.endsWith(".pyo");
}

function tryPushOverlayFile(fs: EmscriptenFS, rel: string, entries: RenpySaveEntry[], budget: {count: number}) {
  try {
    const bytes = fs.readFile(`/${rel}`);
    const ovPath = `overlay/${rel}`;
    if (isRenpySaveEntryPath(ovPath)) {
      entries.push([ovPath, bytes]);
      budget.count += 1;
    }
  } catch { /* ignore */ }
}

function collectNewRootOverlayTree(
  fs: EmscriptenFS,
  prefix: string,
  depth: number,
  seen: ReadonlySet<string>,
  entries: RenpySaveEntry[],
  budget: {count: number},
) {
  if (depth > maxOverlayDepth || budget.count >= maxOverlayFiles) {return;}
  const dir = prefix ? `/${prefix}` : "/";
  if (!fs.analyzePath(dir).exists) {return;}
  let names: string[];
  try {names = fs.readdir(dir).filter(n => n !== "." && n !== "..").sort();} catch {return;}
  for (const name of names) {
    if (budget.count >= maxOverlayFiles) {return;}
    if (shouldSkipOverlayName(name, depth)) {continue;}
    const rel = prefix ? `${prefix}/${name}` : name;
    let st: {mode: number; size: number};
    try {st = fs.stat(`/${rel}`);} catch {continue;}
    if (fs.isDir(st.mode)) {
      collectNewRootOverlayTree(fs, rel, depth + 1, seen, entries, budget);
    } else if (fs.isFile(st.mode) && !seen.has(rel)) {
      tryPushOverlayFile(fs, rel, entries, budget);
    }
  }
}

export function collectRenpySnapshot(
  fs: EmscriptenFS,
  initialRootHashes: ReadonlyMap<string, string>,
  saveRoot = "/home/web_user/.renpy",
): RenpySaveSnapshot {
  const entries: RenpySaveEntry[] = [];
  const manualHashes = new Map<string, string>();
  let hasProgress = false;

  const walkSaves = (dir: string, prefix: string) => {
    if (!fs.analyzePath(dir).exists) {return;}
    let names: string[];
    try {names = fs.readdir(dir).filter(n => n !== "." && n !== "..").sort();} catch {return;}
    for (const name of names) {
      const full = `${dir}/${name}`;
      let st: {mode: number; size: number};
      try {st = fs.stat(full);} catch {continue;}
      const rel = prefix ? `${prefix}/${name}` : name;
      if (fs.isDir(st.mode)) {
        if (name !== "tokens" && name !== "backup") {walkSaves(full, rel);}
      } else if (fs.isFile(st.mode)) {
        const entryPath = `saves/${rel}`;
        if (!isRenpySaveEntryPath(entryPath)) {continue;}
        let bytes: Uint8Array;
        try {bytes = fs.readFile(full);} catch {continue;}
        if (!bytes.byteLength) {continue;}
        entries.push([entryPath, bytes]);
        if (isRenpyProgressPath(entryPath)) {hasProgress = true;}
        if (isRenpyManualSavePath(entryPath)) {manualHashes.set(entryPath, hashBytes(bytes));}
      }
    }
  };
  walkSaves(saveRoot, "");
  collectRootOverlayMutations(fs, initialRootHashes, entries);

  entries.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  const revision = computeEntriesRevision(entries);
  return {entries, revision, hasProgress, manualHashes};
}

export function computeEntriesRevision(entries: readonly RenpySaveEntry[]): string {
  const parts = entries.map(([path, bytes]) => `${path}:${bytes.byteLength}:${hashBytes(bytes)}`).join("\n");
  return hashBytes(new TextEncoder().encode(parts));
}

export type RenpyNativeSavesOptions = {
  identity: string;
  restore: Uint8Array | null;
  signal: AbortSignal;
  now?: () => number;
  manualCoalesceMs?: number;
  backgroundCooldownMs?: number;
};

export class RenpyNativeSaves {
  readonly restoredEntries: RenpySaveEntry[] | null;
  private readonly identity: string;
  private readonly signal: AbortSignal;
  private readonly now: () => number;
  private readonly manualCoalesceMs: number;
  private readonly backgroundCooldownMs: number;

  private acknowledgedRevision: string | null = null;
  private acknowledgedManualHashes = new Map<string, string>();
  private lastPublishedAtMs = 0;
  private latest: RenpySaveSnapshot | null = null;
  private prevManualHashes = new Map<string, string>();
  private latestChangedAtMs = 0;
  private latestHasManualDelta = false;
  private latestChangedManualPath: string | null = null;
  private readonly exported = new Map<string, {revision: string; manualHashes: Map<string, string>; order: number}>();
  private sequence = 0;
  private lastAckOrder = 0;

  constructor(options: RenpyNativeSavesOptions) {
    this.identity = options.identity;
    this.signal = options.signal;
    this.now = options.now ?? (() => Date.now());
    this.manualCoalesceMs = options.manualCoalesceMs ?? RENPY_MANUAL_COALESCE_MS;
    this.backgroundCooldownMs = options.backgroundCooldownMs ?? RENPY_BACKGROUND_COOLDOWN_MS;
    this.lastPublishedAtMs = this.now();
    this.restoredEntries = options.restore === null ? null : decodeRenpyGameSave(options.restore, options.identity);
    if (this.restoredEntries) {
      this.acknowledgedRevision = computeEntriesRevision(this.restoredEntries);
      for (const [path, bytes] of this.restoredEntries) {
        if (isRenpyManualSavePath(path)) {
          const digest = hashBytes(bytes);
          this.acknowledgedManualHashes.set(path, digest);
          this.prevManualHashes.set(path, digest);
        }
      }
    }
  }

  private computeManualDelta(snapshot: RenpySaveSnapshot): {changedManualPath: string | null; deletedManual: boolean} {
    let newlyChangedPath: string | null = null;
    let fallbackChangedPath: string | null = null;
    for (const [path, hash] of snapshot.manualHashes) {
      if (this.acknowledgedManualHashes.get(path) !== hash) {
        fallbackChangedPath = path;
        if (this.prevManualHashes.get(path) !== hash) {
          newlyChangedPath = path;
        }
      }
    }
    const deletedManual = [...this.acknowledgedManualHashes.keys()].some(p => !snapshot.manualHashes.has(p));
    const retained = this.latestChangedManualPath &&
      snapshot.manualHashes.has(this.latestChangedManualPath) &&
      this.acknowledgedManualHashes.get(this.latestChangedManualPath) !== snapshot.manualHashes.get(this.latestChangedManualPath)
      ? this.latestChangedManualPath
      : null;
    return {changedManualPath: newlyChangedPath ?? retained ?? fallbackChangedPath, deletedManual};
  }

  observeSnapshot(snapshot: RenpySaveSnapshot, explicitSaveHint = false): void {
    const ts = this.now();
    const prevRevision = this.latest?.revision ?? this.acknowledgedRevision;
    this.latest = snapshot;
    if (!snapshot.hasProgress) {
      this.prevManualHashes = new Map(snapshot.manualHashes);
      this.latestHasManualDelta = false;
      this.latestChangedManualPath = null;
      return;
    }

    const {changedManualPath, deletedManual} = this.computeManualDelta(snapshot);
    const sameRevision = snapshot.revision === prevRevision;
    const preserveExplicit = sameRevision && this.latestHasManualDelta;
    const hasManualDelta = explicitSaveHint || preserveExplicit || changedManualPath !== null || deletedManual;

    if (!sameRevision) {
      this.latestChangedAtMs = ts;
    }
    this.latestHasManualDelta = hasManualDelta;
    this.latestChangedManualPath = changedManualPath;
    this.prevManualHashes = new Map(snapshot.manualHashes);
  }

  availability(ready: boolean): CheckpointAvailability {
    if (!ready || this.signal.aborted) {
      return {available: false, blocker: "NOT_READY", save: saveCapabilities};
    }
    if (!this.latest || !this.latest.hasProgress) {
      return {available: false, blocker: "NO_SAVE", save: saveCapabilities};
    }
    if (this.latest.revision === this.acknowledgedRevision) {
      return {available: false, blocker: "UNCHANGED", save: saveCapabilities};
    }
    const ts = this.now();
    if (this.latestHasManualDelta) {
      if (ts - this.latestChangedAtMs < this.manualCoalesceMs) {
        return {available: false, blocker: "BUSY", save: saveCapabilities};
      }
      return {available: true, blocker: null, revision: this.latest.revision, save: saveCapabilities};
    }
    // Background-only change (persistent / auto-*.save / overlay): enforce cooldown to prevent server spam
    if (this.lastPublishedAtMs > 0 && ts - this.lastPublishedAtMs < this.backgroundCooldownMs) {
      return {available: false, blocker: "UNCHANGED", save: saveCapabilities};
    }
    return {available: true, blocker: null, revision: this.latest.revision, save: saveCapabilities};
  }

  hasDirtyProgress(): boolean {
    return Boolean(this.latest?.hasProgress && this.latest.revision !== this.acknowledgedRevision);
  }

  private findChangedManualBytes(entries: readonly RenpySaveEntry[]): Uint8Array | null {
    if (this.latestChangedManualPath) {
      const found = entries.find(([p]) => p === this.latestChangedManualPath);
      if (found) {return found[1];}
    }
    for (const [path, fileBytes] of entries) {
      if (isRenpyManualSavePath(path) && this.acknowledgedManualHashes.get(path) !== hashBytes(fileBytes)) {
        return fileBytes;
      }
    }
    return null;
  }

  private async resolveExportScreenshot(
    entries: readonly RenpySaveEntry[],
    changedManualBytes: Uint8Array | null,
    fallbackScreenshot: () => Promise<Blob | null>,
  ): Promise<Blob | "UNCHANGED" | undefined> {
    if (changedManualBytes) {
      const embeddedPng = await extractRenpySaveScreenshot(changedManualBytes);
      if (embeddedPng && embeddedPng.byteLength > 64) {
        return new Blob([embeddedPng as Uint8Array<ArrayBuffer>], {type: "image/png"});
      }
      return (await fallbackScreenshot().catch(() => null)) ?? undefined;
    }
    if (this.acknowledgedRevision !== null) {return "UNCHANGED";}
    // First-ever export from background auto-*.save: prefer its embedded screenshot.png over canvas fallback
    for (const [path, fileBytes] of entries) {
      if (isRenpyProgressPath(path)) {
        const embeddedPng = await extractRenpySaveScreenshot(fileBytes);
        if (embeddedPng && embeddedPng.byteLength > 64) {
          return new Blob([embeddedPng as Uint8Array<ArrayBuffer>], {type: "image/png"});
        }
      }
    }
    return (await fallbackScreenshot().catch(() => null)) ?? undefined;
  }

  async exportCheckpoint(
    snapshot: RenpySaveSnapshot,
    fallbackScreenshot: () => Promise<Blob | null>,
    forceImmediate = false,
  ): Promise<RuntimeCheckpoint> {
    this.signal.throwIfAborted();
    if (!snapshot.hasProgress) {throw unavailableError();}
    if (!forceImmediate && snapshot.revision === this.acknowledgedRevision) {throw unavailableError();}
    const bytes = encodeRenpyGameSave(this.identity, snapshot.entries);
    const key = hashBytes(bytes);
    const manualSnapshot = new Map(snapshot.manualHashes);
    const screenshot = await this.resolveExportScreenshot(
      snapshot.entries,
      this.findChangedManualBytes(snapshot.entries),
      fallbackScreenshot,
    );

    this.exported.set(key, {revision: snapshot.revision, manualHashes: manualSnapshot, order: ++this.sequence});
    if (this.exported.size > 32) {this.exported.delete(this.exported.keys().next().value!);}
    return {
      format: renpyGameSaveFormat,
      bytes,
      ...(screenshot !== undefined ? {screenshot} : {}),
    };
  }

  acknowledge(checkpoint: RuntimeCheckpoint): void {
    this.signal.throwIfAborted();
    if (checkpoint.format !== renpyGameSaveFormat) {throw new Error("RUNTIME_RENPY_SAVE_INVALID");}
    const key = hashBytes(checkpoint.bytes);
    const record = this.exported.get(key);
    if (!record) {return;}
    this.exported.delete(key);
    if (record.order > this.lastAckOrder) {
      this.lastAckOrder = record.order;
      this.acknowledgedRevision = record.revision;
      this.acknowledgedManualHashes = record.manualHashes;
      this.lastPublishedAtMs = this.now();
      if (this.latest && this.latest.hasProgress && this.latest.revision !== this.acknowledgedRevision) {
        const {changedManualPath, deletedManual} = this.computeManualDelta(this.latest);
        this.latestHasManualDelta = changedManualPath !== null || deletedManual;
        this.latestChangedManualPath = changedManualPath;
      } else {
        this.latestHasManualDelta = false;
        this.latestChangedManualPath = null;
      }
    }
  }
}
