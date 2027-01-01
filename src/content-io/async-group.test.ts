// @vitest-environment node
import {afterEach, expect, it, vi} from "vitest";
import type {ContentMessageV1, WorkerBootV1} from "../../contracts/content-io/v1/content-io.js";
import type {ContentDiagnostic} from "./session-diagnostics.js";
import {ContentSessionClient} from "./client.js";
import {ContentSessionService} from "./service.js";
import {createAsyncGroupContentReader, createSyncGroupContentReader} from "./sync-client.js";
import {createSyncBuffer} from "./bridge/blocking.js";
import {base} from "./bridge/protocol.js";
import {errorNumbers} from "./errors.js";
import {readSyncMetrics} from "./sync-metrics.js";
import {BLOCK_BYTES as B} from "./source.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function blockPattern(seed: number, blockIndex: number, length = B): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) {bytes[i] = (seed + blockIndex * 31 + i) & 0xff;}
  return bytes;
}

function setupSession(options: {
  diagnostics?: (diagnostic: ContentDiagnostic) => void;
  fetchHandler?: (url: string, start: number, end: number) => Promise<Response> | Response;
  sizeBytes?: number;
} = {}) {
  let service: ContentSessionService | undefined;
  class LocalWorker extends EventTarget {
    postMessage(boot: WorkerBootV1) {service = new ContentSessionService(boot);}
    terminate() {service?.close();}
  }
  const sizeBytes = options.sizeBytes ?? 3 * B;
  vi.stubGlobal("Worker", LocalWorker);
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const range = new Headers(init?.headers).get("Range");
    const match = range ? /^bytes=(\d+)-(\d+)$/u.exec(range) : null;
    const start = match ? Number(match[1]) : 0;
    const end = match ? Number(match[2]) : sizeBytes - 1;
    if (options.fetchHandler) {return await options.fetchHandler(url, start, end);}
    const seed = url.endsWith("/b") ? 0x40 : url.endsWith("/c") ? 0x80 : 0x10;
    const body = new Uint8Array(end - start + 1);
    for (let pos = start; pos <= end;) {
      const idx = Math.floor(pos / B), within = pos % B;
      const chunk = Math.min(B - within, end - pos + 1);
      body.set(blockPattern(seed, idx).subarray(within, within + chunk), pos - start);
      pos += chunk;
    }
    const response = new Response(body, {
      status: match ? 206 : 200,
      headers: {
        ETag: `"etag-${seed}"`,
        "Content-Length": String(body.byteLength),
        ...(match ? {"Content-Range": `bytes ${start}-${end}/${sizeBytes}`} : {}),
      },
    });
    Object.defineProperty(response, "url", {value: url});
    return response;
  });
  vi.stubGlobal("fetch", fetchMock);
  const session = new ContentSessionClient(
    new Worker("unused"),
    {storageOrigin: "https://example.test", allowedOrigins: ["https://example.test"]},
    undefined,
    {onDiagnostic: options.diagnostics, fetchPolicy: {smallFileThresholdBytes: 0, networkWindowBytes: B}},
  );
  return {session, fetchMock, getService: () => service!};
}

function source(name: string, sizeBytes = 3 * B) {
  return {
    identity: {kind: "INDEX_ENTRY" as const, projectDigest: "a".repeat(64), logicalPath: name},
    sizeBytes,
    url: `https://example.test/${name}`,
    purpose: "GAME" as const,
    transport: "RANGE_REQUIRED" as const,
    etagPolicy: "PIN_STRONG" as const,
    contentLengthPolicy: "EXACT_IF_PRESENT" as const,
  };
}

const syncPolicy = (maxFileBytes = 8 * B) => ({
  mode: "RANGE" as const,
  bridge: "SYNC_WORKER" as const,
  result: "READER" as const,
  maxFileBytes,
  workspace: "NONE" as const,
  writes: "DENY" as const,
  contentLengthPolicy: "EXACT_IF_PRESENT" as const,
});

it("streams unaligned multi-block reads and prefetches shared BlockPool blocks via createAsyncChannelGroup + createAsyncGroupContentReader", async () => {
  const diagnostics = vi.fn();
  const {session, fetchMock, getService} = setupSession({diagnostics});
  try {
    const syncA = await session.open(source("a"), syncPolicy());
    const syncB = await session.open(source("b"), syncPolicy());
    const asyncC = await session.open(source("c"), {...syncPolicy(), bridge: "ASYNC"});

    const asyncGroup = await session.createAsyncChannelGroup([syncA.id, syncB.id, asyncC.id]);
    expect(asyncGroup.files.map(file => file.fileId)).toEqual([syncA.id, syncB.id, asyncC.id]);

    const asyncReader = createAsyncGroupContentReader({...asyncGroup, maxConcurrency: 4});
    const dest = new Uint8Array(B + 500);
    const readCount = await asyncReader.readInto(syncA.id, 100, dest);
    expect(readCount).toBe(B + 500);

    const expected = new Uint8Array(B + 500);
    expected.set(blockPattern(0x10, 0).subarray(100), 0);
    expected.set(blockPattern(0x10, 1).subarray(0, 600), B - 100);
    expect(dest).toEqual(expected);
    await vi.waitFor(() => expect(getService().stats.outputBytes).toBe(0));

    const warmedBlocks: number[] = [];
    const prefetched = await asyncReader.prefetch(syncB.id, 0, 2 * B, {
      onBlock: (blockIndex, bytes) => {
        warmedBlocks.push(blockIndex);
        expect(bytes).toEqual(blockPattern(0x40, blockIndex));
      },
    });
    expect(prefetched).toBe(2 * B);
    expect(warmedBlocks.sort((a, b) => a - b)).toEqual([0, 1]);

    const fetchesAfterPrefetch = fetchMock.mock.calls.length;
    const warmCheck = new Uint8Array(128);
    expect(await asyncReader.readInto(syncB.id, B + 32, warmCheck)).toBe(128);
    expect(warmCheck).toEqual(blockPattern(0x40, 1).subarray(32, 160));
    expect(fetchMock.mock.calls.length).toBe(fetchesAfterPrefetch);
    expect(asyncReader.stats.memoryHitBytes).toBeGreaterThanOrEqual(128);
    await vi.waitFor(() => expect(getService().stats.outputBytes).toBe(0));

    // Closing one file revokes only that file on the async group; sibling files remain readable
    await syncA.close();
    const cBuf = new Uint8Array(64);
    expect(await asyncReader.readInto(asyncC.id, 0, cBuf)).toBe(64);
    expect(cBuf).toEqual(blockPattern(0x80, 0).subarray(0, 64));
    // FILE_REVOKED for syncA preceded READ_OK for asyncC on the FIFO consumer port
    await expect(asyncReader.readInto(syncA.id, 0, new Uint8Array(16))).rejects.toMatchObject({code: "CONTENT_IO_ABORTED"});

    asyncReader.close();
    expect(asyncReader.stats.closed).toBe(true);
    await vi.waitFor(() => expect(getService().stats.channels).toBe(0));

    await syncB.close();
    await asyncC.close();
    await session.close();
    const final = diagnostics.mock.calls.at(-1)?.[0];
    expect(final?.counts).toMatchObject({channels: 0, syncBufferBytes: 0, leases: 0});
  } finally {await session.close();}
});

it("rejects empty, duplicate, unknown, or EAGER files in createAsyncChannelGroup", async () => {
  const {session} = setupSession();
  try {
    const syncReader = await session.open(source("a"), syncPolicy());
    const eagerReader = await session.open(
      {...source("eager", 64), purpose: "CORE_ASSET", transport: "WHOLE_ALLOWED", etagPolicy: "NONE_FULL_SHA256", identity: {kind: "FILE_SHA256", sha256: "b".repeat(64)}},
      {mode: "EAGER", bridge: "NONE", result: "BYTES", maxFileBytes: 1024, workspace: "NONE", writes: "DENY", contentLengthPolicy: "EXACT_IF_PRESENT"},
    );
    await expect(session.createAsyncChannelGroup([])).rejects.toMatchObject({code: "CONTENT_IO_SOURCE_INVALID"});
    await expect(session.createAsyncChannelGroup([syncReader.id, syncReader.id])).rejects.toMatchObject({code: "CONTENT_IO_SOURCE_INVALID"});
    await expect(session.createAsyncChannelGroup([crypto.randomUUID()])).rejects.toMatchObject({code: "CONTENT_IO_SOURCE_INVALID"});
    await expect(session.createAsyncChannelGroup([syncReader.id, eagerReader.id])).rejects.toMatchObject({code: "CONTENT_IO_SOURCE_INVALID"});
  } finally {await session.close();}
});

it("enforces the 8-channel cap, evicts idle main-thread channels, and reclaims slots when direct async channels close", async () => {
  const {session, getService} = setupSession();
  try {
    const reader = await session.open(source("a"), syncPolicy());
    // Open 1 main-thread channel via RangeReader.readInto (1 total)
    expect(await reader.readInto(0, new Uint8Array(16))).toBe(16);
    expect(getService().stats.channels).toBe(1);

    // Open 7 direct async channels (8 total)
    const readers: ReturnType<typeof createAsyncGroupContentReader>[] = [];
    for (let i = 0; i < 7; i++) {
      readers.push(createAsyncGroupContentReader(await session.createAsyncChannelGroup([reader.id])));
    }
    expect(getService().stats.channels).toBe(8);

    // Opening an 8th direct async channel evicts the idle main-thread channel cleanly
    readers.push(createAsyncGroupContentReader(await session.createAsyncChannelGroup([reader.id])));
    expect(getService().stats.channels).toBe(8);

    // Now all 8 channels are direct async; 9th waits until one closes, then succeeds promptly
    const ninthPromise = session.createAsyncChannelGroup([reader.id]);
    readers.shift()!.close();
    const ninth = createAsyncGroupContentReader(await ninthPromise);
    readers.push(ninth);
    expect(getService().stats.channels).toBe(8);

    for (const active of readers) {active.close();}
    await vi.waitFor(() => expect(getService().stats.channels).toBe(0));
  } finally {await session.close();}
});

it("bounds concurrency, deduplicates overlapping block fetches, and isolates per-caller AbortSignal cancellation", async () => {
  let inflight = 0;
  let peakInflight = 0;
  const gates = new Map<number, () => void>();
  const {session, fetchMock, getService} = setupSession({
    sizeBytes: 6 * B,
    fetchHandler: async (url, start, end) => {
      const idx = Math.floor(start / B);
      inflight++;
      peakInflight = Math.max(peakInflight, inflight);
      await new Promise<void>(resolve => {gates.set(idx, resolve);});
      inflight--;
      const body = blockPattern(0x33, idx).subarray(0, end - start + 1);
      const response = new Response(body, {
        status: 206,
        headers: {ETag: '"etag-33"', "Content-Length": String(body.byteLength), "Content-Range": `bytes ${start}-${end}/${6 * B}`},
      });
      Object.defineProperty(response, "url", {value: url});
      return response;
    },
  });
  try {
    const reader = await session.open(source("a", 6 * B), syncPolicy(6 * B));
    const group = await session.createAsyncChannelGroup([reader.id]);
    const asyncReader = createAsyncGroupContentReader({...group, maxConcurrency: 2});

    const prefetchAbort = new AbortController();
    const prefetchPromise = asyncReader.prefetch(reader.id, 0, 4 * B, prefetchAbort.signal);
    const dest = new Uint8Array(64);
    const readPromise = asyncReader.readInto(reader.id, 0, dest);

    await vi.waitFor(() => expect(gates.has(0)).toBe(true));
    await vi.waitFor(() => expect(gates.has(1)).toBe(true));
    expect(peakInflight).toBeLessThanOrEqual(2);
    // Block 0 requested once despite overlapping prefetch + readInto
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Abort ONLY prefetch; readInto sharing block 0 must still succeed!
    prefetchAbort.abort();
    await expect(prefetchPromise).rejects.toMatchObject({code: "CONTENT_IO_ABORTED"});

    gates.get(0)?.();
    gates.get(1)?.();
    expect(await readPromise).toBe(64);
    expect(dest).toEqual(blockPattern(0x33, 0).subarray(0, 64));
    await vi.waitFor(() => expect(getService().stats.outputBytes).toBe(0));

    asyncReader.close();
  } finally {
    for (const release of gates.values()) {release();}
    await session.close();
  }
});

it("retries transient NETWORK_FAILED non-blockingly and terminates immediately on CHANNEL_CLOSED", async () => {
  vi.useFakeTimers();
  const channel = new MessageChannel();
  const sessionId = crypto.randomUUID(), channelId = crypto.randomUUID(), fileId = crypto.randomUUID();
  const address = {sessionId, channelId, epoch: 1};
  const payload = blockPattern(0x55, 0);
  let attempts = 0;
  let acks = 0;
  channel.port2.onmessage = ({data}: MessageEvent<ContentMessageV1>) => {
    if (data.type === "READ") {
      attempts++;
      if (attempts === 1) {
        channel.port2.postMessage({...base(address, data.requestId), type: "READ_ERROR", codeNumber: errorNumbers.NETWORK_FAILED, scope: "REQUEST"});
        return;
      }
      if (attempts === 2) {
        const copy = payload.slice();
        channel.port2.postMessage({...base(address, data.requestId), type: "READ_OK", fileId, offset: 0, length: B, bytes: copy.buffer, origin: "NETWORK"}, [copy.buffer]);
        return;
      }
      // Attempt 3+: simulate server closing the channel while a read is pending
      channel.port2.postMessage({...base(address, 0), type: "CHANNEL_CLOSED", codeNumber: errorNumbers.TIMEOUT});
    } else if (data.type === "READ_ACK") {
      acks++;
    }
  };
  channel.port2.start();

  const asyncReader = createAsyncGroupContentReader({
    files: [{fileId, objectKey: "c".repeat(64), sizeBytes: B}],
    port: channel.port1,
    sessionId,
    channelId,
    epoch: 1,
  });
  try {
    const out = new Uint8Array(32);
    const pending = asyncReader.readInto(fileId, 0, out);
    await vi.waitFor(() => expect(attempts).toBe(1));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toBe(32);
    expect(out).toEqual(payload.subarray(0, 32));
    await vi.waitFor(() => expect(acks).toBe(1));

    const closedRead = asyncReader.readInto(fileId, 0, new Uint8Array(16));
    await expect(closedRead).rejects.toMatchObject({code: "CONTENT_IO_TIMEOUT"});
    expect(asyncReader.stats.closed).toBe(true);
  } finally {
    asyncReader.close();
    channel.port2.close();
  }
});

it("wakes immediately with OBJECT_REVOKED error during retry backoff", async () => {
  vi.useFakeTimers();
  const channel = new MessageChannel();
  const sessionId = crypto.randomUUID(), channelId = crypto.randomUUID(), fileId = crypto.randomUUID();
  const objectKey = "e".repeat(64);
  const address = {sessionId, channelId, epoch: 1};
  let sawRead = false;
  channel.port2.onmessage = ({data}: MessageEvent<ContentMessageV1>) => {
    if (data.type === "READ") {
      sawRead = true;
      channel.port2.postMessage({...base(address, data.requestId), type: "READ_ERROR", codeNumber: errorNumbers.NETWORK_FAILED, scope: "REQUEST"});
    }
  };
  channel.port2.start();
  const asyncReader = createAsyncGroupContentReader({
    files: [{fileId, objectKey, sizeBytes: B}],
    port: channel.port1,
    sessionId,
    channelId,
    epoch: 1,
  });
  try {
    const pending = asyncReader.readInto(fileId, 0, new Uint8Array(16));
    await vi.waitFor(() => expect(sawRead).toBe(true));
    // Revoke while sleeping in 1000ms retry backoff; must wake immediately without advancing timers
    channel.port2.postMessage({...base(address, 0), type: "OBJECT_REVOKED", objectKey, codeNumber: errorNumbers.IDENTITY_CHANGED});
    await expect(pending).rejects.toMatchObject({code: "CONTENT_IO_IDENTITY_CHANGED"});
  } finally {
    asyncReader.close();
    channel.port2.close();
  }
});

it("warms sync reader L1 via warmBlock with zero Atomics.wait reads, LRU eviction, metrics, and validation", () => {
  const channel = new MessageChannel();
  const postSpy = vi.spyOn(channel.port1, "postMessage");
  const sessionId = crypto.randomUUID(), channelId = crypto.randomUUID(), fileId = crypto.randomUUID();
  const buffer = createSyncBuffer(1);
  const reader = createSyncGroupContentReader({
    files: [{fileId, objectKey: "d".repeat(64), sizeBytes: 2 * B + 1024}],
    port: channel.port1,
    buffer,
    sessionId,
    channelId,
    epoch: 1,
    l1BudgetBytes: 2 * B,
  });
  try {
    const block0 = blockPattern(0x71, 0);
    expect(reader.warmBlock(fileId, 0, block0)).toBe(true);
    // Defensive copy: mutating caller array must not affect L1
    block0.fill(0);
    expect(reader.stats.lruBytes).toBe(B);
    expect(readSyncMetrics(new Int32Array(buffer, 0, 16))).toMatchObject({cacheBytesL1: B, peakCacheBytesL1: B});

    const out = new Uint8Array(64);
    expect(reader.tryReadInto(fileId, 16, out)).toBe(64);
    expect(out).toEqual(blockPattern(0x71, 0).subarray(16, 80));
    expect(postSpy).not.toHaveBeenCalled();

    // Fill L1 to 2*B then warm tail block (1024 bytes) -> evicts oldest block 0 to stay <= 2*B
    expect(reader.warmBlock(fileId, 1, blockPattern(0x71, 1))).toBe(true);
    expect(reader.stats.lruBytes).toBe(2 * B);
    expect(reader.warmBlock(fileId, 2, blockPattern(0x71, 2, 1024))).toBe(true);
    expect(reader.stats.lruBytes).toBe(B + 1024);
    expect(reader.tryReadInto(fileId, 0, new Uint8Array(8))).toBeNull();
    expect(reader.tryReadInto(fileId, 2 * B, new Uint8Array(16))).toBe(16);

    // Validation errors
    expect(() => reader.warmBlock(crypto.randomUUID(), 0, blockPattern(0x71, 0))).toThrow("CONTENT_IO_SOURCE_INVALID");
    expect(() => reader.warmBlock(fileId, 3, blockPattern(0x71, 0))).toThrow("CONTENT_IO_BOUNDS");
    expect(() => reader.warmBlock(fileId, 2, new Uint8Array(512))).toThrow("CONTENT_IO_LENGTH_MISMATCH");

    // Zero L1 budget returns false without throwing
    const zeroChannel = new MessageChannel();
    const zeroReader = createSyncGroupContentReader({
      files: [{fileId, objectKey: "d".repeat(64), sizeBytes: B}],
      port: zeroChannel.port1,
      buffer: createSyncBuffer(1),
      sessionId,
      channelId,
      epoch: 1,
      l1BudgetBytes: 0,
    });
    expect(zeroReader.warmBlock(fileId, 0, blockPattern(0x71, 0))).toBe(false);
    expect(zeroReader.stats.lruBytes).toBe(0);
    zeroReader.close();
    zeroChannel.port2.close();
  } finally {
    reader.close();
    channel.port2.close();
  }
});

it("pairs async prefetch with syncReader.warmBlock so subsequent sync tryReadInto hits L1 with zero RPCs", async () => {
  const {session, fetchMock} = setupSession();
  try {
    const file = await session.open(source("a"), syncPolicy());
    const syncGroup = await session.createSyncChannelGroup([file.id]);
    const asyncGroup = await session.createAsyncChannelGroup([file.id]);
    const syncPortSpy = vi.spyOn(syncGroup.port, "postMessage");
    const syncReader = createSyncGroupContentReader(syncGroup);
    const asyncReader = createAsyncGroupContentReader(asyncGroup);
    try {
      await asyncReader.prefetch(file.id, 0, 2 * B, {
        onBlock: (blockIndex, bytes) => {syncReader.warmBlock(file.id, blockIndex, bytes);},
      });
      const fetchesAfterWarm = fetchMock.mock.calls.length;
      const out = new Uint8Array(B + 128);
      expect(syncReader.tryReadInto(file.id, 64, out)).toBe(B + 128);
      const expected = new Uint8Array(B + 128);
      expected.set(blockPattern(0x10, 0).subarray(64), 0);
      expected.set(blockPattern(0x10, 1).subarray(0, 192), B - 64);
      expect(out).toEqual(expected);
      expect(syncPortSpy).not.toHaveBeenCalled();
      expect(fetchMock.mock.calls.length).toBe(fetchesAfterWarm);
    } finally {
      asyncReader.close();
      syncReader.close();
    }
  } finally {await session.close();}
});
