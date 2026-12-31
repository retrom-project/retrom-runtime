// @vitest-environment node
import {afterEach, expect, it, vi} from "vitest";
import {createHash} from "node:crypto";
import type {WorkerBootV1} from "../../contracts/content-io/v1/content-io.js";
import {BlockPool, type BlockObject} from "./block-pool.js";
import {ContentSessionClient} from "./client.js";
import {DEFAULT_FETCH_POLICY} from "./fetch-policy.js";
import {ContentMaterializer} from "./materializer.js";
import {NetworkWait, type ContentNetworkState} from "./network-wait.js";
import {ContentPreloader} from "./preload.js";
import {ContentSessionService} from "./service.js";
import {BLOCK_BYTES as B} from "./source.js";
import {ContentStoreManager} from "./store/manager.js";
import {ContentMetadata} from "./store/metadata.js";
import {ContentLocks} from "./store/locks.js";
import {StoreSelector} from "./store/selector.js";
import {ContentGC} from "./store/gc.js";
import type {Backing, BlockReceipt, GenerationRecord} from "./store/types.js";
import {WindowLoader} from "./window-loader.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function memoryStoreFixture(source: BlockObject["source"]) {
  const generations = new Map<string, GenerationRecord>();
  const receipts = new Map<string, BlockReceipt>();
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  let current: Backing | undefined;
  const metadata = new ContentMetadata({onversionchange: null} as IDBDatabase);
  vi.spyOn(metadata, "attach").mockImplementation(async key => {
    if (current && current.generation.state !== "QUARANTINED") {return structuredClone(current);}
    const generation: GenerationRecord = {
      objectKey: key, generation: crypto.randomUUID(), backend: "OPFS", state: "PARTIAL",
      pinnedEtag: null, completionAssurance: null, localSha256: null, committedBytes: 0, revision: 0, retiredAtMs: null,
    };
    generations.set(generation.generation, generation);
    current = {
      generation,
      object: {
        key, ...generation, identity: source.identity, sizeBytes: source.sizeBytes,
        purpose: source.purpose, sourceOrigin: "https://example.test", lastAccessMs: 0,
      },
    };
    return structuredClone(current);
  });
  vi.spyOn(metadata, "generation").mockImplementation(async (_key, id) => structuredClone(generations.get(id)));
  vi.spyOn(metadata, "generations").mockImplementation(async () => structuredClone([...generations.values()]));
  vi.spyOn(metadata, "block").mockImplementation(async (_key, id, index) => structuredClone(receipts.get(`${id}:${index}`)));
  vi.spyOn(metadata, "update").mockImplementation(async (_key, id, revision, change, block) => {
    const record = generations.get(id)!;
    if (record.revision !== revision || record.state === "QUARANTINED") {throw new Error("invalid metadata update");}
    change(record);
    record.revision++;
    if (block && !("deleteIndex" in block)) {receipts.set(`${id}:${block.index}`, {...block, commitRevision: record.revision});}
    return structuredClone(record);
  });
  const locks = new ContentLocks();
  vi.spyOn(locks, "data").mockImplementation(async (_key, _signal, action) => action());
  vi.spyOn(locks, "use").mockResolvedValue(() => {});
  vi.spyOn(ContentGC.prototype, "collect").mockResolvedValue(0);
  vi.spyOn(StoreSelector.prototype, "select").mockResolvedValue({
    metadata, locks,
    data: {
      backend: "OPFS",
      location: (_key, id, index) => `${id}:${index}`,
      read: async receipt => files.get(receipt.location)!.slice(),
      write: async (receipt, bytes) => {files.set(receipt.location, bytes.slice());},
      remove: async () => {},
    },
  });
  return {generations, receipts, files};
}

function makeRangeFetch(payload: Uint8Array, sha256: string, url: string, onRange?: (start: number, end: number) => Response | Promise<Response> | void) {
  const requestedRanges: Array<[number, number]> = [];
  const fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    const range = new Headers(init?.headers).get("Range");
    if (!range) {
      requestedRanges.push([0, payload.byteLength - 1]);
      const res = new Response(Uint8Array.from(payload), {
        status: 200,
        headers: {"Content-Length": String(payload.byteLength), ETag: `"sha256-${sha256}"`},
      });
      Object.defineProperty(res, "url", {value: url});
      return res;
    }
    const [, startStr, endStr] = /^bytes=(\d+)-(\d+)$/u.exec(range)!;
    const start = Number(startStr), end = Number(endStr);
    requestedRanges.push([start, end]);
    const custom = await onRange?.(start, end);
    if (custom) {return custom;}
    const slice = payload.slice(start, end + 1);
    const res = new Response(slice, {
      status: 206,
      headers: {
        "Content-Length": String(slice.byteLength),
        "Content-Range": `bytes ${start}-${end}/${payload.byteLength}`,
        ETag: `"sha256-${sha256}"`,
      },
    });
    Object.defineProperty(res, "url", {value: url});
    return res;
  });
  return {fetch, requestedRanges};
}

it("pauses CORE_ASSET materialization in NetworkWait across long outages (>4 retries) and resumes immediately on online", async () => {
  const bytes = Uint8Array.from({length: 512 * 1024}, (_, i) => i % 251);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const object: BlockObject = {
    key: "c".repeat(64),
    state: {generation: crypto.randomUUID(), revoked: false, pinnedEtag: null},
    source: {
      identity: {kind: "FILE_SHA256", sha256: digest},
      sizeBytes: bytes.length,
      url: "https://example.test/assets/siglus_bg.wasm",
      purpose: "CORE_ASSET",
      transport: "WHOLE_ALLOWED",
      etagPolicy: "NONE_FULL_SHA256",
      contentLengthPolicy: "EXACT_IF_PRESENT",
    },
  };
  const states: ContentNetworkState[] = [];
  const waits: number[] = [];
  let fireOnline: (() => void) | undefined;
  let holdLastWait = false;
  const network = new NetworkWait(state => states.push(state), {
    wait: async (ms, signal) => {
      waits.push(ms);
      if (holdLastWait) {
        await new Promise<void>(resolve => signal?.addEventListener("abort", () => resolve(), {once: true}));
        return;
      }
      signal?.throwIfAborted();
      await Promise.resolve();
    },
    online: listener => {
      fireOnline = listener;
      return () => {if (fireOnline === listener) {fireOnline = undefined;}};
    },
  });
  const pool = new BlockPool(0);
  const store = new ContentStoreManager("https://example.test", pool.credits);
  const materializer = new ContentMaterializer(pool, store, undefined, network);

  let attempts = 0;
  vi.stubGlobal("fetch", vi.fn(async () => {
    attempts++;
    if (attempts <= 6) {
      if (attempts === 6) {holdLastWait = true;}
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes.subarray(0, 16384));
          controller.error(new TypeError("long disconnect drop"));
        },
      });
      const res = new Response(body, {status: 200, headers: {"Content-Length": String(bytes.length)}});
      Object.defineProperty(res, "url", {value: object.source.url});
      return res;
    }
    const res = new Response(Uint8Array.from(bytes), {status: 200, headers: {"Content-Length": String(bytes.length)}});
    Object.defineProperty(res, "url", {value: object.source.url});
    return res;
  }));

  try {
    const preparing = materializer.prepare(object, {kind: "BYTES", maxBytes: bytes.length});
    await vi.waitFor(() => expect(attempts).toBe(6));
    await vi.waitFor(() => expect(fireOnline).toBeTypeOf("function"));
    expect(states).toEqual(["WAITING"]);
    expect(waits).toEqual([1000, 2000, 4000, 8000, 8000, 8000]);
    fireOnline!();
    const result = await preparing;
    expect(result.kind).toBe("BYTES");
    if (result.kind !== "BYTES") {throw new Error("bad kind");}
    expect(Buffer.compare(result.bytes, bytes)).toBe(0);
    expect(states).toEqual(["WAITING", "RESTORED"]);
  } finally {
    materializer.close();
    store.close();
    pool.close();
  }
});

it("emits CONTENT_NETWORK WAITING and RESTORED through ContentSessionClient during CORE_ASSET materialization outage", async () => {
  class LocalWorker extends EventTarget {
    service?: ContentSessionService;
    postMessage(boot: WorkerBootV1) {this.service = new ContentSessionService(boot);}
    terminate() {this.service?.close();}
  }
  vi.stubGlobal("Worker", LocalWorker);
  const bytes = Uint8Array.from({length: 65536}, (_, i) => i % 251);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const states: ContentNetworkState[] = [];
  let calls = 0;
  vi.stubGlobal("fetch", vi.fn(async () => {
    calls++;
    if (calls === 1) {throw new TypeError("Failed to fetch");}
    expect(states).toEqual(["WAITING"]);
    const res = new Response(Uint8Array.from(bytes), {status: 200, headers: {"Content-Length": String(bytes.length)}});
    Object.defineProperty(res, "url", {value: "https://example.test/core.wasm"});
    return res;
  }));
  const session = new ContentSessionClient(
    new Worker("unused"),
    {storageOrigin: "https://example.test", allowedOrigins: ["https://example.test"]},
    undefined,
    {onNetwork: state => states.push(state)},
  );
  try {
    const reader = await session.open({
      identity: {kind: "FILE_SHA256", sha256},
      sizeBytes: bytes.length,
      url: "https://example.test/core.wasm",
      purpose: "CORE_ASSET",
      transport: "WHOLE_ALLOWED",
      etagPolicy: "NONE_FULL_SHA256",
      contentLengthPolicy: "EXACT_IF_PRESENT",
    }, {
      mode: "EAGER", bridge: "NONE", result: "BYTES", maxFileBytes: bytes.length,
      workspace: "NONE", writes: "DENY", contentLengthPolicy: "EXACT_IF_PRESENT",
    });
    const result = await session.materialize(reader.id, {kind: "BYTES", maxBytes: bytes.length});
    expect(result.kind).toBe("BYTES");
    if (result.kind !== "BYTES") {throw new Error("bad kind");}
    expect(Buffer.compare(result.bytes, bytes)).toBe(0);
    await vi.waitFor(() => expect(states).toEqual(["WAITING", "RESTORED"]));
    await reader.close();
  } finally {
    await session.close();
  }
});

it("uses 256 KiB persistent block-level Range downloads for >4 MiB PRELOAD_ONLY ROMs and resumes after mid-stream failure without re-downloading committed blocks", async () => {
  const size = 20 * B; // 5 MiB (> 4 MiB threshold)
  const payload = new Uint8Array(size);
  for (let i = 0; i < size; i += 4096) {payload[i] = (i >>> 12) & 255;}
  const sha256 = createHash("sha256").update(payload).digest("hex");
  const source: BlockObject["source"] = {
    identity: {kind: "FILE_SHA256", sha256},
    sizeBytes: size,
    url: "https://example.test/roms/nds-game.nds",
    purpose: "GAME",
    transport: "WHOLE_ALLOWED",
    etagPolicy: "EXPECTED_SHA256",
    contentLengthPolicy: "EXACT_IF_PRESENT",
  };
  const persisted = memoryStoreFixture(source);

  const createSession = (network: NetworkWait) => {
    const object: BlockObject = {
      key: "e".repeat(64),
      state: {generation: crypto.randomUUID(), revoked: false, pinnedEtag: null},
      source,
    };
    const pool: BlockPool = new BlockPool(0, (o, idx, sig) => store.read(o, idx, sig), undefined,
      (o, sig) => store.prepare(o, sig), {
        policy: DEFAULT_FETCH_POLICY,
        hasLocal: (o, idx) => store.mayHaveLocal(o, idx),
        local: (o, idx, sig) => store.local(o, idx, sig ?? new AbortController().signal),
        load: (o, win, sig, origins, prog) => loader.load(o, win, sig, origins, prog),
      });
    const store: ContentStoreManager = new ContentStoreManager("https://example.test", pool.credits);
    const loader = new WindowLoader(store, pool.cache, (o, idx) => pool.key(o, idx));
    const materializer = new ContentMaterializer(pool, store, undefined, network);
    return {object, pool, store, materializer};
  };

  // Session 1: succeeds on first window [0..2 MiB), then drops mid-stream on [2 MiB..4 MiB)
  // followed by an ongoing outage; gets cancelled while paused in NetworkWait.
  const states1: ContentNetworkState[] = [];
  let waitCount1 = 0;
  const controller1 = new AbortController();
  const network1 = new NetworkWait(state => states1.push(state), {
    wait: async (_ms, signal) => {
      waitCount1++;
      controller1.abort();
      signal?.throwIfAborted();
    },
    online: () => () => {},
  });
  let droppedMidStream1 = false;
  const range1 = makeRangeFetch(payload, sha256, source.url, start => {
    if (start >= 8 * B) {
      if (!droppedMidStream1) {
        droppedMidStream1 = true;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(payload.subarray(start, start + 65536));
            controller.error(new TypeError("mid-stream disconnect"));
          },
        });
        const res = new Response(body, {
          status: 206,
          headers: {
            "Content-Length": String(8 * B),
            "Content-Range": `bytes ${start}-${start + 8 * B - 1}/${size}`,
            ETag: `"sha256-${sha256}"`,
          },
        });
        Object.defineProperty(res, "url", {value: source.url});
        return res;
      }
      const unavailable = new Response(null, {status: 503, headers: {"Retry-After": "30"}});
      Object.defineProperty(unavailable, "url", {value: source.url});
      return unavailable;
    }
  });
  vi.stubGlobal("fetch", range1.fetch);
  const s1 = createSession(network1);
  try {
    await expect(s1.materializer.prepare(s1.object, {kind: "BYTES", maxBytes: size}, controller1.signal))
      .rejects.toThrow("ABORTED");
    expect(waitCount1).toBe(1);
    expect(states1).toEqual(["WAITING"]);
    // Blocks 0..7 (first 2 MiB window) were persisted as 256 KiB blocks!
    expect(persisted.receipts.size).toBe(8);
  } finally {
    s1.materializer.close();
    s1.store.close();
    s1.pool.close();
  }

  // Session 2: resumes from persisted blocks 0..7, hits an outage at block 16 (4 MiB), pauses in
  // NetworkWait, wakes on online, and finishes WITHOUT re-downloading bytes [0..2 MiB)!
  const states2: ContentNetworkState[] = [];
  let fireOnline2: (() => void) | undefined;
  let offline2 = false;
  const network2 = new NetworkWait(state => states2.push(state), {
    wait: async (_ms, signal) => {
      await new Promise<void>(resolve => signal?.addEventListener("abort", () => resolve(), {once: true}));
    },
    online: listener => {
      fireOnline2 = () => {offline2 = false; listener();};
      return () => {fireOnline2 = undefined;};
    },
  });
  let hitOutage2 = false;
  const range2 = makeRangeFetch(payload, sha256, source.url, start => {
    if (start === 16 * B && !hitOutage2) {
      hitOutage2 = true;
      offline2 = true;
    }
    if (offline2) {
      const unavailable = new Response(null, {status: 503, headers: {"Retry-After": "30"}});
      Object.defineProperty(unavailable, "url", {value: source.url});
      return unavailable;
    }
  });
  vi.stubGlobal("fetch", range2.fetch);
  const s2 = createSession(network2);
  try {
    const preparing = s2.materializer.prepare(s2.object, {kind: "BYTES", maxBytes: size});
    await vi.waitFor(() => expect(fireOnline2).toBeTypeOf("function"));
    expect(states2).toEqual(["WAITING"]);
    fireOnline2!();
    const result = await preparing;
    expect(result.kind).toBe("BYTES");
    if (result.kind !== "BYTES") {throw new Error("bad kind");}
    expect(Buffer.compare(result.bytes, payload)).toBe(0);
    expect(result.receipt.localSha256).toBe(sha256);
    expect(states2).toEqual(["WAITING", "RESTORED"]);
    // NEVER re-downloaded any byte below 8 * B (the 8 committed blocks from Session 1)!
    expect(range2.requestedRanges.length).toBeGreaterThan(0);
    expect(range2.requestedRanges.every(([start]) => start >= 8 * B)).toBe(true);
    // All 20 blocks are now committed and generation is COMPLETE.
    expect(persisted.receipts.size).toBe(20);
    expect([...persisted.generations.values()].some(g => g.state === "COMPLETE")).toBe(true);
  } finally {
    s2.materializer.close();
    s2.store.close();
    s2.pool.close();
  }
});

it("falls back cleanly to WHOLE download when a >4 MiB PRELOAD_ONLY ROM server returns 200 without Range support", async () => {
  const size = 17 * B; // 4.25 MiB (> 4 MiB threshold)
  const payload = new Uint8Array(size).fill(42);
  const sha256 = createHash("sha256").update(payload).digest("hex");
  const object: BlockObject = {
    key: "f".repeat(64),
    state: {generation: crypto.randomUUID(), revoked: false, pinnedEtag: null},
    source: {
      identity: {kind: "FILE_SHA256", sha256},
      sizeBytes: size,
      url: "https://example.test/roms/no-range.nds",
      purpose: "GAME",
      transport: "WHOLE_ALLOWED",
      etagPolicy: "EXPECTED_SHA256",
      contentLengthPolicy: "EXACT_IF_PRESENT",
    },
  };
  const pool: BlockPool = new BlockPool(0, (o, idx, sig) => store.read(o, idx, sig), undefined, (o, sig) => store.prepare(o, sig));
  const store: ContentStoreManager = new ContentStoreManager("https://example.test", pool.credits);
  const materializer = new ContentMaterializer(pool, store);
  vi.stubGlobal("fetch", vi.fn(async () => {
    const res = new Response(Uint8Array.from(payload), {
      status: 200,
      headers: {"Content-Length": String(size), ETag: `"sha256-${sha256}"`},
    });
    Object.defineProperty(res, "url", {value: object.source.url});
    return res;
  }));
  try {
    const result = await materializer.prepare(object, {kind: "BYTES", maxBytes: size});
    expect(result.kind).toBe("BYTES");
    if (result.kind !== "BYTES") {throw new Error("bad kind");}
    expect(Buffer.compare(result.bytes, payload)).toBe(0);
    expect(materializer.stats.wholeRestartCount).toBe(1);
  } finally {
    materializer.close();
    store.close();
    pool.close();
  }
});

it("pauses ContentPreloader on transient outage, reports WAITING/RESTORED, and resumes on online", async () => {
  const payload = Uint8Array.from({length: 65536}, (_, i) => i % 251);
  const sha256 = createHash("sha256").update(payload).digest("hex");
  const source: BlockObject["source"] = {
    identity: {kind: "FILE_SHA256", sha256},
    sizeBytes: payload.byteLength,
    url: "https://example.test/roms/preload.gba",
    purpose: "GAME",
    transport: "WHOLE_ALLOWED",
    etagPolicy: "EXPECTED_SHA256",
    contentLengthPolicy: "EXACT_IF_PRESENT",
  };
  memoryStoreFixture(source);
  const states: ContentNetworkState[] = [];
  let offline = true;
  let fireOnline: (() => void) | undefined;
  const network = new NetworkWait(state => states.push(state), {
    wait: async (_ms, signal) => {
      await new Promise<void>(resolve => signal?.addEventListener("abort", () => resolve(), {once: true}));
    },
    online: listener => {
      fireOnline = () => {offline = false; listener();};
      return () => {fireOnline = undefined;};
    },
  });
  vi.stubGlobal("fetch", vi.fn(async () => {
    const res = offline
      ? new Response(null, {status: 503, headers: {"Retry-After": "30"}})
      : new Response(Uint8Array.from(payload), {
          status: 200,
          headers: {"Content-Length": String(payload.byteLength), ETag: `"sha256-${sha256}"`},
        });
    Object.defineProperty(res, "url", {value: source.url});
    return res;
  }));
  const preloader = new ContentPreloader({storageOrigin: "https://example.test", allowedOrigins: ["https://example.test"]},
    undefined, network);
  try {
    const preparing = preloader.prepare([source], () => {});
    await vi.waitFor(() => expect(fireOnline).toBeTypeOf("function"));
    expect(states).toEqual(["WAITING"]);
    fireOnline!();
    await preparing;
    expect(states).toEqual(["WAITING", "RESTORED"]);
  } finally {
    preloader.close();
  }
});
