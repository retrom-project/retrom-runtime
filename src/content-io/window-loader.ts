import type {ReadOrigin} from "./read-accounting.js";
import type {ReadProgress} from "./scheduler.js";
import {checkSignal} from "./abort.js";
import type {BlockObject} from "./block-pool.js";
import {createContentHasher} from "./bounded-stream.js";
import {fail} from "./errors.js";
import {type FetchWindow, missingRanges} from "./fetch-policy.js";
import {fetchRangeInto, fetchWholeWindow} from "./http.js";
import type {ByteLRU} from "./lru.js";
import {BLOCK_BYTES} from "./source.js";
import type {ContentStoreManager} from "./store/manager.js";
import {completedBacking} from "./store/complete.js";
import type {PersistentBacking} from "./store/backing.js";

/** The caller reserves two windows and two blocks before entering this loader. */
export class WindowLoader {
  constructor(private readonly store: ContentStoreManager, private readonly cache: ByteLRU,
    private readonly key: (object: BlockObject, index: number) => string) {}
  async load(object: BlockObject, window: FetchWindow, signal: AbortSignal, origins: ReadOrigin[] = [],
    progress?: ReadProgress): Promise<Uint8Array<ArrayBuffer>> {
    const bytes = new Uint8Array(window.length), present = new Set<number>(), backing = this.store.persistent(object);
    const missingLocal: Array<{n: number; index: number; output: Uint8Array<ArrayBuffer>}> = [];
    for (let n = 0; n < window.blockCount; n++) {
      checkSignal(signal);
      origins[n] = "NETWORK";
      const index = window.firstBlock + n, output = bytes.subarray(n * BLOCK_BYTES, Math.min((n + 1) * BLOCK_BYTES, bytes.length));
      if (this.cache.copyInto(this.key(object, index), 0, output)) {origins[n] = "MEMORY"; present.add(index); continue;}
      missingLocal.push({n, index, output});
    }
    const localCandidates = missingLocal.filter(item => this.store.mayHaveLocal(object, item.index));
    if (localCandidates.length === 1) {
      const only = localCandidates[0]!;
      const stored = await this.store.local(object, only.index, signal);
      if (stored) {origins[only.n] = "PERSISTENT"; only.output.set(stored); present.add(only.index);}
    } else if (localCandidates.length > 1) {
      const storedMap = await this.store.localMany(object, localCandidates.map(item => item.index), signal);
      for (const item of localCandidates) {
        const stored = storedMap.get(item.index);
        if (stored) {origins[item.n] = "PERSISTENT"; item.output.set(stored); present.add(item.index);}
      }
    }
    if (window.wholeFile && present.size === 0) {
      let offset = 0;
      for await (const chunk of fetchWholeWindow({...object.source, transport: "WHOLE_ALLOWED"}, object.state, signal,
        {...this.store.telemetry(object), progress})) {bytes.set(chunk, offset); offset += chunk.length;}
    } else {
      for (const range of missingRanges(window, present)) {
        const offset = range.start - window.start;
        await fetchRangeInto(object.source, object.state, range.start, bytes.subarray(offset, offset + range.length), signal,
          {...this.store.telemetry(object), progress});
      }
    }
    checkSignal(signal);
    await this.verifyWholeFile(object, window, bytes, present.size, backing, signal);
    const toSave: Array<{index: number; length: number; bytes: Uint8Array<ArrayBuffer>}> = [];
    for (let n = 0; n < window.blockCount; n++) {
      const index = window.firstBlock + n;
      if (!present.has(index)) {
        const slice = bytes.subarray(n * BLOCK_BYTES, Math.min((n + 1) * BLOCK_BYTES, bytes.length));
        toSave.push({index, length: slice.length, bytes: slice});
      }
    }
    if (toSave.length > 0) {
      if (this.store.requirement === "OPTIONAL" && !this.store.isMaterializing) {
        this.store.scheduleOptionalSave(object, toSave.map(({index, length}) => {
          const cacheKey = this.key(object, index);
          return {index, length, read: () => this.cache.get(cacheKey)};
        }));
      } else {
        await this.store.saveBlocks(object, toSave, signal);
      }
    }
    return bytes;
  }
  private async verifyWholeFile(object: BlockObject, window: FetchWindow, bytes: Uint8Array, present: number,
    backing: PersistentBacking | undefined, signal: AbortSignal) {
    if (window.start !== 0 || window.length !== object.source.sizeBytes || object.source.identity.kind !== "FILE_SHA256") {return;}
    if (present === window.blockCount && backing && this.store.persistent(object) === backing && await completedBacking(backing, signal)) {return;}
    const hash = createContentHasher();
    try {
      hash.update(bytes);
      if (hash.digest() !== object.source.identity.sha256) {
        this.cache.deletePrefix(`${object.key}:`); await this.store.quarantine(object); fail("CHECKSUM_MISMATCH");
      }
    }
    finally {hash.destroy();}
  }
}
