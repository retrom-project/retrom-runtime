import {describe, expect, it, vi} from "vitest";
import {maximumPakBytes, openPakRange} from "./fetch.js";
import type {AdapterContentSession} from "../provider/content-inputs.js";
import type {ContentReaderV1} from "../../contracts/content-io/v1/content-io.js";

function makePak(sizeBytes: number): Uint8Array {
  const bytes = new Uint8Array(sizeBytes);
  bytes.set([0x50, 0x41, 0x43, 0x4b, 0, 0, 0, 0], 0); // "PACK" v0
  new DataView(bytes.buffer).setUint32(sizeBytes - 4, 8, true);
  return bytes;
}

function makeReader(bytes: Uint8Array, syncHits = false): ContentReaderV1 & {reads: Array<[number, number]>; closed: boolean} {
  const reads: Array<[number, number]> = [];
  let closed = false;
  return {
    abi: "content-io-v1",
    id: "reader-pak",
    sizeBytes: bytes.byteLength,
    async *stream() {yield bytes;},
    reads,
    get closed() {return closed;},
    tryReadInto(offset, out) {
      if (!syncHits) {return null;}
      out.set(bytes.subarray(offset, offset + out.byteLength));
      return out.byteLength;
    },
    async readInto(offset, out) {
      reads.push([offset, out.byteLength]);
      out.set(bytes.subarray(offset, offset + out.byteLength));
      return out.byteLength;
    },
    async close() {closed = true;},
  };
}

function makeSession(reader: ContentReaderV1): AdapterContentSession {
  return {
    inputPolicy: () => ({
      mode: "RANGE", bridge: "ASYNC", result: "READER", maxFileBytes: maximumPakBytes,
      workspace: "NONE", writes: "DENY", contentLengthPolicy: "EXACT_IF_PRESENT",
    }),
    open: vi.fn(async () => reader),
  } as unknown as AdapterContentSession;
}

describe("OpenBOR Range PAK reader", () => {
  it("prewarms header + EOF TOC footer without reading the full PAK and supports sync/async reads", async () => {
    const pakBytes = makePak(4096);
    pakBytes[1024] = 0xab;
    const reader = makeReader(pakBytes, false);
    const pak = await openPakRange(
      {url: "https://retrom.test/game.pak", sizeBytes: pakBytes.byteLength, sha256: "a".repeat(64)},
      makeSession(reader), undefined, vi.fn(),
    );
    expect(reader.reads).toEqual([[0, 8], [4092, 4]]);
    const chunk = await pak.read(1024, 1);
    expect(Array.from(chunk)).toEqual([0xab]);
    pak.begin();
    let idleDone = false;
    const waiting = pak.idle().then(() => {idleDone = true;});
    await Promise.resolve();
    expect(idleDone).toBe(false);
    pak.end();
    await waiting;
    expect(idleDone).toBe(true);
    await pak.dispose();
    expect(reader.closed).toBe(true);
  });

  it("rejects non-PACK headers and closes the opened reader", async () => {
    const bad = new Uint8Array(64);
    const reader = makeReader(bad, false);
    await expect(openPakRange(
      {url: "https://retrom.test/bad.pak", sizeBytes: bad.byteLength, sha256: "b".repeat(64)},
      makeSession(reader), undefined, vi.fn(),
    )).rejects.toThrow("OPENBOR_CONTENT_INVALID");
    expect(reader.closed).toBe(true);
  });

  it("accepts PAK32 files up to the 2 GiB - 32 KiB ceiling and rejects ceiling + 1 before open", async () => {
    const header = new Uint8Array([0x50, 0x41, 0x43, 0x4b, 0, 0, 0, 0]);
    const footer = new Uint8Array(4);
    new DataView(footer.buffer).setUint32(0, maximumPakBytes - 4, true);
    const reads: Array<[number, number]> = [];
    const reader: ContentReaderV1 = {
      abi: "content-io-v1",
      id: "reader-large-pak",
      sizeBytes: maximumPakBytes,
      async *stream() {yield new Uint8Array(0);},
      tryReadInto: () => null,
      async readInto(offset, out) {
        reads.push([offset, out.byteLength]);
        out.set(offset === 0 ? header : footer);
        return out.byteLength;
      },
      async close() {},
    };
    const session = makeSession(reader);
    const pak = await openPakRange(
      {url: "https://retrom.test/large.pak", sizeBytes: maximumPakBytes, sha256: "c".repeat(64)},
      session, undefined, vi.fn(),
    );
    expect(pak.sizeBytes).toBe(2147450880);
    expect(reads).toEqual([[0, 8], [maximumPakBytes - 4, 4]]);
    await pak.dispose();

    const rejectedSession = makeSession(reader);
    await expect(openPakRange(
      {url: "https://retrom.test/too-large.pak", sizeBytes: maximumPakBytes + 1, sha256: "d".repeat(64)},
      rejectedSession, undefined, vi.fn(),
    )).rejects.toThrow("OPENBOR_CONTENT_INVALID");
    expect(rejectedSession.open).not.toHaveBeenCalled();
  });
});
