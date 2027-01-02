import {readExact} from "../bounded-stream.js";
import {fail} from "../errors.js";
import {BLOCK_BYTES, integer, isDigest} from "../source.js";
import {namespace, type BlockReceipt, type DataStore} from "./types.js";
export type SyncAccess = {read: (bytes: Uint8Array<ArrayBuffer>, options: {at: number}) => number;
  write: (bytes: Uint8Array<ArrayBuffer>, options: {at: number}) => number; flush: () => void; close: () => void};
type SyncFile = FileSystemFileHandle & {createSyncAccessHandle(): Promise<SyncAccess>};
export function validLocation(key: string, generation: string): void {
  if (!isDigest(key) || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(generation)) {fail("CACHE_UNAVAILABLE");}
}
const MAX_CACHED_FILE_HANDLES = 64;
export class OPFSStore implements DataStore {
  readonly backend = "OPFS" as const;
  private readonly fileHandles = new Map<string, SyncFile>();
  constructor(private readonly root: FileSystemDirectoryHandle) {}
  static async open(): Promise<OPFSStore> {
    const root = await navigator.storage.getDirectory();
    return new OPFSStore(await root.getDirectoryHandle(namespace, {create: true}));
  }
  static async openExisting(): Promise<OPFSStore | undefined> {
    if (typeof globalThis.navigator?.storage?.getDirectory !== "function") {return undefined;}
    const root = await navigator.storage.getDirectory();
    try {return new OPFSStore(await root.getDirectoryHandle(namespace));}
    catch (error) {if (error instanceof DOMException && error.name === "NotFoundError") {return undefined;} throw error;}
  }
  location(key: string, generation: string): string {validLocation(key, generation); return `objects/${key}/${generation}.data`;}
  async read(receipt: BlockReceipt, complete: boolean): Promise<Uint8Array<ArrayBuffer>> {
    try {
      const file = await this.handle(receipt.objectKey, receipt.generation, false);
      const start = receipt.index * BLOCK_BYTES;
      if (complete) {return readExact((await file.getFile()).slice(start, start + receipt.length).stream(), receipt.length);}
      const handle = await file.createSyncAccessHandle();
      try {
        const bytes = new Uint8Array(receipt.length); syncRead(handle, bytes, start); return bytes;
      } finally {handle.close();}
    } catch (error) {
      this.evictHandle(receipt.objectKey, receipt.generation);
      throw error;
    }
  }
  async readMany(receipts: readonly BlockReceipt[], complete: boolean): Promise<Array<Uint8Array<ArrayBuffer> | Error>> {
    if (receipts.length === 0) {return [];}
    const first = receipts[0]!;
    try {
      const file = await this.handle(first.objectKey, first.generation, false);
      if (complete) {
        const blob = await file.getFile();
        return await Promise.all(receipts.map(async receipt => {
          try {
            const start = receipt.index * BLOCK_BYTES;
            return await readExact(blob.slice(start, start + receipt.length).stream(), receipt.length);
          } catch (error) {return error instanceof Error ? error : new Error(String(error));}
        }));
      }
      const handle = await file.createSyncAccessHandle();
      try {
        return receipts.map(receipt => {
          try {
            const bytes = new Uint8Array(receipt.length);
            syncRead(handle, bytes, receipt.index * BLOCK_BYTES);
            return bytes;
          } catch (error) {return error instanceof Error ? error : new Error(String(error));}
        });
      } finally {handle.close();}
    } catch (error) {
      this.evictHandle(first.objectKey, first.generation);
      const err = error instanceof Error ? error : new Error(String(error));
      return receipts.map(() => err);
    }
  }
  async write(receipt: BlockReceipt, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
    try {
      const file = await this.handle(receipt.objectKey, receipt.generation, true), handle = await file.createSyncAccessHandle();
      try {syncWrite(handle, bytes, receipt.index * BLOCK_BYTES); handle.flush();} finally {handle.close();}
    } catch (error) {
      this.evictHandle(receipt.objectKey, receipt.generation);
      throw error;
    }
  }
  async writeBatch(key: string, generation: string,
    writer: (put: (receipt: BlockReceipt, bytes: Uint8Array<ArrayBuffer>) => void | Promise<void>) => Promise<void>, flush = true): Promise<void> {
    if (this.write !== defaultOpfsWrite) {
      await writer((receipt, bytes) => this.write(receipt, bytes));
      return;
    }
    try {
      const file = await this.handle(key, generation, true), handle = await file.createSyncAccessHandle();
      let wrote = false;
      try {
        await writer((receipt, bytes) => {syncWrite(handle, bytes, receipt.index * BLOCK_BYTES); wrote = true;});
        if (wrote && flush) {handle.flush();}
      } finally {handle.close();}
    } catch (error) {
      this.evictHandle(key, generation);
      throw error;
    }
  }
  async file(key: string, generation: string): Promise<File> {
    try {return await (await this.handle(key, generation, false)).getFile();}
    catch (error) {this.evictHandle(key, generation); throw error;}
  }
  async present(key: string, generation: string, sizeBytes: number): Promise<boolean> {
    if (sizeBytes === 0) {return true;}
    try {return (await this.file(key, generation)).size === sizeBytes;}
    catch (error) {
      if (error instanceof DOMException && error.name === "NotFoundError") {return false;}
      throw error;
    }
  }
  async remove(key: string, _generations: readonly string[]): Promise<void> {
    if (!isDigest(key)) {fail("CACHE_UNAVAILABLE");}
    this.evictObjectHandles(key);
    try {
      const objects = await this.root.getDirectoryHandle("objects");
      await objects.removeEntry(key, {recursive: true});
    } catch (error) {if (!(error instanceof DOMException) || error.name !== "NotFoundError") {throw error;}}
  }
  async probe(): Promise<void> {
    const name = `probe-${crypto.randomUUID()}`;
    let handle: SyncAccess | undefined;
    try {
      const file = await this.root.getFileHandle(name, {create: true}) as SyncFile;
      handle = await file.createSyncAccessHandle(); const bytes = new Uint8Array([31, 71, 199]);
      syncWrite(handle, bytes, 0); handle.flush(); const read = new Uint8Array(3); syncRead(handle, read, 0);
      if (!read.every((value, index) => value === bytes[index])) {fail("CACHE_UNAVAILABLE");}
    } finally {handle?.close(); await this.root.removeEntry(name).catch(() => {});}
  }
  private async handle(key: string, generation: string, create: boolean): Promise<SyncFile> {
    validLocation(key, generation);
    const cacheKey = `${key}:${generation}`;
    const cached = this.fileHandles.get(cacheKey);
    if (cached) {
      this.fileHandles.delete(cacheKey);
      this.fileHandles.set(cacheKey, cached);
      return cached;
    }
    const objects = await this.root.getDirectoryHandle("objects", {create});
    const directory = await objects.getDirectoryHandle(key, {create});
    const file = await directory.getFileHandle(`${generation}.data`, {create}) as SyncFile;
    if (this.fileHandles.size >= MAX_CACHED_FILE_HANDLES) {
      const oldest = this.fileHandles.keys().next().value;
      if (oldest !== undefined) {this.fileHandles.delete(oldest);}
    }
    this.fileHandles.set(cacheKey, file);
    return file;
  }
  private evictHandle(key: string, generation: string): void {
    this.fileHandles.delete(`${key}:${generation}`);
  }
  private evictObjectHandles(key: string): void {
    const prefix = `${key}:`;
    for (const cacheKey of this.fileHandles.keys()) {
      if (cacheKey.startsWith(prefix)) {this.fileHandles.delete(cacheKey);}
    }
  }
}
const defaultOpfsWrite = OPFSStore.prototype.write;
export function syncRead(handle: SyncAccess, bytes: Uint8Array<ArrayBuffer>, start: number): void {
  for (let offset = 0; offset < bytes.length;) {
    const count = handle.read(bytes.subarray(offset), {at: start + offset});
    if (!integer(count, 1, bytes.length - offset)) {fail("CACHE_UNAVAILABLE");} offset += count;
  }
}
export function syncWrite(handle: SyncAccess, bytes: Uint8Array<ArrayBuffer>, start: number): void {
  for (let offset = 0; offset < bytes.length;) {
    const count = handle.write(bytes.subarray(offset), {at: start + offset});
    if (!integer(count, 1, bytes.length - offset)) {fail("CACHE_UNAVAILABLE");} offset += count;
  }
}
