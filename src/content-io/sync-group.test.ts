// @vitest-environment node
import {afterEach, expect, it, vi} from "vitest";
import type {WorkerBootV1} from "../../contracts/content-io/v1/content-io.js";
import {ContentSessionClient} from "./client.js";
import {ContentSessionService} from "./service.js";
import {controls, controlBytes, State} from "./bridge/blocking.js";
import {base} from "./bridge/protocol.js";
import {BLOCK_BYTES as B} from "./source.js";

afterEach(() => {vi.unstubAllGlobals();});

function setupSession(diagnostics = vi.fn()) {
  class LocalWorker extends EventTarget {
    service?: ContentSessionService;
    postMessage(boot: WorkerBootV1) {this.service = new ContentSessionService(boot);}
    terminate() {this.service?.close();}
  }
  vi.stubGlobal("Worker", LocalWorker);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const fill = url.endsWith("/b") ? 0x22 : 0x11;
    const response = new Response(new Uint8Array(B).fill(fill), {status: 206,
      headers: {ETag: `"etag-${fill}"`, "Content-Length": String(B), "Content-Range": `bytes 0-${B - 1}/${2 * B}`}});
    Object.defineProperty(response, "url", {value: url}); return response;
  }));
  return new ContentSessionClient(new Worker("unused"), {storageOrigin: "https://example.test", allowedOrigins: ["https://example.test"]}, undefined,
    {onDiagnostic: diagnostics, fetchPolicy: {smallFileThresholdBytes: B, networkWindowBytes: B}});
}

function source(name: string) {
  return {identity: {kind: "INDEX_ENTRY" as const, projectDigest: "a".repeat(64), logicalPath: name},
    sizeBytes: 2 * B, url: `https://example.test/${name}`, purpose: "GAME" as const, transport: "RANGE_REQUIRED" as const,
    etagPolicy: "PIN_STRONG" as const, contentLengthPolicy: "EXACT_IF_PRESENT" as const};
}

const syncPolicy = {mode: "RANGE" as const, bridge: "SYNC_WORKER" as const, result: "READER" as const,
  maxFileBytes: 2 * B, workspace: "NONE" as const, writes: "DENY" as const, contentLengthPolicy: "EXACT_IF_PRESENT" as const};

it("opens a multi-file SYNC_WORKER channel group via ContentSessionClient and ContentSessionService", async () => {
  const diagnostics = vi.fn();
  const session = setupSession(diagnostics);
  try {
    const readerA = await session.open(source("a"), syncPolicy);
    const readerB = await session.open(source("b"), syncPolicy);
    const group = await session.createSyncChannelGroup([readerA.id, readerB.id]);
    expect(group.files.map(file => file.fileId)).toEqual([readerA.id, readerB.id]);
    const address = {sessionId: group.sessionId, channelId: group.channelId, epoch: group.epoch};
    const control = controls(group.buffer);
    const request = async (id: number, fileId: string) => {
      Atomics.store(control, 2, id); Atomics.store(control, 7, B); Atomics.store(control, 0, State.REQUESTED);
      group.port.postMessage({...base(address, id), type: "READ", fileId, offset: 0, length: B, timeoutMs: 15000});
      await vi.waitFor(() => expect(Atomics.load(control, 0)).not.toBe(State.REQUESTED));
      const state = Atomics.load(control, 0);
      const first = new Uint8Array(group.buffer, controlBytes, 1)[0];
      Atomics.store(control, 0, State.IDLE);
      group.port.postMessage({...base(address, 0), type: "SLOT_FREE", completedRequestId: id});
      return {state, first};
    };
    expect(await request(1, readerA.id)).toEqual({state: State.OK, first: 0x11});
    expect(await request(2, readerB.id)).toEqual({state: State.OK, first: 0x22});
    await readerA.close();
    expect(await request(3, readerB.id)).toEqual({state: State.OK, first: 0x22});
    expect((await request(4, readerA.id)).state).toBe(State.CLOSED);
    group.port.close();
    await readerB.close();
    await session.close();
    const final = diagnostics.mock.calls.at(-1)?.[0];
    expect(final?.counts).toMatchObject({channels: 0, syncBufferBytes: 0, leases: 0});
  } finally {await session.close();}
});

it("rejects empty, duplicate, or non-SYNC_WORKER file lists in createSyncChannelGroup", async () => {
  const session = setupSession();
  try {
    const syncReader = await session.open(source("a"), syncPolicy);
    const asyncReader = await session.open(source("b"), {...syncPolicy, bridge: "ASYNC"});
    await expect(session.createSyncChannelGroup([])).rejects.toMatchObject({code: "CONTENT_IO_SOURCE_INVALID"});
    await expect(session.createSyncChannelGroup([syncReader.id, syncReader.id])).rejects.toMatchObject({code: "CONTENT_IO_SOURCE_INVALID"});
    await expect(session.createSyncChannelGroup([syncReader.id, asyncReader.id])).rejects.toMatchObject({code: "CONTENT_IO_SOURCE_INVALID"});
  } finally {await session.close();}
});
