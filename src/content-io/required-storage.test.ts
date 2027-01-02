// @vitest-environment node
import {afterEach, expect, it, vi} from "vitest";
import {ContentStoreManager} from "./store/manager.js";
import {BufferCredits} from "./credits.js";
import type {BlockObject} from "./block-pool.js";
import type {PersistentResources} from "./store/selector.js";
import type {GenerationRecord} from "./store/types.js";

const selected = vi.hoisted(() => ({resources: null as PersistentResources | null}));
vi.mock("./bounded-stream.js", async importOriginal => ({
  ...await importOriginal<typeof import("./bounded-stream.js")>(),
  hashBytes: async () => "c".repeat(64),
}));
vi.mock("./store/selector.js", () => ({StoreSelector: class {
  availableStores = [];
  async select() {return selected.resources;}
  async degrade() {return null;}
  close() {}
}}));
afterEach(() => {vi.useRealTimers(); selected.resources = null;});

it("uses the preparation budget only while materializations hold it", () => {
  const manager = new ContentStoreManager("https://example.test", new BufferCredits());
  expect(manager.operationTimeoutMs).toBe(500);
  const first = manager.materializing(), second = manager.materializing();
  expect(manager.operationTimeoutMs).toBe(5000);
  first(); first(); expect(manager.operationTimeoutMs).toBe(5000);
  second(); expect(manager.operationTimeoutMs).toBe(500);
  manager.close();
});

it("lets a required preload commit a healthy slow write while optional reads retain their fast fallback", async () => {
  vi.useFakeTimers();
  for (const requirement of ["OPTIONAL", "REQUIRED"] as const) {
    const f = fixture(), manager = new ContentStoreManager("https://example.test", new BufferCredits(), undefined, undefined, requirement);
    let settled = false;
    const saving = manager.saveBlock(f.object, 0, new Uint8Array([1, 2, 3]), new AbortController().signal).then(() => {settled = true;});
    await vi.advanceTimersByTimeAsync(501);
    expect(settled, requirement).toBe(requirement === "OPTIONAL");
    await vi.advanceTimersByTimeAsync(100); await saving;
    expect(manager.stats.degraded, requirement).toBe(requirement === "OPTIONAL");
    expect(f.record.committedBytes, requirement).toBe(requirement === "REQUIRED" ? 3 : 0);
    manager.close();
  }
});

it("cancels a required storage write without waiting for its preparation budget", async () => {
  vi.useFakeTimers();
  const f = fixture(), controller = new AbortController();
  const manager = new ContentStoreManager("https://example.test", new BufferCredits(), undefined, undefined, "REQUIRED");
  const saving = expect(manager.saveBlock(f.object, 0, new Uint8Array([1, 2, 3]), controller.signal)).rejects.toThrow("ABORTED");
  await vi.advanceTimersByTimeAsync(50); controller.abort(); await saving;
  await vi.advanceTimersByTimeAsync(600);
  expect(f.record.committedBytes).toBe(0); manager.close();
});

it("still bounds an unresponsive required backend", async () => {
  vi.useFakeTimers();
  const f = fixture(6000), manager = new ContentStoreManager("https://example.test", new BufferCredits(), undefined, undefined, "REQUIRED");
  const saving = manager.saveBlock(f.object, 0, new Uint8Array([1, 2, 3]), new AbortController().signal);
  await vi.advanceTimersByTimeAsync(5001); await saving;
  expect(manager.stats.degraded).toBe(true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(f.record.committedBytes).toBe(0); manager.close();
});

it("allows slow post-preload reads on COMPLETE generations without degrading OPFS", async () => {
  vi.useFakeTimers();
  const f = fixture(600, {state: "COMPLETE", readDelay: 1200});
  const manager = new ContentStoreManager("https://example.test", new BufferCredits(), undefined, undefined, "OPTIONAL");
  try {
    await manager.prepare(f.object);
    let readResult: Uint8Array | null | undefined;
    const reading = manager.local(f.object, 0, new AbortController().signal).then(value => {readResult = value;});
    await vi.advanceTimersByTimeAsync(600);
    expect(readResult).toBeUndefined();
    expect(manager.stats.degraded).toBe(false);
    await vi.advanceTimersByTimeAsync(700);
    await reading;
    expect(readResult).toEqual(new Uint8Array([1, 2, 3]));
    expect(manager.stats.degraded).toBe(false);
    expect(manager.stats.cacheDegrades).toBe(0);
  } finally {manager.close();}
});

it("isolates a missing COMPLETE OPFS file by quarantining only that object without degrading healthy OPFS", async () => {
  const missingObj: BlockObject = {
    key: "a".repeat(64),
    source: {
      identity: {kind: "FILE_SHA256", sha256: "b".repeat(64)}, sizeBytes: 3, url: "https://example.test/Bgm.pac",
      purpose: "GAME", transport: "RANGE_REQUIRED", etagPolicy: "EXPECTED_SHA256", contentLengthPolicy: "EXACT_IF_PRESENT",
    },
    state: {generation: "00000000-0000-4000-8000-000000000001", pinnedEtag: null, revoked: false},
  };
  const healthyObj: BlockObject = {
    key: "d".repeat(64),
    source: {
      identity: {kind: "FILE_SHA256", sha256: "e".repeat(64)}, sizeBytes: 3, url: "https://example.test/System.pac",
      purpose: "GAME", transport: "RANGE_REQUIRED", etagPolicy: "EXPECTED_SHA256", contentLengthPolicy: "EXACT_IF_PRESENT",
    },
    state: {generation: "00000000-0000-4000-8000-000000000002", pinnedEtag: null, revoked: false},
  };
  const records = new Map<string, GenerationRecord>([
    [missingObj.key, {
      objectKey: missingObj.key, generation: missingObj.state.generation, backend: "OPFS", state: "COMPLETE",
      pinnedEtag: null, completionAssurance: "EXPECTED_SHA256", localSha256: "c".repeat(64), committedBytes: 3, revision: 1, retiredAtMs: null,
    }],
    [healthyObj.key, {
      objectKey: healthyObj.key, generation: healthyObj.state.generation, backend: "OPFS", state: "COMPLETE",
      pinnedEtag: null, completionAssurance: "EXPECTED_SHA256", localSha256: "c".repeat(64), committedBytes: 3, revision: 1, retiredAtMs: null,
    }],
  ]);
  const generations = new Map<string, GenerationRecord>([...records.values()].map(rec => [rec.generation, rec]));
  selected.resources = {
    locks: {use: async () => () => {}, data: async (_key: string, _signal: AbortSignal, action: () => Promise<unknown>) => action()},
    metadata: {
      attach: async (key: string) => {
        let rec = records.get(key)!;
        if (rec.state === "QUARANTINED") {
          rec = {...rec, generation: crypto.randomUUID(), state: "PARTIAL", completionAssurance: null, localSha256: null, committedBytes: 0, revision: 0};
          records.set(key, rec);
          generations.set(rec.generation, rec);
        }
        return {object: {...rec, key}, generation: {...rec}};
      },
      generation: async (_key: string, genId: string) => {const rec = generations.get(genId); return rec ? {...rec} : undefined;},
      generations: async () => [],
      list: async () => [],
      block: async (key: string, genId: string, index: number) => ({
        objectKey: key, generation: genId, index, length: 3, localSha256: "c".repeat(64), etag: null,
        provenance: "FULL_VERIFIED", sourceAssurance: "EXPECTED_ETAG", backend: "OPFS", location: "file", commitRevision: 1,
      }),
      update: async (_key: string, genId: string, _revision: number, change: (record: GenerationRecord) => void) => {
        const rec = generations.get(genId)!;
        change(rec); rec.revision++;
        return {...rec};
      },
      close: () => {},
    },
    data: {
      backend: "OPFS",
      location: () => "file",
      read: async (receipt: {objectKey: string}) => {
        if (receipt.objectKey === missingObj.key) {throw new DOMException("missing", "NotFoundError");}
        return new Uint8Array([9, 8, 7]);
      },
      write: async () => {},
    },
  } as unknown as PersistentResources;

  const manager = new ContentStoreManager("https://example.test", new BufferCredits(), undefined, undefined, "OPTIONAL");
  try {
    await manager.prepare(missingObj);
    await manager.prepare(healthyObj);
    expect(await manager.local(missingObj, 0, new AbortController().signal)).toBeNull();
    expect(records.get(missingObj.key)?.state).toBe("QUARANTINED");
    expect(manager.stats.degraded).toBe(false);
    expect(manager.stats.cacheDegrades).toBe(0);
    expect(manager.stats.corruptBlocks).toBe(1);
    expect(manager.persistent(missingObj)).toBeUndefined();
    expect(manager.persistent(healthyObj)).toBeDefined();
    expect(await manager.local(healthyObj, 0, new AbortController().signal)).toEqual(new Uint8Array([9, 8, 7]));

    // Re-preparing the quarantined object rebinds a fresh PARTIAL generation on the same healthy OPFS backend.
    await manager.prepare(missingObj);
    expect(manager.persistent(missingObj)?.backing.generation.state).toBe("PARTIAL");
    expect(manager.stats.cacheDegrades).toBe(0);
  } finally {manager.close();}
});

function fixture(writeDelay = 600, options: {state?: GenerationRecord["state"]; readDelay?: number} = {}) {
  const state = options.state ?? "PARTIAL";
  const record: GenerationRecord = {objectKey: "a".repeat(64), generation: "00000000-0000-4000-8000-000000000000",
    backend: "OPFS", state, pinnedEtag: null, completionAssurance: state === "COMPLETE" ? "EXPECTED_SHA256" : null,
    localSha256: state === "COMPLETE" ? "c".repeat(64) : null, committedBytes: state === "COMPLETE" ? 3 : 0, revision: state === "COMPLETE" ? 1 : 0, retiredAtMs: null};
  const object: BlockObject = {key: record.objectKey, source: {
    identity: {kind: "FILE_SHA256", sha256: "b".repeat(64)}, sizeBytes: 3, url: "https://example.test/game",
    purpose: "GAME", transport: "WHOLE_ALLOWED", etagPolicy: "EXPECTED_SHA256", contentLengthPolicy: "EXACT_IF_PRESENT",
  }, state: {generation: record.generation, pinnedEtag: null, revoked: false}};
  selected.resources = {
    locks: {use: async () => () => {}, data: async (_key: string, _signal: AbortSignal, action: () => Promise<unknown>) => action()},
    metadata: {
      attach: async () => ({object: {...record, key: object.key}, generation: {...record}}),
      generation: async () => ({...record}), generations: async () => [], list: async () => [],
      block: async () => state === "COMPLETE" ? {
        objectKey: record.objectKey, generation: record.generation, index: 0, length: 3, localSha256: "c".repeat(64), etag: null,
        provenance: "FULL_VERIFIED", sourceAssurance: "EXPECTED_ETAG", backend: "OPFS", location: "file", commitRevision: 1,
      } : undefined,
      update: async (_key: string, _generation: string, _revision: number, change: (record: GenerationRecord) => void) => {
        change(record); record.revision++; return {...record};
      }, close: () => {},
    },
    data: {
      backend: "OPFS", location: () => "file",
      read: async () => {
        if (options.readDelay) {await new Promise<void>(resolve => setTimeout(resolve, options.readDelay));}
        return new Uint8Array([1, 2, 3]);
      },
      write: async () => new Promise<void>(resolve => setTimeout(resolve, writeDelay)),
    },
  } as unknown as PersistentResources;
  return {object, record};
}
