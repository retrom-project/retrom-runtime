import type {ContentSourceV1} from "../../../contracts/content-io/v1/content-io.js";
import {ContentIOError, fail} from "../errors.js";
import {namespace, type Backend, type Backing, type BlockReceipt, type GenerationRecord, type JobRecord, type ObjectRecord} from "./types.js";
/** Callbacks are synchronous: no fetch, file I/O or hash may enter an IDB transaction. */
export class ContentMetadata {
  constructor(private readonly db: IDBDatabase) {db.onversionchange = () => db.close();}
  static open(): Promise<ContentMetadata> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(namespace, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore("objects", {keyPath: "key"}).createIndex("byLastAccess", "lastAccessMs");
        db.createObjectStore("blocks", {keyPath: ["objectKey", "generation", "index"]}).createIndex("byObject", ["objectKey", "generation"]);
        db.createObjectStore("jobs", {keyPath: "jobId"}).createIndex("byObject", "objectKey");
        db.createObjectStore("generations", {keyPath: ["objectKey", "generation"]}).createIndex("byObject", "objectKey");
      };
      request.onsuccess = () => resolve(new ContentMetadata(request.result)); request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new ContentIOError("CACHE_UNAVAILABLE"));
    });
  }
  /** Recovery does not require a successful write probe or create a schema. */
  static async openExisting(): Promise<ContentMetadata | undefined> {
    const factory = globalThis.indexedDB;
    if (!factory || typeof factory.databases !== "function") {return undefined;}
    if (!(await factory.databases()).some(database => database.name === namespace)) {return undefined;}
    return new Promise((resolve, reject) => {
      const request = factory.open(namespace);
      let disappeared = false, rejected = false;
      request.onupgradeneeded = () => {disappeared = true; request.transaction?.abort(); request.result.close();};
      request.onerror = () => {rejected = true; if (disappeared) {resolve(undefined);} else {reject(request.error);}};
      request.onblocked = () => {rejected = true; reject(new ContentIOError("CACHE_UNAVAILABLE"));};
      request.onsuccess = () => {
        const db = request.result;
        if (rejected || disappeared) {db.close(); return;}
        if (db.version !== 1 || !["objects", "generations", "blocks", "jobs"].every(name => db.objectStoreNames.contains(name))) {
          db.close(); reject(new ContentIOError("CACHE_UNAVAILABLE")); return;
        }
        resolve(new ContentMetadata(db));
      };
    });
  }
  close(): void {this.db.close();}
  canBatch(): boolean {return typeof this.db?.transaction === "function";}
  object(key: string): Promise<ObjectRecord | undefined> {return this.get("objects", key);}
  generation(key: string, generation: string): Promise<GenerationRecord | undefined> {return this.get("generations", [key, generation]);}
  block(key: string, generation: string, index: number): Promise<BlockReceipt | undefined> {return this.get("blocks", [key, generation, index]);}
  blockIndices(key: string, generation: string): Promise<number[]> {
    return this.transaction(["blocks"], "readonly", (tx, finish) => {
      const range = IDBKeyRange.bound([key, generation, 0], [key, generation, Number.MAX_SAFE_INTEGER]);
      const request = tx.objectStore("blocks").getAllKeys(range);
      request.onsuccess = () => {
        const keys = request.result as Array<[string, string, number]>;
        finish(keys.map(entry => entry[2]));
      };
    });
  }
  blocksInRange(key: string, generation: string, first: number, last: number): Promise<BlockReceipt[]> {
    return this.transaction(["blocks"], "readonly", (tx, finish) => {
      const range = IDBKeyRange.bound([key, generation, first], [key, generation, last]);
      const request = tx.objectStore("blocks").getAll(range);
      request.onsuccess = () => finish(request.result as BlockReceipt[]);
    });
  }
  attach(key: string, source: ContentSourceV1, backend: Backend, privateGeneration = false): Promise<Backing> {
    return this.transaction(["objects", "generations"], "readwrite", (tx, finish) => {
      const objects = tx.objectStore("objects"), request = objects.get(key);
      request.onsuccess = () => {
        const current = request.result as ObjectRecord | undefined;
        if (current && !privateGeneration && current.backend === backend && current.state !== "QUARANTINED") {
          current.lastAccessMs = Date.now(); objects.put(current);
          const generation = tx.objectStore("generations").get([key, current.generation]);
          generation.onsuccess = () => {if (!generation.result) {tx.abort();} else {finish({object: current, generation: generation.result as GenerationRecord});}}; return;
        }
        const generation: GenerationRecord = {objectKey: key, generation: crypto.randomUUID(), backend, state: "PARTIAL", pinnedEtag: null,
          completionAssurance: null, localSha256: null, committedBytes: 0, revision: 0, retiredAtMs: null};
        const object: ObjectRecord = {key, identity: source.identity, sizeBytes: source.sizeBytes, purpose: source.purpose,
          sourceOrigin: new URL(source.url).origin, generation: generation.generation, backend, state: "PARTIAL", pinnedEtag: null,
          completionAssurance: null, localSha256: null, committedBytes: 0, revision: 0, lastAccessMs: Date.now()};
        tx.objectStore("generations").put(generation);
        if (!current || !privateGeneration && current.state === "QUARANTINED") {
          if(current){const old=tx.objectStore("generations").get([key,current.generation]);old.onsuccess=()=>{if(old.result){tx.objectStore("generations").put({...old.result,retiredAtMs:Date.now()});}};}
          objects.put(object);
        }
        finish({object, generation});
      };
    });
  }
  update(key: string, generation: string, revision: number, change: (record: GenerationRecord) => void,
    block?: BlockReceipt | {deleteIndex: number}): Promise<GenerationRecord> {
    return this.transaction(["objects", "generations", "blocks"], "readwrite", (tx, finish) => {
      const generations = tx.objectStore("generations"), request = generations.get([key, generation]);
      request.onsuccess = () => {
        const record = request.result as GenerationRecord | undefined;
        if (!record || record.revision !== revision || record.state === "QUARANTINED") {tx.abort(); return;}
        try {change(record);} catch {tx.abort(); return;}
        record.revision++; if (!Number.isSafeInteger(record.revision)) {tx.abort(); return;}
        generations.put(record);
        if (block) {
          if ("deleteIndex" in block) {tx.objectStore("blocks").delete([key, generation, block.deleteIndex]);}
          else {tx.objectStore("blocks").put({...block, commitRevision: record.revision});}
        }
        const objects = tx.objectStore("objects"), current = objects.get(key);
        current.onsuccess = () => {
          const object = current.result as ObjectRecord | undefined;
          if (object?.generation === generation) {
            objects.put({...object, backend: record.backend, state: record.state, pinnedEtag: record.pinnedEtag,
              completionAssurance: record.completionAssurance, localSha256: record.localSha256,
              committedBytes: record.committedBytes, revision: record.revision, lastAccessMs: Date.now()});
          }
          finish(record);
        };
      };
    });
  }
  updateMany(key: string, generation: string, revision: number, change: (record: GenerationRecord) => void,
    blocks: readonly BlockReceipt[]): Promise<GenerationRecord> {
    return this.transaction(["objects", "generations", "blocks"], "readwrite", (tx, finish) => {
      const generations = tx.objectStore("generations"), request = generations.get([key, generation]);
      request.onsuccess = () => {
        const record = request.result as GenerationRecord | undefined;
        if (!record || record.revision !== revision || record.state === "QUARANTINED") {tx.abort(); return;}
        try {change(record);} catch {tx.abort(); return;}
        record.revision++; if (!Number.isSafeInteger(record.revision)) {tx.abort(); return;}
        generations.put(record);
        const store = tx.objectStore("blocks");
        for (const block of blocks) {store.put({...block, commitRevision: record.revision});}
        const objects = tx.objectStore("objects"), current = objects.get(key);
        current.onsuccess = () => {
          const object = current.result as ObjectRecord | undefined;
          if (object?.generation === generation) {
            objects.put({...object, backend: record.backend, state: record.state, pinnedEtag: record.pinnedEtag,
              completionAssurance: record.completionAssurance, localSha256: record.localSha256,
              committedBytes: record.committedBytes, revision: record.revision, lastAccessMs: Date.now()});
          }
          finish(record);
        };
      };
    });
  }
  replace(key: string, expectedGeneration: string, next: Backing): Promise<void> {
    return this.transaction(["objects", "generations"], "readwrite", (tx, finish) => {
      const objects = tx.objectStore("objects"), request = objects.get(key);
      request.onsuccess = () => {
        const current = request.result as ObjectRecord | undefined;
        if (current?.generation !== expectedGeneration) {tx.abort(); return;}
        const generations = tx.objectStore("generations"), old = generations.get([key, expectedGeneration]);
        old.onsuccess = () => {if (old.result) {generations.put({...old.result, retiredAtMs: Date.now()});} objects.put(next.object); generations.put(next.generation); finish();};
      };
    });
  }
  totalBytes(): Promise<number> {
    return this.summary().then(value => value.cachedBytes);
  }
  summary(): Promise<{cachedBytes: number; objectCount: number}> {
    return this.transaction(["objects", "generations"], "readonly", (tx, finish) => {
      let bytes = 0;
      let objectCount = 0, pending = 2;
      const complete = () => {if (--pending === 0) {finish({cachedBytes: bytes, objectCount});}};
      const count = tx.objectStore("objects").count();
      count.onsuccess = () => {objectCount = count.result; complete();};
      const request = tx.objectStore("generations").openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) {complete(); return;}
        const committed = (cursor.value as GenerationRecord).committedBytes;
        if (!Number.isSafeInteger(committed) || committed < 0 || !Number.isSafeInteger(bytes + committed)) {tx.abort(); return;}
        bytes += committed; cursor.continue();
      };
    });
  }
  listPage(limit: number, afterKey?: string): Promise<ObjectRecord[]> {
    return this.transaction(["objects"], "readonly", (tx, finish) => {
      const range = afterKey === undefined ? undefined : IDBKeyRange.lowerBound(afterKey, true);
      const request = tx.objectStore("objects").getAll(range, limit);
      request.onsuccess = () => finish(request.result as ObjectRecord[]);
    });
  }
  list(limit = 128, state?: ObjectRecord["state"]): Promise<ObjectRecord[]> {
    return this.transaction(["objects"], "readonly", (tx, finish) => {
      const index = tx.objectStore("objects").index("byLastAccess");
      if (!state) {
        const request = index.getAll(undefined, limit);
        request.onsuccess = () => finish(request.result as ObjectRecord[]); return;
      }
      const records: ObjectRecord[] = [], request = index.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) {finish(records); return;}
        if ((cursor.value as ObjectRecord).state === state) {records.push(cursor.value as ObjectRecord);}
        if (records.length >= limit) {finish(records);} else {cursor.continue();}
      };
    });
  }
  generations(key: string, limit?: number): Promise<GenerationRecord[]> {
    return this.transaction(["generations"], "readonly", (tx, finish) => {
      const request = tx.objectStore("generations").index("byObject").getAll(key, limit);
      request.onsuccess = () => finish(request.result as GenerationRecord[]);
    });
  }
  jobs(key: string, limit: number): Promise<JobRecord[]> {
    return this.transaction(["jobs"], "readonly", (tx, finish) => {
      const request = tx.objectStore("jobs").index("byObject").getAll(key, limit);
      request.onsuccess = () => finish(request.result as JobRecord[]);
    });
  }
  remove(key: string): Promise<void> {
    return this.transaction(["objects", "generations", "blocks", "jobs"], "readwrite", (tx, finish) => {
      tx.objectStore("objects").delete(key);
      for (const name of ["generations", "blocks", "jobs"]) {
        const store = tx.objectStore(name);
        const cursor = name === "jobs" ? store.index("byObject").openCursor(IDBKeyRange.only(key))
          : store.openCursor(IDBKeyRange.bound([key], [key, []]));
        cursor.onsuccess = () => {const value = cursor.result; if (!value) {return;} value.delete(); value.continue();};
      }
      finish();
    });
  }
  private get<Value>(store: string, key: IDBValidKey): Promise<Value | undefined> {
    return this.transaction([store], "readonly", (tx, finish) => {
      const request = tx.objectStore(store).get(key); request.onsuccess = () => finish(request.result as Value | undefined);
    });
  }
  transaction<Value>(stores: string[], mode: IDBTransactionMode, action: (tx: IDBTransaction, finish: (value: Value) => void) => void): Promise<Value> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(stores, mode); let value: Value, finished = false;
      let actionFailed = false, actionError: unknown;
      tx.oncomplete = () => {if (finished) {resolve(value);} else {reject(new ContentIOError("CACHE_UNAVAILABLE"));}};
      // Request errors abort by default. The error event precedes actual transaction
      // shutdown, so releasing a caller's data lock there would leave work in flight.
      tx.onabort = () => reject(actionFailed ? actionError : new ContentIOError("CACHE_UNAVAILABLE", {cause: tx.error}));
      try {action(tx, (result) => {value = result; finished = true;});}
      catch (cause) {actionFailed = true; actionError = cause; tx.abort();}
    });
  }
}
export function requireGeneration(value: GenerationRecord | undefined): GenerationRecord {
  // This record describes optional physical storage, not the HTTP source identity.
  if (!value || value.state === "QUARANTINED") {fail("CACHE_UNAVAILABLE");} return value;
}
