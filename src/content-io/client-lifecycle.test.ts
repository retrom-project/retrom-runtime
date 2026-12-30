// @vitest-environment node
import {createHash} from "node:crypto";
import {expect, it, vi} from "vitest";
import type {WorkerBootV1} from "../../contracts/content-io/v1/content-io.js";
import {ContentSessionClient} from "./client.js";
import {ContentSessionService} from "./service.js";
import {SerialGate} from "./gate.js";
import {ContentIOError} from "./errors.js";
import {BLOCK_BYTES as B} from "./source.js";
import {eagerPolicy, rangePolicy} from "../provider/content-policies.js";

class LocalWorker extends EventTarget {
  service?: ContentSessionService;
  postMessage(boot: WorkerBootV1) {this.service = new ContentSessionService(boot);}
  terminate() {this.service?.close();}
}

async function openIndexedReaders(session: ContentSessionClient, count: number, prefix: string, digestChar: string) {
  const policy = rangePolicy("ASYNC", B);
  const readers = [];
  for (let i = 0; i < count; i++) {
    readers.push(await session.open({
      identity: {kind: "INDEX_ENTRY", projectDigest: digestChar.repeat(64), logicalPath: `game/${prefix}_${i}.bin`},
      sizeBytes: 1024,
      url: `https://example.test/files/${prefix}_${i}.bin`,
      purpose: "GAME",
      transport: "RANGE_REQUIRED",
      etagPolicy: "PIN_STRONG",
      contentLengthPolicy: "EXACT_IF_PRESENT",
    }, policy));
  }
  return readers;
}

it("[X-22] UNIT/sync-gate-failure releases the request deadline when acquiring the channel gate fails", async () => {
  class QuietWorker extends EventTarget {postMessage() {} terminate() {}}
  vi.useFakeTimers(); vi.stubGlobal("Worker", QuietWorker);
  const session = new ContentSessionClient(new Worker("unused"), {storageOrigin: "https://example.test", allowedOrigins: ["https://example.test"]});
  void session.ready.catch(() => {});
  try {
    const baseline = vi.getTimerCount();
    vi.spyOn(SerialGate.prototype, "acquire").mockRejectedValueOnce(new ContentIOError("ABORTED"));
    await expect(session.createSyncChannel("unused")).rejects.toThrow("ABORTED");
    expect(vi.getTimerCount()).toBe(baseline);
  } finally {session.fail(new ContentIOError("ABORTED")); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();}
});

it("keeps EAGER core assets out of RANGE channel groups so concurrent RANGE reads succeed", async () => {
  const eagerBytes = new Uint8Array(64).fill(0x5a);
  const eagerSha = createHash("sha256").update(eagerBytes).digest("hex");
  const rangeBytes = new Uint8Array(B).fill(0x33);
  vi.stubGlobal("Worker", LocalWorker);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/soundfont.sf2")) {
      const response = new Response(eagerBytes, {status: 200, headers: {"Content-Length": String(eagerBytes.byteLength)}});
      Object.defineProperty(response, "url", {value: url});
      return response;
    }
    const response = new Response(rangeBytes, {
      status: 206,
      headers: {ETag: '"etag-range"', "Content-Length": String(B), "Content-Range": `bytes 0-${B - 1}/${2 * B}`},
    });
    Object.defineProperty(response, "url", {value: url});
    return response;
  }));

  const onFailure = vi.fn();
  const session = new ContentSessionClient(
    new Worker("unused"),
    {storageOrigin: "https://example.test", allowedOrigins: ["https://example.test"]},
    onFailure,
    {fetchPolicy: {smallFileThresholdBytes: B, networkWindowBytes: B}},
  );
  try {
    const eagerReader = await session.open({
      identity: {kind: "FILE_SHA256", sha256: eagerSha},
      sizeBytes: eagerBytes.byteLength,
      url: "https://example.test/soundfont.sf2",
      purpose: "CORE_ASSET",
      transport: "WHOLE_ALLOWED",
      etagPolicy: "NONE_FULL_SHA256",
      contentLengthPolicy: "EXACT_IF_PRESENT",
    }, eagerPolicy(1024 * 1024));

    const rangeReader = await session.open({
      identity: {kind: "INDEX_ENTRY", projectDigest: "a".repeat(64), logicalPath: "Data/particle.png"},
      sizeBytes: 2 * B,
      url: "https://example.test/particle.png",
      purpose: "GAME",
      transport: "RANGE_REQUIRED",
      etagPolicy: "PIN_STRONG",
      contentLengthPolicy: "EXACT_IF_PRESENT",
    }, rangePolicy("ASYNC", 2 * B));

    // Concurrent RANGE read must open a clean NEW_CHANNEL without including eagerReader
    const out = new Uint8Array(16);
    const [readCount, materialized] = await Promise.all([
      rangeReader.readInto(0, out),
      session.materialize(eagerReader.id, {kind: "BYTES", maxBytes: 1024 * 1024}),
    ]);
    expect(readCount).toBe(16);
    expect(out).toEqual(new Uint8Array(16).fill(0x33));
    expect(materialized.kind).toBe("BYTES");
    if (materialized.kind === "BYTES") {expect(materialized.bytes).toEqual(eagerBytes);}
    expect(onFailure).not.toHaveBeenCalled();

    // Direct RANGE read on an EAGER handle must fail cleanly with SOURCE_INVALID
    await expect(eagerReader.readInto(0, new Uint8Array(4))).rejects.toThrow("CONTENT_IO_SOURCE_INVALID");

    await rangeReader.close();
    await eagerReader.close();
  } finally {
    await session.close();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("closes more than 256 open readers concurrently without hitting management PortRPC capacity", async () => {
  vi.stubGlobal("Worker", LocalWorker);
  const onFailure = vi.fn();
  const session = new ContentSessionClient(
    new Worker("unused"),
    {storageOrigin: "https://example.test", allowedOrigins: ["https://example.test"]},
    onFailure,
  );
  try {
    const readers = await openIndexedReaders(session, 320, "script", "b");
    expect(session.stats.files).toBe(320);

    await Promise.all(readers.map(reader => reader.close()));

    expect(session.stats.files).toBe(0);
    expect(session.stats.managementPending).toBe(0);
    expect(onFailure).not.toHaveBeenCalled();
  } finally {
    await session.close();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("drains queued reader closes without hanging when the session fails mid-teardown", async () => {
  vi.stubGlobal("Worker", LocalWorker);
  const onFailure = vi.fn();
  const session = new ContentSessionClient(
    new Worker("unused"),
    {storageOrigin: "https://example.test", allowedOrigins: ["https://example.test"]},
    onFailure,
  );
  try {
    const readers = await openIndexedReaders(session, 80, "item", "c");

    const closing = Promise.allSettled(readers.map(reader => reader.close()));
    session.fail(new ContentIOError("INTERNAL"));
    const settled = await closing;

    expect(settled).toHaveLength(80);
    expect(session.stats.files).toBe(0);
  } finally {
    await session.close();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
