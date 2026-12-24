// @vitest-environment node
import {createHash} from "node:crypto";
import {afterEach, describe, expect, it, vi} from "vitest";
import type {WorkerBootV1} from "../../contracts/content-io/v1/content-io.js";
import {BlockPool, type BlockObject} from "../content-io/block-pool.js";
import {ContentSessionClient} from "../content-io/client.js";
import {RangeReader} from "../content-io/range-reader.js";
import {ContentSessionService} from "../content-io/service.js";
import {contentLimits} from "../content-io/limits.js";
import {BLOCK_BYTES as B, contentObjectKey} from "../content-io/source.js";
import {fileContentSource} from "../provider/content-inputs.js";
import {archiveFetchPolicy} from "../provider/content-policies.js";
import {LazyContentReader} from "../provider/lazy-reader.js";
import {serveContentReads} from "../provider/content-read-bridge.js";
import {preloadSources} from "../provider/preload-sources.js";
import {eka2l1Target} from "../providers/retrom-runtime/eka2l1-declaration.js";
import {eka2l1 as eka2l1Parameters} from "../providers/retrom-runtime/target-parameters.js";
import {targetEnvelope} from "../../tests/provider-fixtures.js";
import {PayloadContentReader} from "./firmware-content.js";

afterEach(() => {vi.unstubAllGlobals();});

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function makeContentReadCaller(buffer: SharedArrayBuffer, offset: number) {
  const control = new Int32Array(buffer, offset, 16);
  const payload = new Uint8Array(buffer, offset + 64, B);
  Atomics.store(control, 1, 1);
  let seq = 0;
  return async (id: number, at: number, length: number): Promise<Uint8Array> => {
    const next = ++seq;
    Atomics.store(control, 2, next);
    Atomics.store(control, 4, 0);
    Atomics.store(control, 7, length);
    Atomics.store(control, 9, id);
    Atomics.store(control, 10, at >>> 0);
    Atomics.store(control, 11, Math.floor(at / 0x100000000) >>> 0);
    Atomics.store(control, 0, 1);
    Atomics.notify(control, 0);
    await vi.waitFor(() => expect(Atomics.load(control, 0)).toBe(2), {timeout: 5000});
    expect(Atomics.load(control, 4)).toBe(length);
    const out = payload.slice(0, length);
    Atomics.store(control, 0, 0);
    Atomics.notify(control, 0);
    return out;
  };
}

describe("eka2l1 on-demand ROFS SEEKABLE_BLOB delivery", () => {
  it("declares rofs as optional WASMFS SEEKABLE_BLOB with bounded 256 KiB archiveFetchPolicy and matching PRELOAD key", async () => {
    expect(eka2l1Target.inputs.find(i => i.role === "rofs")).toMatchObject({
      role: "rofs", kind: "SEEKABLE_BLOB", cardinality: "ONE", optional: true,
    });
    expect(eka2l1Target.contentIO.rofs).toMatchObject({
      mode: "RANGE", bridge: "WASMFS", result: "READER", maxFileBytes: contentLimits.symbianFirmware,
    });
    expect(eka2l1Target.fetchPolicy).toEqual(archiveFetchPolicy);

    const envelope = targetEnvelope("eka2l1");
    const params = eka2l1Parameters(envelope, {});
    expect(params.rofs).toMatchObject({
      kind: "SEEKABLE_BLOB", rangeRequired: true, sizeBytes: 4096, url: "/runtime/content/bios/symbian_s60v3.rpkg",
    });

    const context = {storageOrigin: "https://example.test", allowedOrigins: ["https://example.test"]};
    const originEnvelope = structuredClone(envelope);
    originEnvelope.resources = originEnvelope.resources.map(res => {
      if (res.kind === "ROM_BLOB" || res.kind === "SEEKABLE_BLOB") {
        return {...res, url: `https://example.test${res.url}`};
      }
      if (res.kind === "EXTERNAL_FILE_SET") {
        return {...res, files: res.files.map(f => ({...f, url: `https://example.test${f.url}`}))};
      }
      return res;
    });
    vi.stubGlobal("location", new URL("https://example.test/"));
    const preloaded = await preloadSources(eka2l1Target, originEnvelope, {}, context, new AbortController().signal);
    const rofsPolicy = eka2l1Target.contentIO.rofs;
    if (!("bridge" in rofsPolicy)) {throw new Error("Expected managed policy");}
    const runtimeRofsSource = fileContentSource(
      {url: "https://example.test/runtime/content/bios/symbian_s60v3.rpkg", sha256: params.rofs!.sha256, sizeBytes: params.rofs!.sizeBytes},
      rofsPolicy,
      "FIRMWARE",
    );
    expect(preloaded.map(s => contentObjectKey(s, context.storageOrigin)))
      .toContain(contentObjectKey(runtimeRofsSource, context.storageOrigin));
  });

  it("fetches bounded 256 KiB ROFS Range blocks over content-read-v1 and serves repeat reads from L1 without extra HTTP calls", async () => {
    class LocalWorker extends EventTarget {
      service?: ContentSessionService;
      postMessage(boot: WorkerBootV1) {this.service = new ContentSessionService(boot);}
      terminate() {this.service?.close();}
    }
    vi.stubGlobal("Worker", LocalWorker);

    const rofsSize = 8 * B; // 2 MiB synthetic ROFS ZIP
    const rofsBytes = new Uint8Array(rofsSize);
    for (let i = 0; i < rofsSize; i += 4096) {
      rofsBytes[i] = (i / 4096) & 0xff;
      rofsBytes[i + 1] = ((i / 4096) >> 8) & 0xff;
    }
    rofsBytes.set([0x50, 0x4b, 0x03, 0x04], 0); // PK local header magic at offset 0
    rofsBytes.set([0x50, 0x4b, 0x05, 0x06], rofsSize - 22); // EOCD magic at tail
    const rofsSha = digest(rofsBytes);
    const romBytes = Uint8Array.of(0x1f, 0x8b, 0x08, 0x00, 1, 2, 3, 4);

    const requests: {range: string | null; length: number}[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const range = new Headers(init?.headers).get("Range");
      if (!range) {throw new Error("Expected bounded Range request for ROFS");}
      const match = /^bytes=(\d+)-(\d+)$/u.exec(range);
      if (!match) {throw new Error(`Invalid Range header: ${range}`);}
      const start = Number(match[1]), end = Number(match[2]);
      const slice = rofsBytes.subarray(start, end + 1);
      requests.push({range, length: slice.byteLength});
      const response = new Response(slice, {
        status: 206,
        headers: {
          ETag: `"sha256-${rofsSha}"`,
          "Content-Length": String(slice.byteLength),
          "Content-Range": `bytes ${start}-${end}/${rofsSize}`,
        },
      });
      Object.defineProperty(response, "url", {value: url});
      return response;
    }));

    const rofsPolicy = eka2l1Target.contentIO.rofs;
    if (!("bridge" in rofsPolicy)) {throw new Error("Expected managed policy");}
    const source = fileContentSource(
      {url: "https://example.test/symbian_s60v3_rofs.zip", sha256: rofsSha, sizeBytes: rofsSize},
      rofsPolicy,
      "FIRMWARE",
    );

    const session = new ContentSessionClient(
      new Worker("unused"),
      {storageOrigin: "https://example.test", allowedOrigins: ["https://example.test"]},
      undefined,
      {fetchPolicy: eka2l1Target.fetchPolicy},
    );
    await session.ready;
    const romReader = new PayloadContentReader(new Blob([romBytes]));
    const rofsReader = new LazyContentReader(session, source, rofsPolicy);
    const sab = new SharedArrayBuffer(64 + B + 64);
    const readFromBridge = makeContentReadCaller(sab, 0);
    const failures: Error[] = [];
    const disconnect = serveContentReads(sab, 0, [romReader, rofsReader], err => failures.push(err));
    try {
      // Read gzip ROM header via ID 0 (OPFS Blob -> zero network)
      const gotRom = await readFromBridge(0, 0, romBytes.byteLength);
      expect(Array.from(gotRom)).toEqual(Array.from(romBytes));
      // Read ROFS PKZIP magic (offset 0) + EOCD tail (offset rofsSize - 22) via ID 1
      const gotMagic = await readFromBridge(1, 0, 4);
      const gotEocd = await readFromBridge(1, rofsSize - 22, 22);
      expect(Array.from(gotMagic)).toEqual([0x50, 0x4b, 0x03, 0x04]);
      expect(Array.from(gotEocd.subarray(0, 4))).toEqual([0x50, 0x4b, 0x05, 0x06]);
      const afterFirstPass = requests.length;
      expect(afterFirstPass).toBeGreaterThanOrEqual(2);
      expect(afterFirstPass).toBeLessThanOrEqual(3);
      expect(requests.every(r => r.length === B)).toBe(true);
      expect(requests.reduce((sum, r) => sum + r.length, 0)).toBeLessThan(rofsSize / 2);

      // Repeat reads of head + tail must hit in-session L1 cache with zero extra HTTP requests.
      expect(Array.from(await readFromBridge(1, 0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
      expect(Array.from((await readFromBridge(1, rofsSize - 22, 22)).subarray(0, 4))).toEqual([0x50, 0x4b, 0x05, 0x06]);
      expect(requests.length).toBe(afterFirstPass);
      expect(failures).toEqual([]);
    } finally {
      disconnect();
      await Promise.allSettled([romReader.close(), rofsReader.close()]);
      await session.close();
    }
  });

  it("reuses persisted ROFS blocks across two independent runtime instances with zero network fetches on warm launch", async () => {
    const rofsSize = 8 * B;
    const rofsBytes = new Uint8Array(rofsSize);
    rofsBytes.set([0x50, 0x4b, 0x03, 0x04], 0);
    rofsBytes.set([0x50, 0x4b, 0x05, 0x06], rofsSize - 22);
    const rofsSha = digest(rofsBytes);
    const rofsPolicy = eka2l1Target.contentIO.rofs;
    if (!("bridge" in rofsPolicy)) {throw new Error("Expected managed policy");}
    const source = fileContentSource(
      {url: "https://example.test/symbian_s60v3_rofs.zip", sha256: rofsSha, sizeBytes: rofsSize},
      rofsPolicy,
      "FIRMWARE",
    );
    const key = contentObjectKey(source, "https://example.test");
    const persistedBlocks = new Map<string, Uint8Array>();
    const networkWindows: number[] = [];

    const runInstance = async () => {
      const pool = new BlockPool(0, undefined, undefined, undefined, {
        policy: eka2l1Target.fetchPolicy,
        local: async (object, index) => persistedBlocks.get(`${object.key}:${index}`)?.slice() ?? null,
        load: async (object, window) => {
          networkWindows.push(window.length);
          const slice = rofsBytes.subarray(window.start, window.start + window.length).slice();
          for (let i = 0; i < window.blockCount; i++) {
            const blockOffset = i * B;
            const blockLen = Math.min(B, slice.byteLength - blockOffset);
            persistedBlocks.set(`${object.key}:${window.firstBlock + i}`, slice.subarray(blockOffset, blockOffset + blockLen).slice());
          }
          return slice;
        },
      });
      const object: BlockObject = {key, state: {generation: "g1", pinnedEtag: `"sha256-${rofsSha}"`, revoked: false}, source};
      const reader = new RangeReader("rofs-0", object, pool);
      const sab = new SharedArrayBuffer(64 + B + 64);
      const readFromBridge = makeContentReadCaller(sab, 0);
      const failures: Error[] = [];
      const disconnect = serveContentReads(sab, 0, [reader], err => failures.push(err));
      try {
        expect(Array.from(await readFromBridge(0, 0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
        expect(Array.from((await readFromBridge(0, rofsSize - 22, 22)).subarray(0, 4))).toEqual([0x50, 0x4b, 0x05, 0x06]);
        expect(failures).toEqual([]);
      } finally {
        disconnect();
        await reader.close();
        pool.close();
      }
    };

    // Instance 1 (cold): fetches bounded 256 KiB windows only.
    await runInstance();
    const coldCount = networkWindows.length;
    expect(coldCount).toBeGreaterThanOrEqual(2);
    expect(coldCount).toBeLessThanOrEqual(3);
    expect(networkWindows.every(len => len === B)).toBe(true);

    // Instance 2 (warm): separate BlockPool + RangeReader + content-read-v1 bridge makes ZERO network fetches.
    await runInstance();
    expect(networkWindows.length).toBe(coldCount);
  });
});
