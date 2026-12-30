import type {RenpyManifestEntry} from "./engine-detect.js";

const MAX_SCRIPT_FILE_BYTES = 4 * 1024 * 1024;
const MAX_PREFETCH_TOTAL_BYTES = 32 * 1024 * 1024;
const DEFAULT_CONCURRENCY = 12;
const LOOSE_SCRIPT_EXTENSIONS = [".rpyc", ".rpymc", ".rpy", ".rpym", ".py"] as const;
const BUNDLED_RENPY7_CJK_FONT = "renpy/common/_NotoSansSC-Regular.otf";

/**
 * Selects bounded loose script files under `game/` that Ren'Py unconditionally loads
 * during boot (`Script.load_script`). Archives (`.rpa`/`.rpi`), caches, media, and
 * oversized files are never prefetched.
 */
export function selectStartupScriptEntries(
  manifest: readonly RenpyManifestEntry[],
): RenpyManifestEntry[] {
  const selected: RenpyManifestEntry[] = [];
  let totalBytes = 0;
  for (const entry of manifest) {
    if (entry.size <= 0 || entry.size > MAX_SCRIPT_FILE_BYTES) {continue;}
    const lower = entry.path.toLowerCase();
    if (!lower.startsWith("game/")) {continue;}
    if (lower.startsWith("game/cache/") || lower === "game/bytecode.rpyb") {continue;}
    if (!LOOSE_SCRIPT_EXTENSIONS.some(ext => lower.endsWith(ext))) {continue;}
    if (totalBytes + entry.size > MAX_PREFETCH_TOTAL_BYTES) {break;}
    selected.push(entry);
    totalBytes += entry.size;
  }
  return selected;
}

export type ScriptPrefetchOptions = {
  concurrency?: number;
};

/**
 * Concurrently prefetches startup-required loose scripts through `content.readRange`
 * while WASM initializes and extracts the engine zip, overlapping I/O with CPU startup.
 * Consumed entries are evicted immediately on handoff and cleared on `ready` or `exit()`.
 */
export class RenpyScriptPrefetcher {
  private readonly entries: readonly RenpyManifestEntry[];
  private readonly completed = new Map<string, Uint8Array>();
  private readonly inFlight = new Map<string, {size: number; promise: Promise<Uint8Array>}>();
  private readonly claimed = new Set<string>();
  private readonly concurrency: number;
  private cursor = 0;
  private started = false;
  private closed = false;

  constructor(
    manifest: readonly RenpyManifestEntry[],
    private readonly readRange: (path: string, size: number) => Promise<Uint8Array>,
    private readonly signal: AbortSignal,
    options?: ScriptPrefetchOptions,
  ) {
    this.entries = selectStartupScriptEntries(manifest);
    this.concurrency = Math.max(1, options?.concurrency ?? DEFAULT_CONCURRENCY);
  }

  start(): void {
    if (this.started || this.closed || this.signal.aborted || this.entries.length === 0) {return;}
    this.started = true;
    const workers = Math.min(this.concurrency, this.entries.length);
    for (let i = 0; i < workers; i += 1) {
      void this.runWorker();
    }
  }

  private async runWorker(): Promise<void> {
    while (!this.closed && !this.signal.aborted) {
      const idx = this.cursor;
      if (idx >= this.entries.length) {return;}
      this.cursor = idx + 1;
      const entry = this.entries[idx]!;
      if (this.completed.has(entry.path) || this.inFlight.has(entry.path) || this.claimed.has(entry.path)) {
        continue;
      }
      const promise = this.readRange(entry.path, entry.size);
      this.inFlight.set(entry.path, {size: entry.size, promise});
      try {
        const bytes = await promise;
        this.inFlight.delete(entry.path);
        const wasClaimed = this.claimed.delete(entry.path);
        if (!wasClaimed && !this.closed && !this.signal.aborted && bytes.byteLength === entry.size) {
          this.completed.set(entry.path, bytes);
        }
      } catch {
        this.inFlight.delete(entry.path);
        this.claimed.delete(entry.path);
      }
    }
  }

  takeSync(path: string, offset: number, length: number): Uint8Array | null {
    if (this.closed || offset !== 0) {return null;}
    const bytes = this.completed.get(path);
    if (!bytes || bytes.byteLength !== length) {return null;}
    this.completed.delete(path);
    return bytes;
  }

  claimInFlight(path: string, offset: number, length: number): Promise<Uint8Array> | null {
    if (this.closed || offset !== 0) {return null;}
    const active = this.inFlight.get(path);
    if (!active || active.size !== length) {return null;}
    this.claimed.add(path);
    return active.promise;
  }

  clear(): void {
    this.closed = true;
    this.completed.clear();
    this.inFlight.clear();
    this.claimed.clear();
  }
}

/**
 * Generates the Python 2.7 initialization snippet for chunked Ren'Py 7 `game.zip` extraction.
 * Skips extracting the 8.1 MiB bundled NotoSansSC fallback font unless a TextHook is active.
 */
export function buildRenpy7ExtractInitScript(includeBundledCjkFont: boolean): string {
  const listExpr = includeBundledCjkFont
    ? "_retrom_ez.infolist()"
    : `[_m for _m in _retrom_ez.infolist() if _m.filename != '${BUNDLED_RENPY7_CJK_FONT}']`;
  return [
    "import zipfile",
    "_retrom_ez = zipfile.ZipFile('game.zip', 'r')",
    `_retrom_em = ${listExpr}`,
    "_retrom_ei = 0",
    "",
  ].join("\n");
}

/**
 * Generates a time-sliced extraction step (~40ms) for Ren'Py 7 `game.zip` so unpacking
 * never freezes the shared browser main thread. Unlinks `/game.zip` when complete.
 */
export function buildRenpy7ExtractStepScript(sliceSeconds = 0.04): string {
  return [
    "import os, time",
    `_retrom_et = time.time() + ${sliceSeconds}`,
    "while _retrom_ei < len(_retrom_em):",
    " _retrom_ez.extract(_retrom_em[_retrom_ei], '.')",
    " _retrom_ei += 1",
    " if time.time() >= _retrom_et:",
    "  break",
    "if _retrom_ei >= len(_retrom_em):",
    " _retrom_ez.close()",
    " del _retrom_ez, _retrom_em, _retrom_ei, _retrom_et",
    " try:",
    "  os.unlink('/game.zip')",
    " except OSError:",
    "  pass",
    "",
  ].join("\n");
}
