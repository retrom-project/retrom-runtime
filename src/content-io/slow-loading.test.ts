// @vitest-environment node
import {afterEach, expect, it, vi} from "vitest";
import {BlockPool, type BlockLoader, type BlockObject} from "./block-pool.js";
import {ContentIOError} from "./errors.js";
import {blockRange} from "./http.js";
import {NetworkWait} from "./network-wait.js";
import {RangeReader} from "./range-reader.js";
import {
  SLOW_LOAD_HIDE_DELAY_MS,
  SLOW_LOAD_THRESHOLD_MS,
  SlowLoadTracker,
  type ContentLoadingState,
} from "./slow-loading.js";
import {BLOCK_BYTES as B} from "./source.js";

const pools: BlockPool[] = [];
const byteAt = (n: number) => (n * 11 + 5) & 255;
const makeObject = (): BlockObject => ({
  key: "slow-game",
  state: {generation: "g1", pinnedEtag: null, revoked: false},
  source: {
    identity: {kind: "FILE_SHA256", sha256: "b".repeat(64)},
    sizeBytes: 2 * B,
    url: "https://example.test/slow-game",
    purpose: "GAME",
    transport: "RANGE_REQUIRED",
    etagPolicy: "EXPECTED_SHA256",
    contentLengthPolicy: "EXACT_IF_PRESENT",
  },
});

afterEach(() => {
  vi.useRealTimers();
  for (const pool of pools.splice(0)) {pool.close();}
});

it("stays silent when foreground reads finish faster than the threshold", () => {
  vi.useFakeTimers();
  const states: ContentLoadingState[] = [];
  const tracker = new SlowLoadTracker(state => states.push(state));

  const leave = tracker.enter();
  vi.advanceTimersByTime(SLOW_LOAD_THRESHOLD_MS - 1);
  expect(states).toEqual([]);
  leave();
  vi.advanceTimersByTime(SLOW_LOAD_THRESHOLD_MS * 2);
  expect(states).toEqual([]);
  expect(tracker.state).toBe("IDLE");
});

it("emits LOADING past threshold, coalesces back-to-back reads, and returns to IDLE after debounce", () => {
  vi.useFakeTimers();
  const states: ContentLoadingState[] = [];
  const tracker = new SlowLoadTracker(state => states.push(state));

  const leave1 = tracker.enter();
  vi.advanceTimersByTime(SLOW_LOAD_THRESHOLD_MS);
  expect(states).toEqual(["LOADING"]);
  expect(tracker.state).toBe("LOADING");

  // Completing first read and quickly entering second read must not flicker IDLE.
  leave1();
  vi.advanceTimersByTime(SLOW_LOAD_HIDE_DELAY_MS - 20);
  const leave2 = tracker.enter();
  vi.advanceTimersByTime(SLOW_LOAD_HIDE_DELAY_MS * 2);
  expect(states).toEqual(["LOADING"]);

  // Releasing second read transitions to IDLE after hide debounce; extra release calls are no-ops.
  leave2();
  leave2();
  expect(states).toEqual(["LOADING"]);
  vi.advanceTimersByTime(SLOW_LOAD_HIDE_DELAY_MS);
  expect(states).toEqual(["LOADING", "IDLE"]);
  expect(tracker.state).toBe("IDLE");
});

it("clears LOADING immediately on dispose and ignores subsequent enters", () => {
  vi.useFakeTimers();
  const states: ContentLoadingState[] = [];
  const tracker = new SlowLoadTracker(state => states.push(state));

  tracker.enter();
  vi.advanceTimersByTime(SLOW_LOAD_THRESHOLD_MS);
  expect(states).toEqual(["LOADING"]);

  tracker.dispose();
  expect(states).toEqual(["LOADING", "IDLE"]);
  expect(tracker.state).toBe("IDLE");

  const leave = tracker.enter();
  vi.advanceTimersByTime(SLOW_LOAD_THRESHOLD_MS * 2);
  leave();
  expect(states).toEqual(["LOADING", "IDLE"]);
});

it("reports slow RangeReader misses past threshold while keeping L1 cache hits and fast misses silent", async () => {
  vi.useFakeTimers();
  const pending: Array<() => void> = [];
  const loader: BlockLoader = async (target, index) => {
    await new Promise<void>(resolve => pending.push(resolve));
    const {start, length} = blockRange(target.source, index);
    return Uint8Array.from({length}, (_, n) => byteAt(start + n));
  };
  const pool = new BlockPool(0, loader);
  pools.push(pool);
  const states: ContentLoadingState[] = [];
  const slowLoad = new SlowLoadTracker(state => states.push(state));
  const network = new NetworkWait();
  const reader = new RangeReader("r1", makeObject(), pool, undefined, undefined, network, slowLoad);

  // Slow cold read (block 0) takes longer than threshold -> emits LOADING then IDLE.
  const first = new Uint8Array(64);
  const firstRead = reader.readInto(0, first);
  await vi.advanceTimersByTimeAsync(0);
  expect(pending).toHaveLength(1);
  vi.advanceTimersByTime(SLOW_LOAD_THRESHOLD_MS);
  expect(states).toEqual(["LOADING"]);

  pending.shift()!();
  await expect(firstRead).resolves.toBe(64);
  expect([...first]).toEqual(Array.from({length: 64}, (_, n) => byteAt(n)));
  vi.advanceTimersByTime(SLOW_LOAD_HIDE_DELAY_MS);
  expect(states).toEqual(["LOADING", "IDLE"]);

  // Subsequent L1 cache hit on block 0 must never trigger LOADING.
  const cached = new Uint8Array(64);
  await expect(reader.readInto(0, cached)).resolves.toBe(64);
  vi.advanceTimersByTime(SLOW_LOAD_THRESHOLD_MS * 2);
  expect(states).toEqual(["LOADING", "IDLE"]);

  // Fast cold read (block 1) under threshold must stay silent.
  const second = new Uint8Array(64);
  const secondRead = reader.readInto(B, second);
  await vi.advanceTimersByTimeAsync(0);
  expect(pending).toHaveLength(1);
  vi.advanceTimersByTime(SLOW_LOAD_THRESHOLD_MS - 50);
  pending.shift()!();
  await expect(secondRead).resolves.toBe(64);
  vi.advanceTimersByTime(SLOW_LOAD_THRESHOLD_MS * 2);
  expect(states).toEqual(["LOADING", "IDLE"]);

  // Aborting a slow read cleans up LOADING cleanly.
  const pool2 = new BlockPool(0, async (_target, _index, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), {once: true});
  }));
  pools.push(pool2);
  const states2: ContentLoadingState[] = [];
  const slow2 = new SlowLoadTracker(state => states2.push(state));
  const reader2 = new RangeReader("r2", makeObject(), pool2, undefined, undefined, new NetworkWait(), slow2);
  const controller = new AbortController();
  const aborted = reader2.readInto(0, new Uint8Array(16), controller.signal);
  vi.advanceTimersByTime(SLOW_LOAD_THRESHOLD_MS);
  expect(states2).toEqual(["LOADING"]);
  controller.abort();
  await expect(aborted).rejects.toBeTruthy();
  vi.advanceTimersByTime(SLOW_LOAD_HIDE_DELAY_MS);
  expect(states2).toEqual(["LOADING", "IDLE"]);
});

it("suppresses LOADING during network outage and restarts threshold on recovery without post-outage flash", async () => {
  vi.useFakeTimers();
  const timeline: string[] = [];
  const slowLoad = new SlowLoadTracker(state => timeline.push(`LOAD:${state}`));
  const network = new NetworkWait(state => {
    slowLoad.setSuppressed(state === "WAITING");
    timeline.push(`NET:${state}`);
  });

  // Case 1: Worker reports WAITING -> RESTORED, and RangeReader receives READ_OK 50ms after RESTORED.
  const leave1 = slowLoad.enter();
  const tok1 = {};
  network.enter(tok1);
  vi.advanceTimersByTime(SLOW_LOAD_THRESHOLD_MS * 2);
  expect(timeline).toEqual(["NET:WAITING"]);
  expect(slowLoad.state).toBe("IDLE");

  network.leave(tok1, true);
  vi.advanceTimersByTime(50);
  leave1();
  vi.advanceTimersByTime(SLOW_LOAD_THRESHOLD_MS * 2);
  expect(timeline).toEqual(["NET:WAITING", "NET:RESTORED"]);
  expect(slowLoad.state).toBe("IDLE");

  // Case 2: Read was already LOADING before outage -> WAITING clears LOADING immediately;
  // if read stays slow past threshold after RESTORED, LOADING resumes cleanly.
  timeline.length = 0;
  const leave2 = slowLoad.enter();
  vi.advanceTimersByTime(SLOW_LOAD_THRESHOLD_MS);
  expect(timeline).toEqual(["LOAD:LOADING"]);

  const tok2 = {};
  network.enter(tok2);
  expect(timeline).toEqual(["LOAD:LOADING", "LOAD:IDLE", "NET:WAITING"]);

  network.leave(tok2, true);
  expect(timeline).toEqual(["LOAD:LOADING", "LOAD:IDLE", "NET:WAITING", "NET:RESTORED"]);
  vi.advanceTimersByTime(SLOW_LOAD_THRESHOLD_MS - 1);
  expect(slowLoad.state).toBe("IDLE");
  vi.advanceTimersByTime(1);
  expect(timeline).toEqual(["LOAD:LOADING", "LOAD:IDLE", "NET:WAITING", "NET:RESTORED", "LOAD:LOADING"]);

  leave2();
  vi.advanceTimersByTime(SLOW_LOAD_HIDE_DELAY_MS);
  expect(timeline).toEqual(["LOAD:LOADING", "LOAD:IDLE", "NET:WAITING", "NET:RESTORED", "LOAD:LOADING", "LOAD:IDLE"]);

  // Case 3: End-to-end RangeReader retry outage stays silent across recovery.
  timeline.length = 0;
  let attempt = 0;
  const loader: BlockLoader = async (target, index) => {
    attempt += 1;
    if (attempt === 1) {throw new ContentIOError("NETWORK_FAILED");}
    const {start, length} = blockRange(target.source, index);
    return Uint8Array.from({length}, (_, n) => byteAt(start + n));
  };
  const pool = new BlockPool(0, loader);
  pools.push(pool);
  const reader = new RangeReader("r-net", makeObject(), pool, undefined, undefined, network, slowLoad);
  const readPromise = reader.readInto(0, new Uint8Array(64));
  await vi.advanceTimersByTimeAsync(0);
  vi.advanceTimersByTime(SLOW_LOAD_THRESHOLD_MS);
  expect(timeline).toEqual(["NET:WAITING"]);
  await vi.advanceTimersByTimeAsync(1000);
  await expect(readPromise).resolves.toBe(64);
  vi.advanceTimersByTime(SLOW_LOAD_THRESHOLD_MS);
  expect(timeline).toEqual(["NET:WAITING", "NET:RESTORED"]);
});
