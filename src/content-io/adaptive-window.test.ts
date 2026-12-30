// @vitest-environment node
import {afterEach, expect, it, vi} from "vitest";
import {abortable} from "./abort.js";
import {BlockPool, type BlockObject, type WindowSource} from "./block-pool.js";
import {DEFAULT_FETCH_POLICY, MAX_FETCH_BYTES} from "./fetch-policy.js";
import {RangeReader} from "./range-reader.js";
import {BLOCK_BYTES as B} from "./source.js";

const pools: BlockPool[] = [];
const tick = async () => {for (let i = 0; i < 40; i++) {await Promise.resolve();}};
const generated: WindowSource["load"] = async (_object, window) =>
  Uint8Array.from({length: window.length}, (_, i) => (Math.floor((window.start + i) / B) + 1) & 0xff);

function setup(loadWindow: WindowSource["load"] = generated, size = 40 * B, windowBytes = B,
  hasLocal?: WindowSource["hasLocal"], localFn?: WindowSource["local"]) {
  const object: BlockObject = {
    key: "game",
    state: {generation: "one", pinnedEtag: null, revoked: false},
    source: {
      identity: {kind: "FILE_SHA256", sha256: "a".repeat(64)},
      sizeBytes: size,
      url: "https://example.test/game",
      purpose: "GAME",
      transport: "RANGE_REQUIRED",
      etagPolicy: "EXPECTED_SHA256",
      contentLengthPolicy: "EXACT_IF_PRESENT",
    },
  };
  const load = vi.fn(loadWindow), local = vi.fn(localFn ?? (async () => null)), failure = vi.fn();
  const pool = new BlockPool(0, undefined, failure, undefined,
    {policy: {...DEFAULT_FETCH_POLICY, smallFileThresholdBytes: B, networkWindowBytes: windowBytes}, hasLocal, local, load});
  pools.push(pool);
  return {object, pool, load, local, failure, reader: new RangeReader("one", object, pool)};
}

afterEach(async () => {
  for (const pool of pools.splice(0)) {
    pool.close(); await tick();
    expect(pool.stats).toMatchObject({active: 0, queued: 0, pending: 0, waiters: 0, temporaryBytes: 0});
  }
});

it("keeps scattered random probes bounded to the configured 256 KiB window", async () => {
  const {reader, load} = setup();
  for (const block of [0, 10, 25, 5, 32]) {
    const out = new Uint8Array(64);
    await reader.readInto(block * B, out);
    expect(out[0]).toBe((block + 1) & 0xff);
  }
  await tick();
  expect(load.mock.calls.map(([, w]) => w.length)).toEqual([B, B, B, B, B]);
});

it("expands contiguous sequential reads from 256 KiB up to 2 MiB without overlapping blocks", async () => {
  const {reader, load} = setup(undefined, 32 * B, B);
  const bytes = new Uint8Array(24 * B);
  await reader.readInto(0, bytes);
  await tick();
  for (let b = 0; b < 24; b++) {
    expect(bytes[b * B]).toBe(b + 1);
  }
  const lengths = load.mock.calls.map(([, w]) => w.length);
  expect(lengths.slice(0, 3)).toEqual([B, B, B]);
  expect(lengths).toContain(2 * B);
  expect(lengths).toContain(4 * B);
  expect(lengths).toContain(MAX_FETCH_BYTES);
  expect(load.mock.calls.length).toBeLessThanOrEqual(10);
  // Every fetched block across all windows is disjoint (zero duplicate block fetches).
  const seen = new Set<number>();
  for (const [, w] of load.mock.calls) {
    for (let n = 0; n < w.blockCount; n++) {
      expect(seen.has(w.firstBlock + n)).toBe(false);
      seen.add(w.firstBlock + n);
    }
  }
});

it("coalesces concurrent sequential block reads into expanded in-flight windows without duplicate fetches", async () => {
  const gates = new Map<number, () => void>();
  const {reader, load} = setup(async (object, window, signal) => {
    await abortable(new Promise<void>(resolve => {gates.set(window.firstBlock, resolve);}), signal);
    return generated(object, window, signal);
  }, 32 * B, B);
  // Issue 10 concurrent block reads (like VLFS pipelining a large PSB read).
  const outputs = Array.from({length: 10}, () => new Uint8Array(B));
  const reads = outputs.map((buf, i) => reader.readInto(i * B, buf));
  await tick();
  // Drain all physical window gates as they appear.
  for (let round = 0; round < 10; round++) {
    for (const [start, release] of [...gates]) {
      gates.delete(start);
      release();
    }
    await tick();
  }
  await Promise.all(reads);
  for (let i = 0; i < 10; i++) {
    expect(outputs[i]![0]).toBe(i + 1);
  }
  // 10 blocks should be satisfied in far fewer than 10 physical windows and with zero duplicate blocks.
  expect(load.mock.calls.length).toBeLessThanOrEqual(7);
  expect(load.mock.calls.some(([, w]) => w.length >= 4 * B)).toBe(true);
  const seen = new Set<number>();
  for (const [, w] of load.mock.calls) {
    for (let n = 0; n < w.blockCount; n++) {
      expect(seen.has(w.firstBlock + n)).toBe(false);
      seen.add(w.firstBlock + n);
    }
  }
});

it("preserves sequential expansion when interleaved with scattered reads on the same archive object", async () => {
  const {reader, load} = setup(undefined, 64 * B, B);
  // Warm up a sequential stream starting at block 0 up to 2 MiB windows.
  await reader.readInto(0, new Uint8Array(10 * B));
  await tick();
  const beforeCalls = load.mock.calls.length;
  // Interleave scattered voice/script probes far away inside the same ZIP object.
  await reader.readInto(50 * B, new Uint8Array(128));
  await reader.readInto(58 * B, new Uint8Array(128));
  await tick();
  const probeCalls = load.mock.calls.slice(beforeCalls);
  expect(probeCalls.map(([, w]) => w.length)).toEqual([B, B]);
  // Continuing the primary sequential stream keeps using 2 MiB windows rather than resetting to 256 KiB.
  const beforeResume = load.mock.calls.length;
  await reader.readInto(10 * B, new Uint8Array(16 * B));
  await tick();
  const resumeLengths = load.mock.calls.slice(beforeResume).map(([, w]) => w.length);
  expect(resumeLengths.length).toBeGreaterThan(0);
  expect(resumeLengths.every(len => len === MAX_FETCH_BYTES)).toBe(true);
});

it("skips async local probes when hasLocal synchronously reports a cold miss", async () => {
  const persisted = new Uint8Array(B).fill(0x5a);
  const known = new Set<number>([2]);
  const {reader, load, local} = setup(undefined, 8 * B, B,
    (_object, index) => known.has(index),
    async (_object, index) => (known.has(index) ? persisted : null));
  const cold = new Uint8Array(64);
  await reader.readInto(0, cold);
  expect(cold[0]).toBe(1);
  expect(local).not.toHaveBeenCalled();
  expect(load).toHaveBeenCalledTimes(1);

  const warm = new Uint8Array(64);
  await reader.readInto(2 * B, warm);
  expect(warm[0]).toBe(0x5a);
  expect(local).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledTimes(1);
});

it("does not wastefully prefetch the next block on a single random 256 KiB whole-block probe when baseBlocks is 1", async () => {
  const {reader, load} = setup(undefined, 32 * B, B);
  for (const block of [0, 10, 20, 30]) {
    const out = new Uint8Array(B);
    await reader.readInto(block * B, out);
    expect(out[0]).toBe((block + 1) & 0xff);
  }
  await tick();
  expect(load).toHaveBeenCalledTimes(4);
  expect(load.mock.calls.map(([, w]) => [w.firstBlock, w.blockCount])).toEqual([[0, 1], [10, 1], [20, 1], [30, 1]]);
});

it("still prefetches under default 5 MiB / 2 MiB policy while 512 KiB of OUTPUT credits are held", async () => {
  const object: BlockObject = {
    key: "iso",
    state: {generation: "one", pinnedEtag: null, revoked: false},
    source: {
      identity: {kind: "FILE_SHA256", sha256: "b".repeat(64)},
      sizeBytes: 32 * B,
      url: "https://example.test/iso",
      purpose: "GAME",
      transport: "RANGE_REQUIRED",
      etagPolicy: "EXPECTED_SHA256",
      contentLengthPolicy: "EXACT_IF_PRESENT",
    },
  };
  const load = vi.fn(generated);
  const pool = new BlockPool(0, undefined, vi.fn(), undefined,
    {policy: DEFAULT_FETCH_POLICY, local: async () => null, load});
  pools.push(pool);
  const reader = new RangeReader("one", object, pool);
  const holdA = await pool.credits.reserve(B, "OUTPUT");
  const holdB = await pool.credits.reserve(B, "OUTPUT");
  try {
    await reader.readInto(7 * B, new Uint8Array(1));
    await tick();
    expect(load).toHaveBeenCalledTimes(2);
    expect(load.mock.calls.map(([, w]) => [w.firstBlock, w.blockCount])).toEqual([[0, 8], [8, 8]]);
  } finally {
    holdA();
    holdB();
  }
});

it("runs up to 4 concurrent whole-file loads for small files <= 2 MiB while serializing > 2 MiB whole files", async () => {
  let inFlight = 0;
  let peak = 0;
  const releases: Array<() => void> = [];
  const pool = new BlockPool(0, undefined, vi.fn(), undefined, {
    policy: DEFAULT_FETCH_POLICY,
    local: async () => null,
    load: async (_object, window) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise<void>(resolve => releases.push(resolve));
      inFlight -= 1;
      return new Uint8Array(window.length).fill(5);
    },
  });
  pools.push(pool);
  const makeObject = (key: string, sizeBytes: number): BlockObject => ({
    key,
    state: {generation: "one", pinnedEtag: null, revoked: false},
    source: {
      identity: {kind: "FILE_SHA256", sha256: "c".repeat(64)},
      sizeBytes,
      url: `https://example.test/${key}`,
      purpose: "GAME",
      transport: "WHOLE_ALLOWED",
      etagPolicy: "EXPECTED_SHA256",
      contentLengthPolicy: "EXACT_IF_PRESENT",
    },
  });
  const smallReads = Array.from({length: 4}, (_, i) => {
    const obj = makeObject(`small-${i}`, 32 * 1024);
    return new RangeReader(`r-${i}`, obj, pool).readInto(0, new Uint8Array(32 * 1024));
  });
  await tick();
  expect(peak).toBe(4);
  while (releases.length) {releases.shift()!(); await tick();}
  await Promise.all(smallReads);

  peak = 0;
  const largeReads = Array.from({length: 2}, (_, i) => {
    const obj = makeObject(`large-${i}`, 3 * 1024 * 1024);
    return new RangeReader(`l-${i}`, obj, pool).readInto(0, new Uint8Array(1024));
  });
  await tick();
  expect(peak).toBe(1);
  while (releases.length) {releases.shift()!(); await tick();}
  await Promise.all(largeReads);
});

it("does not falsely expand concurrent strided window reads when intermediate blocks were not demanded", async () => {
  const {object, pool, load} = setup(undefined, 32 * B, 3 * B);
  const readers = Array.from({length: 8}, (_, i) => new RangeReader(`r${i}`, object, pool));
  await Promise.all(readers.map(async (r, index) => {
    const offset = (index % 4) * 3 * B + (index >= 4 ? B : 0);
    const out = new Uint8Array(B + 17);
    await r.readInto(offset, out);
    expect(out[0]).toBe((Math.floor(offset / B) + 1) & 0xff);
  }));
  await tick();
  const ranges = load.mock.calls.map(([, w]) => `${w.firstBlock}-${w.firstBlock + w.blockCount}`);
  expect(ranges.filter(r => r !== "12-15").sort()).toEqual(["0-3", "3-6", "6-9", "9-12"]);
});

it("caps sequential demand, prefetch, and materialization windows on Slow 3G (<150 KiB/s) and recovers when link speeds up", async () => {
  let clockMs = 1000;
  let msPerBlock = 5120; // 256 KiB / 5.12s = 50 KiB/s (Slow 3G)
  const load = vi.fn<WindowSource["load"]>(async (object, window, signal, origins) => {
    clockMs += window.blockCount * msPerBlock;
    for (let n = 0; n < window.blockCount; n++) {origins?.push("NETWORK");}
    return generated(object, window, signal);
  });
  const object: BlockObject = {
    key: "slow-3g-game",
    state: {generation: "one", pinnedEtag: null, revoked: false},
    source: {
      identity: {kind: "FILE_SHA256", sha256: "d".repeat(64)},
      sizeBytes: 64 * B,
      url: "https://example.test/slow-3g",
      purpose: "GAME",
      transport: "RANGE_REQUIRED",
      etagPolicy: "EXPECTED_SHA256",
      contentLengthPolicy: "EXACT_IF_PRESENT",
    },
  };
  const pool = new BlockPool(0, undefined, vi.fn(), undefined, {
    policy: {...DEFAULT_FETCH_POLICY, smallFileThresholdBytes: B, networkWindowBytes: B},
    local: async () => null,
    load,
  }, () => clockMs);
  pools.push(pool);
  const reader = new RangeReader("slow", object, pool);

  // Under 50 KiB/s Slow 3G, 12 sequential blocks stay capped at 256 KiB (never scaling to 2 MiB).
  await reader.readInto(0, new Uint8Array(12 * B));
  await tick();
  const slowLengths = load.mock.calls.map(([, w]) => w.length);
  expect(slowLengths.length).toBeGreaterThanOrEqual(12);
  expect(Math.max(...slowLengths)).toBe(B);

  // Even MATERIALIZE priority respects the Slow 3G cap instead of issuing 2 MiB HoL-blocking windows.
  const beforeMat = load.mock.calls.length;
  await pool.copy(object, 20, 0, new Uint8Array(B), () => pool.check(object), {priority: "MATERIALIZE"});
  expect(load.mock.calls.slice(beforeMat).map(([, w]) => w.length)).toEqual([B]);

  // At 100 KiB/s (marginal 3G, <150 KiB/s), cap relaxes to 512 KiB (2 blocks) and never hits 1–2 MiB.
  msPerBlock = 2560; // 256 KiB / 2.56s = 100 KiB/s
  const beforeMed = load.mock.calls.length;
  await reader.readInto(24 * B, new Uint8Array(12 * B));
  await tick();
  const medLengths = load.mock.calls.slice(beforeMed).map(([, w]) => w.length);
  expect(medLengths).toContain(2 * B);
  expect(Math.max(...medLengths)).toBe(2 * B);

  // When the network recovers to broadband (2.5 MiB/s), sequential windows ramp back up to 2 MiB.
  msPerBlock = 100; // 256 KiB / 0.1s = 2560 KiB/s
  const beforeFast = load.mock.calls.length;
  await reader.readInto(40 * B, new Uint8Array(20 * B));
  await tick();
  const fastLengths = load.mock.calls.slice(beforeFast).map(([, w]) => w.length);
  expect(fastLengths).toContain(MAX_FETCH_BYTES);
});

it("reacts rapidly when throughput drops from Gigabit LAN to Slow 3G and ignores local cache hits", async () => {
  let clockMs = 1000;
  let msPerBlock = 5; // ~50 MiB/s LAN
  let origin: "NETWORK" | "PERSISTENT" = "NETWORK";
  const load = vi.fn<WindowSource["load"]>(async (object, window, signal, origins) => {
    clockMs += window.blockCount * msPerBlock;
    for (let n = 0; n < window.blockCount; n++) {origins?.push(origin);}
    return generated(object, window, signal);
  });
  const object: BlockObject = {
    key: "drop-game",
    state: {generation: "one", pinnedEtag: null, revoked: false},
    source: {
      identity: {kind: "FILE_SHA256", sha256: "e".repeat(64)},
      sizeBytes: 64 * B,
      url: "https://example.test/drop",
      purpose: "GAME",
      transport: "RANGE_REQUIRED",
      etagPolicy: "EXPECTED_SHA256",
      contentLengthPolicy: "EXACT_IF_PRESENT",
    },
  };
  const pool = new BlockPool(0, undefined, vi.fn(), undefined, {
    policy: {...DEFAULT_FETCH_POLICY, smallFileThresholdBytes: B, networkWindowBytes: MAX_FETCH_BYTES},
    local: async () => null,
    load,
  }, () => clockMs);
  pools.push(pool);
  const reader = new RangeReader("drop", object, pool);

  // Warm up on 50 MiB/s LAN (full 2 MiB windows).
  await reader.readInto(0, new Uint8Array(8 * B));
  await tick();
  expect(load.mock.calls[0]?.[1].length).toBe(MAX_FETCH_BYTES);

  // Sudden drop to Slow 3G (50 KiB/s): within 2 slow windows the cap must drop to <= 512 KiB.
  msPerBlock = 5120;
  const beforeDrop = load.mock.calls.length;
  await reader.readInto(16 * B, new Uint8Array(12 * B));
  await tick();
  const dropLengths = load.mock.calls.slice(beforeDrop).map(([, w]) => w.length);
  expect(dropLengths.at(-1)).toBeLessThanOrEqual(2 * B);

  // Fast PERSISTENT cache hits must NOT fool the throughput cap into expanding back to 2 MiB.
  origin = "PERSISTENT";
  msPerBlock = 1;
  await reader.readInto(32 * B, new Uint8Array(4 * B));
  await tick();
  origin = "NETWORK";
  msPerBlock = 5120;
  const afterLocal = load.mock.calls.length;
  await reader.readInto(40 * B, new Uint8Array(4 * B));
  await tick();
  const afterLocalLengths = load.mock.calls.slice(afterLocal).map(([, w]) => w.length);
  expect(Math.max(...afterLocalLengths)).toBeLessThanOrEqual(2 * B);
});
