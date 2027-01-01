// @vitest-environment node
import {afterEach, expect, it, vi} from "vitest";
import type {WorkerBootV1} from "../../contracts/content-io/v1/content-io.js";
import {BlockPool, type BlockLoader, type BlockObject} from "./block-pool.js";
import {closeSyncBuffer, controls, createSyncBuffer, State} from "./bridge/blocking.js";
import {base} from "./bridge/protocol.js";
import {ContentSessionClient} from "./client.js";
import {ContentIOError, errorNumbers} from "./errors.js";
import {blockRange} from "./http.js";
import {NetworkWait} from "./network-wait.js";
import {RangeReader} from "./range-reader.js";
import {ContentSessionService} from "./service.js";
import {
  SLOW_LOAD_HIDE_DELAY_MS,
  SLOW_LOAD_THRESHOLD_MS,
  SYNC_LOAD_IDLE_GRACE_POLLS,
  SYNC_LOAD_POLL_INTERVAL_MS,
  SlowLoadTracker,
  SyncChannelLoadMonitor,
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
  vi.unstubAllGlobals();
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

  // Case 3: End-to-end RangeReader retry outage lasting past threshold stays silent across recovery.
  timeline.length = 0;
  let attempt = 0;
  const loader: BlockLoader = async (target, index) => {
    attempt += 1;
    if (attempt <= 2) {throw new ContentIOError("NETWORK_FAILED");}
    const {start, length} = blockRange(target.source, index);
    return Uint8Array.from({length}, (_, n) => byteAt(start + n));
  };
  const pool = new BlockPool(0, loader);
  pools.push(pool);
  const reader = new RangeReader("r-net", makeObject(), pool, undefined, undefined, network, slowLoad);
  const readPromise = reader.readInto(0, new Uint8Array(64));
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(SLOW_LOAD_THRESHOLD_MS + 200);
  expect(timeline).toEqual(["NET:WAITING"]);
  await vi.advanceTimersByTimeAsync(2000);
  await expect(readPromise).resolves.toBe(64);
  vi.advanceTimersByTime(SLOW_LOAD_THRESHOLD_MS);
  expect(timeline).toEqual(["NET:WAITING", "NET:RESTORED"]);
});

it("tracks Worker sync-channel blocking reads past threshold while coalescing multi-block gaps and tearing down on close", () => {
  vi.useFakeTimers();
  const states: ContentLoadingState[] = [];
  const slowLoad = new SlowLoadTracker(state => states.push(state));
  const monitor = new SyncChannelLoadMonitor(slowLoad);
  const buffer = createSyncBuffer(1);
  const control = controls(buffer);

  monitor.track("ch-1", buffer);
  expect(monitor.trackedCount).toBe(1);

  // Short read under threshold stays silent.
  Atomics.store(control, 0, State.REQUESTED);
  vi.advanceTimersByTime(SYNC_LOAD_POLL_INTERVAL_MS * 4);
  Atomics.store(control, 0, State.IDLE);
  vi.advanceTimersByTime(SLOW_LOAD_THRESHOLD_MS * 2);
  expect(states).toEqual([]);

  // Multi-block slow read with a single-poll gap between blocks crosses threshold once without resetting.
  Atomics.store(control, 0, State.REQUESTED);
  vi.advanceTimersByTime(SYNC_LOAD_POLL_INTERVAL_MS * 10);
  Atomics.store(control, 0, State.IDLE);
  vi.advanceTimersByTime(SYNC_LOAD_POLL_INTERVAL_MS);
  Atomics.store(control, 0, State.REQUESTED);
  vi.advanceTimersByTime(SLOW_LOAD_THRESHOLD_MS - SYNC_LOAD_POLL_INTERVAL_MS * 10);
  expect(states).toEqual(["LOADING"]);

  // Finishing all blocks releases after grace polls + hide debounce.
  Atomics.store(control, 0, State.IDLE);
  vi.advanceTimersByTime(SYNC_LOAD_POLL_INTERVAL_MS * SYNC_LOAD_IDLE_GRACE_POLLS + SLOW_LOAD_HIDE_DELAY_MS);
  expect(states).toEqual(["LOADING", "IDLE"]);

  // Closing the sync buffer removes it from tracking and stops polling.
  Atomics.store(control, 0, State.REQUESTED);
  vi.advanceTimersByTime(SLOW_LOAD_THRESHOLD_MS + SYNC_LOAD_POLL_INTERVAL_MS);
  expect(states).toEqual(["LOADING", "IDLE", "LOADING"]);
  closeSyncBuffer(buffer);
  vi.advanceTimersByTime(SYNC_LOAD_POLL_INTERVAL_MS);
  expect(monitor.trackedCount).toBe(0);
  vi.advanceTimersByTime(SLOW_LOAD_HIDE_DELAY_MS);
  expect(states).toEqual(["LOADING", "IDLE", "LOADING", "IDLE"]);
  monitor.dispose();
});

it("suppresses sync-channel LOADING during outage and avoids post-recovery flash in ContentSessionClient", async () => {
  vi.useFakeTimers();
  class LocalWorker extends EventTarget {
    service?: ContentSessionService;
    postMessage(boot: WorkerBootV1) {this.service = new ContentSessionService(boot);}
    terminate() {this.service?.close();}
  }
  const releaseFetches: Array<() => void> = [];
  vi.stubGlobal("Worker", LocalWorker);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    await new Promise<void>(resolve => releaseFetches.push(resolve));
    const response = new Response(new Uint8Array(B).fill(0x5a), {
      status: 206,
      headers: {ETag: "\"etag-sync-slow\"", "Content-Length": String(B), "Content-Range": `bytes 0-${B - 1}/${2 * B}`},
    });
    Object.defineProperty(response, "url", {value: url});
    return response;
  }));

  const timeline: string[] = [];
  const session = new ContentSessionClient(
    new Worker("unused"),
    {storageOrigin: "https://example.test", allowedOrigins: ["https://example.test"]},
    undefined,
    {
      onLoading: state => timeline.push(`LOAD:${state}`),
      onNetwork: state => timeline.push(`NET:${state}`),
      fetchPolicy: {smallFileThresholdBytes: B, networkWindowBytes: B},
    },
  );
  const src = (name: string) => ({
    identity: {kind: "INDEX_ENTRY" as const, projectDigest: "c".repeat(64), logicalPath: name},
    sizeBytes: 2 * B,
    url: `https://example.test/${name}`,
    purpose: "GAME" as const,
    transport: "RANGE_REQUIRED" as const,
    etagPolicy: "PIN_STRONG" as const,
    contentLengthPolicy: "EXACT_IF_PRESENT" as const,
  });
  const syncPolicy = {
    mode: "RANGE" as const, bridge: "SYNC_WORKER" as const, result: "READER" as const,
    maxFileBytes: 2 * B, workspace: "NONE" as const, writes: "DENY" as const, contentLengthPolicy: "EXACT_IF_PRESENT" as const,
  };
  try {
    const syncReader = await session.open(src("sync.bin"), syncPolicy);
    const asyncReader = await session.open(src("prefetch.bin"), {...syncPolicy, bridge: "ASYNC"});

    // 1. Background async channel group read must NOT trigger foreground LOADING even when slow.
    const asyncGroup = await session.createAsyncChannelGroup([asyncReader.id]);
    const asyncAddress = {sessionId: asyncGroup.sessionId, channelId: asyncGroup.channelId, epoch: asyncGroup.epoch};
    asyncGroup.port.postMessage({...base(asyncAddress, 1), type: "READ", fileId: asyncReader.id, offset: 0, length: B, timeoutMs: 15000});
    await vi.advanceTimersByTimeAsync(SLOW_LOAD_THRESHOLD_MS * 2);
    expect(releaseFetches).toHaveLength(1);
    expect(timeline).toEqual([]);
    releaseFetches.shift()!();
    await vi.advanceTimersByTimeAsync(SLOW_LOAD_HIDE_DELAY_MS);
    expect(timeline).toEqual([]);
    asyncGroup.port.close();

    // 2. Slow foreground sync channel read emits LOADING past threshold and clears to IDLE when done.
    const syncGroup = await session.createSyncChannelGroup([syncReader.id]);
    const syncAddress = {sessionId: syncGroup.sessionId, channelId: syncGroup.channelId, epoch: syncGroup.epoch};
    const control = controls(syncGroup.buffer);
    Atomics.store(control, 2, 1);
    Atomics.store(control, 7, B);
    Atomics.store(control, 0, State.REQUESTED);
    syncGroup.port.postMessage({...base(syncAddress, 1), type: "READ", fileId: syncReader.id, offset: 0, length: B, timeoutMs: 15000});
    await vi.advanceTimersByTimeAsync(SLOW_LOAD_THRESHOLD_MS + SYNC_LOAD_POLL_INTERVAL_MS);
    expect(timeline).toEqual(["LOAD:LOADING"]);

    releaseFetches.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(Atomics.load(control, 0)).toBe(State.OK);
    Atomics.store(control, 0, State.IDLE);
    syncGroup.port.postMessage({...base(syncAddress, 0), type: "SLOT_FREE", completedRequestId: 1});
    await vi.advanceTimersByTimeAsync(SYNC_LOAD_POLL_INTERVAL_MS * SYNC_LOAD_IDLE_GRACE_POLLS + SLOW_LOAD_HIDE_DELAY_MS);
    expect(timeline).toEqual(["LOAD:LOADING", "LOAD:IDLE"]);

    // 3. Outage diagnostic suppresses sync-channel LOADING, and recovery with completed slot never flashes LOADING.
    timeline.length = 0;
    const objectKey = syncGroup.files[0].objectKey;
    const emitDiagnostic = (codeNumber: number) => (session as unknown as {event(message: object): void}).event({
      type: "DIAGNOSTIC", operation: "READ", codeNumber, objectKey, counts: {}, sessionId: session.sessionId,
    });
    Atomics.store(control, 0, State.REQUESTED);
    await vi.advanceTimersByTimeAsync(SYNC_LOAD_POLL_INTERVAL_MS);
    emitDiagnostic(errorNumbers.NETWORK_FAILED);
    await vi.advanceTimersByTimeAsync(SLOW_LOAD_THRESHOLD_MS * 2);
    expect(timeline).toEqual(["NET:WAITING"]);
    Atomics.store(control, 0, State.OK);
    emitDiagnostic(0);
    await vi.advanceTimersByTimeAsync(SLOW_LOAD_THRESHOLD_MS * 2);
    expect(timeline).toEqual(["NET:WAITING", "NET:RESTORED"]);
    syncGroup.port.close();
  } finally {
    vi.useRealTimers();
    await session.close();
  }
});
