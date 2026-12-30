import {describe, expect, it, vi} from "vitest";
import {
  buildRenpy7ExtractInitScript,
  buildRenpy7ExtractStepScript,
  RenpyScriptPrefetcher,
  selectStartupScriptEntries,
} from "./script-prefetch.js";

describe("Ren'Py startup loose-script prefetcher and font extract helper", () => {
  it("selects only bounded loose game script files and excludes caches, archives, media, and oversized files", () => {
    const entries = [
      {path: "game/script.rpyc", size: 1024},
      {path: "game/sub/ch01.RPYC", size: 2048},
      {path: "game/helper.rpy", size: 512},
      {path: "game/macro.rpym", size: 256},
      {path: "game/macro.rpymc", size: 256},
      {path: "game/python-packages/util.py", size: 128},
      {path: "game/empty.rpyc", size: 0},
      {path: "game/cache/bytecode.rpyb", size: 4096},
      {path: "game/bytecode.rpyb", size: 4096},
      {path: "game/image.rpa", size: 500_000},
      {path: "game/images/cg.png", size: 100_000},
      {path: "game/audio/bgm.ogg", size: 200_000},
      {path: "README.py", size: 100},
      {path: "game/huge.rpyc", size: 5 * 1024 * 1024},
    ];
    expect(selectStartupScriptEntries(entries).map(e => e.path)).toEqual([
      "game/script.rpyc",
      "game/sub/ch01.RPYC",
      "game/helper.rpy",
      "game/macro.rpym",
      "game/macro.rpymc",
      "game/python-packages/util.py",
    ]);

    // Enforces total byte budget cap cleanly
    const many = Array.from({length: 12}, (_, i) => ({
      path: `game/ch${i}.rpyc`,
      size: 3 * 1024 * 1024,
    }));
    const selected = selectStartupScriptEntries(many);
    expect(selected.length).toBe(10); // 30 MiB <= 32 MiB cap
    expect(selected.reduce((s, e) => s + e.size, 0)).toBeLessThanOrEqual(32 * 1024 * 1024);
  });

  it("prefetches concurrently, serves sync hits once, deduplicates in-flight reads, and clears cleanly", async () => {
    const resolvers = new Map<string, {resolve: (b: Uint8Array) => void; reject: (e: Error) => void}>();
    let active = 0;
    let peak = 0;
    const calls: string[] = [];

    const readRange = vi.fn((path: string) => {
      calls.push(path);
      active += 1;
      peak = Math.max(peak, active);
      return new Promise<Uint8Array>((resolve, reject) => {
        resolvers.set(path, {
          resolve: b => {active -= 1; resolve(b);},
          reject: e => {active -= 1; reject(e);},
        });
      });
    });

    const manifest = [
      {path: "game/a.rpyc", size: 4},
      {path: "game/b.rpyc", size: 4},
      {path: "game/c.rpyc", size: 4},
      {path: "game/d.rpyc", size: 4},
    ];
    const ac = new AbortController();
    const prefetcher = new RenpyScriptPrefetcher(manifest, readRange, ac.signal, {concurrency: 2});
    prefetcher.start();

    // Respects concurrency=2 cap
    expect(peak).toBe(2);
    expect(calls).toEqual(["game/a.rpyc", "game/b.rpyc"]);

    // Claiming in-flight game/b.rpyc returns the existing promise (no duplicate readRange!)
    const claimedB = prefetcher.claimInFlight("game/b.rpyc", 0, 4);
    expect(claimedB).not.toBeNull();
    expect(prefetcher.claimInFlight("game/b.rpyc", 1, 3)).toBeNull();
    expect(prefetcher.claimInFlight("game/b.rpyc", 0, 2)).toBeNull();
    expect(calls).toEqual(["game/a.rpyc", "game/b.rpyc"]);

    // Resolve game/a.rpyc -> buffered for sync hit, worker moves to game/c.rpyc
    resolvers.get("game/a.rpyc")!.resolve(Uint8Array.of(1, 2, 3, 4));
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toEqual(["game/a.rpyc", "game/b.rpyc", "game/c.rpyc"]);

    // takeSync serves game/a.rpyc once, then evicts to avoid retaining JS memory
    expect(prefetcher.takeSync("game/a.rpyc", 1, 3)).toBeNull();
    expect(prefetcher.takeSync("game/a.rpyc", 0, 2)).toBeNull();
    expect(prefetcher.takeSync("game/a.rpyc", 0, 4)).toEqual(Uint8Array.of(1, 2, 3, 4));
    expect(prefetcher.takeSync("game/a.rpyc", 0, 4)).toBeNull();

    // Resolving claimed game/b.rpyc delivers to caller without double-buffering in completed map
    resolvers.get("game/b.rpyc")!.resolve(Uint8Array.of(5, 6, 7, 8));
    expect(await claimedB).toEqual(Uint8Array.of(5, 6, 7, 8));
    expect(prefetcher.takeSync("game/b.rpyc", 0, 4)).toBeNull();

    // Unclaimed background failure on game/c.rpyc is swallowed cleanly (never crashes startup)
    resolvers.get("game/c.rpyc")!.reject(new Error("transient cache miss"));
    await Promise.resolve();
    await Promise.resolve();
    expect(prefetcher.takeSync("game/c.rpyc", 0, 4)).toBeNull();

    // clear() stops retaining bytes and prevents future buffering
    prefetcher.clear();
    resolvers.get("game/d.rpyc")?.resolve(Uint8Array.of(9, 10, 11, 12));
    await Promise.resolve();
    expect(prefetcher.takeSync("game/d.rpyc", 0, 4)).toBeNull();
  });

  it("propagates rejection when a foreground consumer claims an in-flight read that fails", async () => {
    let rejectRead!: (err: Error) => void;
    const readRange = vi.fn(() => new Promise<Uint8Array>((_res, rej) => {rejectRead = rej;}));
    const prefetcher = new RenpyScriptPrefetcher(
      [{path: "game/fail.rpyc", size: 8}],
      readRange,
      new AbortController().signal,
      {concurrency: 1},
    );
    prefetcher.start();
    const claimed = prefetcher.claimInFlight("game/fail.rpyc", 0, 8);
    expect(claimed).not.toBeNull();
    rejectRead(new Error("NETWORK_ERR"));
    await expect(claimed).rejects.toThrow("NETWORK_ERR");
  });

  it("builds chunked Ren'Py 7 extraction scripts and skips NotoSansSC font when no TextHook is active", () => {
    const withoutHook = buildRenpy7ExtractInitScript(false);
    expect(withoutHook).toContain("_NotoSansSC-Regular.otf");
    expect(withoutHook).toContain("_retrom_ez.infolist()");

    const withHook = buildRenpy7ExtractInitScript(true);
    expect(withHook).toContain("_retrom_em = _retrom_ez.infolist()");
    expect(withHook).not.toContain("_NotoSansSC-Regular.otf");

    const step = buildRenpy7ExtractStepScript(0.04);
    expect(step).toContain("_retrom_ez.extract(");
    expect(step).toContain("os.unlink('/game.zip')");
  });
});
