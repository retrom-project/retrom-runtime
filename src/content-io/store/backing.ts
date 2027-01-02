import {sha256} from "@noble/hashes/sha2.js";
import {bytesToHex} from "@noble/hashes/utils.js";
import {checkSignal} from "../abort.js";
import {hashBytes} from "../bounded-stream.js";
import type {BlockObject} from "../block-pool.js";
import {ContentIOError, fail} from "../errors.js";
import {BLOCK_BYTES, integer, isDigest} from "../source.js";
import {requireGeneration} from "./metadata.js";
import type {PersistentResources} from "./selector.js";
import type {Backing, BlockReceipt, GenerationRecord} from "./types.js";
export const localDigest = (bytes: Uint8Array) => bytesToHex(sha256(bytes));
/** Signals that a single object's cached generation was quarantined without faulting the backend. */
export class GenerationQuarantinedError extends ContentIOError {
  constructor(readonly objectKey: string, readonly generation: string) {super("CACHE_UNAVAILABLE");}
}
export type BatchBlockSource = {
  index: number;
  length: number;
  read: () => Promise<{bytes: Uint8Array<ArrayBuffer>; release: () => void} | null>;
};
export class PersistentBacking {
  private knownBlocks: Set<number> | null = null;
  constructor(readonly resources: PersistentResources, readonly backing: Backing, readonly object: BlockObject,
    private readonly onCorrupt: () => void = () => {}, private readonly timeout: number | (() => number) = 500) {}
  initKnownBlocks(indices: readonly number[]): void {
    if (this.backing.generation.state === "COMPLETE") {this.knownBlocks = null; return;}
    this.knownBlocks = new Set(indices);
  }
  markComplete(): void {
    this.backing.generation.state = "COMPLETE";
    this.knownBlocks = null;
  }
  hasKnownBlock(index: number): boolean {
    return this.knownBlocks === null || this.backing.generation.state === "COMPLETE" || this.knownBlocks.has(index);
  }
  get operationTimeoutMs() {return typeof this.timeout === "number" ? this.timeout : this.timeout();}
  get isComplete(): boolean {return this.backing.generation.state === "COMPLETE";}
  get key() {return this.object.key;}
  get generation() {return this.backing.generation.generation;}
  private requireActiveGeneration(value: GenerationRecord | undefined): GenerationRecord {
    if (value?.state === "QUARANTINED") {throw new GenerationQuarantinedError(this.key, this.generation);}
    return requireGeneration(value);
  }
  async pin(etag: string): Promise<void> {
    const {locks, metadata} = this.resources;
    await locks.data(this.key, undefined, async () => {
      const current = this.requireActiveGeneration(await metadata.generation(this.key, this.generation));
      if (current.pinnedEtag !== null && current.pinnedEtag !== etag) {fail("IDENTITY_CHANGED");}
      if (current.pinnedEtag === etag) {return;}
      await metadata.update(this.key, this.generation, current.revision, (record) => {record.pinnedEtag = etag;});
    });
  }
  async read(index: number, signal: AbortSignal, allowStaged = false): Promise<Uint8Array<ArrayBuffer> | null> {
    if (!this.hasKnownBlock(index)) {return null;}
    const {locks, metadata, data} = this.resources;
    return locks.data(this.key, signal, async () => {
      const current = this.requireActiveGeneration(await metadata.generation(this.key, this.generation));
      this.matchPin(current);
      const receipt = await metadata.block(this.key, this.generation, index);
      if (!receipt || !this.validReceipt(receipt, index, current) || receipt.provenance === "STAGED_FULL" && current.state !== "COMPLETE" && !allowStaged) {return null;}
      let bytes: Uint8Array<ArrayBuffer>;
      try {bytes = await data.read(receipt, current.state === "COMPLETE");}
      catch (error) {
        checkSignal(signal);
        // Permission, device and transient I/O failures are backend failures, not evidence of corrupt bytes.
        const missing = error instanceof DOMException && error.name === "NotFoundError";
        const invalid = error instanceof ContentIOError && ["CONTENT_IO_CACHE_UNAVAILABLE", "CONTENT_IO_LENGTH_MISMATCH"].includes(error.code);
        if (!missing && !invalid) {throw error;}
        return this.corrupt(current, receipt);
      }
      checkSignal(signal);
      if (bytes.length !== receipt.length) {return this.corrupt(current, receipt);}
      if (current.state !== "COMPLETE") {
        const digest = await hashBytes(bytes); checkSignal(signal);
        if (digest !== receipt.localSha256) {return this.corrupt(current, receipt);}
      }
      return bytes;
    });
  }
  async readMany(indices: readonly number[], signal: AbortSignal, allowStaged = false): Promise<Map<number, Uint8Array<ArrayBuffer>>> {
    const result = new Map<number, Uint8Array<ArrayBuffer>>();
    const wanted = indices.filter(index => this.hasKnownBlock(index));
    if (wanted.length === 0) {return result;}
    return this.resources.locks.data(this.key, signal, () => this.readManyLocked(wanted, signal, allowStaged, result));
  }
  private async readManyLocked(wanted: readonly number[], signal: AbortSignal, allowStaged: boolean,
    result: Map<number, Uint8Array<ArrayBuffer>>): Promise<Map<number, Uint8Array<ArrayBuffer>>> {
    const {metadata, data} = this.resources;
    let current = this.requireActiveGeneration(await metadata.generation(this.key, this.generation));
    this.matchPin(current);
    const receipts = await this.loadValidReceipts(wanted, current, allowStaged);
    if (receipts.length === 0) {return result;}
    const complete = current.state === "COMPLETE";
    const reads = typeof data.readMany === "function"
      ? await data.readMany(receipts, complete)
      : await Promise.all(receipts.map(receipt => data.read(receipt, complete).catch(error => error instanceof Error ? error : new Error(String(error)))));
    checkSignal(signal);
    const toVerify: Array<{receipt: BlockReceipt; bytes: Uint8Array<ArrayBuffer>}> = [];
    for (let i = 0; i < receipts.length; i++) {
      const receipt = receipts[i]!, value = reads[i]!;
      if (value instanceof Error) {
        if (!isCorruptReadError(value)) {throw value;}
        current = await this.markCorruptAndReload(current, receipt);
      } else if (value.length !== receipt.length) {
        current = await this.markCorruptAndReload(current, receipt);
      } else if (complete) {
        result.set(receipt.index, value);
      } else {
        toVerify.push({receipt, bytes: value});
      }
    }
    if (toVerify.length > 0) {
      const digests = await Promise.all(toVerify.map(item => hashBytes(item.bytes)));
      checkSignal(signal);
      for (let i = 0; i < toVerify.length; i++) {
        const {receipt, bytes} = toVerify[i]!;
        if (digests[i] !== receipt.localSha256) {current = await this.markCorruptAndReload(current, receipt);}
        else {result.set(receipt.index, bytes);}
      }
    }
    return result;
  }
  private async loadValidReceipts(indices: readonly number[], current: GenerationRecord, allowStaged: boolean): Promise<BlockReceipt[]> {
    const {metadata} = this.resources;
    const min = Math.min(...indices), max = Math.max(...indices);
    const found = typeof metadata.canBatch === "function" && metadata.canBatch()
      ? await metadata.blocksInRange(this.key, this.generation, min, max)
      : (await Promise.all(indices.map(index => metadata.block(this.key, this.generation, index)))).filter((r): r is BlockReceipt => Boolean(r));
    const byIndex = new Map<number, BlockReceipt>();
    for (const receipt of found) {byIndex.set(receipt.index, receipt);}
    const receipts: BlockReceipt[] = [];
    for (const index of indices) {
      const receipt = byIndex.get(index);
      if (receipt && this.validReceipt(receipt, index, current) &&
        !(receipt.provenance === "STAGED_FULL" && current.state !== "COMPLETE" && !allowStaged)) {
        receipts.push(receipt);
      }
    }
    return receipts;
  }
  private async markCorruptAndReload(current: GenerationRecord, receipt: BlockReceipt): Promise<GenerationRecord> {
    await this.corrupt(current, receipt);
    return this.requireActiveGeneration(await this.resources.metadata.generation(this.key, this.generation));
  }
  async write(index: number, bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal, provenance: BlockReceipt["provenance"] = "RANGE_VALIDATED"): Promise<void> {
    const {locks, metadata, data} = this.resources;
    const digest = await hashBytes(bytes); checkSignal(signal);
    await locks.data(this.key, signal, async () => {
      const current = this.requireActiveGeneration(await metadata.generation(this.key, this.generation)); this.matchPin(current);
      const found = await metadata.block(this.key, this.generation, index);
      const existing = found && this.validReceipt(found, index, current) ? found : undefined;
      if (existing && this.validReceipt(existing, index, current)) {
        if (current.state === "COMPLETE") {
          if (existing.localSha256 !== digest) {fail("IDENTITY_CHANGED");} return;
        }
        const actual = await data.read(existing, false); checkSignal(signal);
        const actualDigest = await hashBytes(actual); checkSignal(signal);
        if (actualDigest !== existing.localSha256) {await this.corrupt(current, existing); return;}
        if (existing.localSha256 !== digest) {fail("IDENTITY_CHANGED");}
        if (existing.provenance !== "STAGED_FULL" || provenance === "STAGED_FULL") {return;}
      } else if (current.state === "COMPLETE") {fail("IDENTITY_CHANGED");}
      const receipt: BlockReceipt = {objectKey: this.key, generation: this.generation, index, length: bytes.length, localSha256: digest,
        etag: this.object.state.pinnedEtag, provenance, sourceAssurance: this.assurance(), backend: data.backend,
        location: data.location(this.key, this.generation, index), commitRevision: current.revision + 1};
      if (!existing) {await data.write(receipt, bytes);}
      checkSignal(signal);
      await metadata.update(this.key, this.generation, current.revision, (record) => {
        if (record.state === "COMPLETE") {fail("IDENTITY_CHANGED");}
        if (!existing) {record.committedBytes += bytes.length;}
      }, receipt);
      this.knownBlocks?.add(index);
    });
  }
  async writeMany(items: readonly BatchBlockSource[], signal: AbortSignal,
    provenance: BlockReceipt["provenance"] = "RANGE_VALIDATED", flush = true): Promise<number> {
    if (items.length === 0) {return 0;}
    checkSignal(signal);
    return this.resources.locks.data(this.key, signal, () => this.writeManyLocked(items, signal, provenance, flush));
  }
  private async writeManyLocked(items: readonly BatchBlockSource[],
    signal: AbortSignal, provenance: BlockReceipt["provenance"], flush: boolean): Promise<number> {
    const {metadata} = this.resources;
    let current = this.requireActiveGeneration(await metadata.generation(this.key, this.generation));
    this.matchPin(current);
    const existingByIndex = new Map<number, BlockReceipt>();
    const knownIndices = items.map(entry => entry.index).filter(index => this.hasKnownBlock(index));
    if (knownIndices.length > 0) {
      for (const receipt of await this.loadValidReceipts(knownIndices, current, true)) {
        existingByIndex.set(receipt.index, receipt);
      }
    }
    const toWrite: BatchBlockSource[] = [];
    const toCommit: BlockReceipt[] = [];
    for (const source of items) {
      checkSignal(signal);
      const existing = existingByIndex.get(source.index);
      if (existing) {
        const result = await this.reconcileExistingSource(current, existing, source, provenance, signal);
        current = result.current;
        if (result.upgrade) {toCommit.push(result.upgrade);}
        if (result.rewrite) {existingByIndex.delete(source.index); toWrite.push(source);}
        continue;
      }
      if (current.state === "COMPLETE") {fail("IDENTITY_CHANGED");}
      toWrite.push(source);
    }
    const addedBytes = await this.writeBlockData(toWrite, toCommit, current.revision + 1, provenance, signal, flush);
    checkSignal(signal);
    if (toCommit.length === 0) {return 0;}
    await this.commitReceipts(current.revision, addedBytes, toCommit, existingByIndex);
    for (const receipt of toCommit) {this.knownBlocks?.add(receipt.index);}
    return addedBytes;
  }
  private makeReceipt(index: number, length: number, digest: string, provenance: BlockReceipt["provenance"], commitRevision: number): BlockReceipt {
    const {data} = this.resources;
    return {
      objectKey: this.key, generation: this.generation, index, length, localSha256: digest,
      etag: this.object.state.pinnedEtag, provenance, sourceAssurance: this.assurance(),
      backend: data.backend, location: data.location(this.key, this.generation, index), commitRevision,
    };
  }
  private async reconcileExistingSource(current: GenerationRecord, existing: BlockReceipt, source: BatchBlockSource,
    provenance: BlockReceipt["provenance"], signal: AbortSignal): Promise<{current: GenerationRecord; upgrade?: BlockReceipt; rewrite?: boolean}> {
    const leased = await source.read();
    if (!leased) {return {current};}
    let digest: string;
    try {
      checkSignal(signal);
      digest = await hashBytes(leased.bytes);
    } finally {leased.release();}
    return this.reconcileExisting(current, existing, digest, provenance, signal);
  }
  private async reconcileExisting(current: GenerationRecord, existing: BlockReceipt, digest: string,
    provenance: BlockReceipt["provenance"], signal: AbortSignal): Promise<{current: GenerationRecord; upgrade?: BlockReceipt; rewrite?: boolean}> {
    if (current.state === "COMPLETE") {
      if (existing.localSha256 !== digest) {fail("IDENTITY_CHANGED");}
      return {current};
    }
    let actual: Uint8Array<ArrayBuffer>;
    try {actual = await this.resources.data.read(existing, false);}
    catch (error) {
      checkSignal(signal);
      if (!isCorruptReadError(error)) {throw error;}
      return {current: await this.markCorruptAndReload(current, existing), rewrite: true};
    }
    checkSignal(signal);
    if (actual.length !== existing.length || await hashBytes(actual) !== existing.localSha256) {
      checkSignal(signal);
      return {current: await this.markCorruptAndReload(current, existing), rewrite: true};
    }
    checkSignal(signal);
    if (existing.localSha256 !== digest) {fail("IDENTITY_CHANGED");}
    if (existing.provenance !== "STAGED_FULL" || provenance === "STAGED_FULL") {return {current};}
    return {current, upgrade: {...existing, provenance, commitRevision: current.revision + 1}};
  }
  private async writeBlockData(toWrite: readonly BatchBlockSource[], toCommit: BlockReceipt[],
    commitRevision: number, provenance: BlockReceipt["provenance"], signal: AbortSignal, flush: boolean): Promise<number> {
    if (toWrite.length === 0) {return 0;}
    const {data} = this.resources;
    let addedBytes = 0;
    const writeOne = async (source: BatchBlockSource, put: (r: BlockReceipt, b: Uint8Array<ArrayBuffer>) => void | Promise<void>) => {
      checkSignal(signal);
      const leased = await source.read();
      if (!leased) {return;}
      try {
        checkSignal(signal);
        const digest = await hashBytes(leased.bytes);
        checkSignal(signal);
        const receipt = this.makeReceipt(source.index, leased.bytes.length, digest, provenance, commitRevision);
        await put(receipt, leased.bytes);
        toCommit.push(receipt);
        addedBytes += leased.bytes.length;
      } finally {leased.release();}
    };
    if (typeof data.writeBatch === "function") {
      await data.writeBatch(this.key, this.generation, async put => {
        for (const source of toWrite) {await writeOne(source, put);}
      }, flush);
    } else {
      for (const source of toWrite) {await writeOne(source, (r, b) => data.write(r, b));}
    }
    return addedBytes;
  }
  private async commitReceipts(revision: number, addedBytes: number, toCommit: readonly BlockReceipt[],
    existingByIndex: ReadonlyMap<number, BlockReceipt>): Promise<void> {
    const {metadata} = this.resources;
    if (toCommit.length > 1 && typeof metadata.canBatch === "function" && metadata.canBatch()) {
      await metadata.updateMany(this.key, this.generation, revision, (record) => {
        if (record.state === "COMPLETE") {fail("IDENTITY_CHANGED");}
        record.committedBytes += addedBytes;
      }, toCommit);
      return;
    }
    let rev = revision;
    for (const receipt of toCommit) {
      const isNew = !existingByIndex.has(receipt.index);
      const updated = await metadata.update(this.key, this.generation, rev, (record) => {
        if (record.state === "COMPLETE") {fail("IDENTITY_CHANGED");}
        if (isNew) {record.committedBytes += receipt.length;}
      }, receipt);
      rev = updated.revision;
    }
  }
  private assurance(): BlockReceipt["sourceAssurance"] {
    switch (this.object.source.etagPolicy) {
      case "EXPECTED_SHA256": return "EXPECTED_ETAG";
      case "PIN_STRONG": return "TRUSTED_IMMUTABLE_INDEX";
      case "IMMUTABLE_ASSET": return "TRUSTED_IMMUTABLE_ASSET";
      case "NONE_FULL_SHA256": return "FULL_SHA256";
    }
  }
  private validReceipt(receipt: BlockReceipt, index: number, current: GenerationRecord): boolean {
    return receipt.objectKey === this.key && receipt.generation === this.generation && receipt.index === index && integer(index) &&
      receipt.etag === current.pinnedEtag && receipt.sourceAssurance === this.assurance() &&
      integer(receipt.commitRevision, 1, current.revision) && receipt.length === Math.min(BLOCK_BYTES, this.object.source.sizeBytes - index * BLOCK_BYTES) && isDigest(receipt.localSha256) &&
      receipt.backend === this.resources.data.backend && receipt.location === this.resources.data.location(this.key, this.generation, index) &&
      ["RANGE_VALIDATED", "STAGED_FULL", "FULL_VERIFIED"].includes(receipt.provenance);
  }
  private matchPin(current: GenerationRecord): void {
    if (this.object.state.pinnedEtag === null) {this.object.state.pinnedEtag = current.pinnedEtag;}
    if (current.pinnedEtag !== null && this.object.state.pinnedEtag !== current.pinnedEtag) {fail("IDENTITY_CHANGED");}
  }
  private async corrupt(current: GenerationRecord, receipt: BlockReceipt): Promise<null> {
    this.onCorrupt();
    if (current.state === "COMPLETE") {
      // Retire unreadable immutable cache bytes without revoking the source identity
      // or degrading a healthy persistent backend for unrelated objects.
      await this.resources.metadata.update(this.key, this.generation, current.revision, (record) => {record.state = "QUARANTINED";});
      throw new GenerationQuarantinedError(this.key, this.generation);
    }
    await this.resources.metadata.update(this.key, this.generation, current.revision, (record) => {
      record.state = "PARTIAL"; record.completionAssurance = null; record.localSha256 = null;
      record.committedBytes = Math.max(0, record.committedBytes - receipt.length);
    }, {deleteIndex: receipt.index});
    this.knownBlocks?.delete(receipt.index);
    return null;
  }
}

function isCorruptReadError(error: unknown): boolean {
  const missing = error instanceof DOMException && error.name === "NotFoundError";
  const invalid = error instanceof ContentIOError && ["CONTENT_IO_CACHE_UNAVAILABLE", "CONTENT_IO_LENGTH_MISMATCH"].includes(error.code);
  return missing || invalid;
}
