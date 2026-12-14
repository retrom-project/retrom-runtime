import type {ContentReaderV1} from "../../contracts/content-io/v1/content-io.js";
import {ContentIOError} from "../content-io/errors.js";
import {np2StateBlockSize} from "./state.js";

const blockSize = np2StateBlockSize;

/** Sparse 64 KiB Copy-on-Write HDD overlay backed by an on-demand Range reader. */
export class NP2HddOverlay {
  readonly dirtyBlocks = new Map<number, Uint8Array>();
  private closing: Promise<void> | undefined;

  constructor(
    private readonly reader: ContentReaderV1,
    readonly sizeBytes: number,
    initialDirty?: ReadonlyMap<number, Uint8Array>,
  ) {
    if (reader.sizeBytes !== sizeBytes) {throw new ContentIOError("SOURCE_INVALID");}
    if (initialDirty) {
      for (const [offset, data] of initialDirty) {
        this.dirtyBlocks.set(offset, data.slice());
      }
    }
  }

  patchHeaderStub(stub: Uint8Array): void {
    for (let offset = 0; offset < stub.byteLength; offset += blockSize) {
      const dirty = this.dirtyBlocks.get(offset);
      if (!dirty) {continue;}
      const count = Math.min(dirty.byteLength, stub.byteLength - offset);
      stub.set(dirty.subarray(0, count), offset);
    }
  }

  read(offset: number, length: number): Uint8Array | Promise<Uint8Array> {
    this.checkBounds(offset, length);
    const out = new Uint8Array(length);
    if (length === 0) {return out;}
    let done = 0;
    while (done < length) {
      const current = offset + done;
      const blockOffset = Math.floor(current / blockSize) * blockSize;
      const inBlock = current - blockOffset;
      const chunk = Math.min(length - done, blockSize - inBlock);
      const dirty = this.dirtyBlocks.get(blockOffset);
      if (dirty) {
        out.set(dirty.subarray(inBlock, inBlock + chunk), done);
        done += chunk;
        continue;
      }
      const slice = out.subarray(done, done + chunk);
      if (this.reader.tryReadInto(current, slice) === null) {
        return this.finishAsyncRead(offset, length, out, done);
      }
      done += chunk;
    }
    return out;
  }

  write(offset: number, payload: Uint8Array): void | Promise<void> {
    this.checkBounds(offset, payload.byteLength);
    if (payload.byteLength === 0) {return;}
    let done = 0;
    while (done < payload.byteLength) {
      const current = offset + done;
      const blockOffset = Math.floor(current / blockSize) * blockSize;
      const inBlock = current - blockOffset;
      const fullBlockBytes = Math.min(blockSize, this.sizeBytes - blockOffset);
      const chunk = Math.min(payload.byteLength - done, fullBlockBytes - inBlock);
      let dirty = this.dirtyBlocks.get(blockOffset);
      if (!dirty) {
        if (inBlock === 0 && chunk === fullBlockBytes) {
          dirty = new Uint8Array(fullBlockBytes);
          this.dirtyBlocks.set(blockOffset, dirty);
        } else {
          const base = new Uint8Array(fullBlockBytes);
          if (this.reader.tryReadInto(blockOffset, base) === null) {
            const copy = payload.slice(done);
            return this.finishAsyncWrite(current, copy);
          }
          dirty = base;
          this.dirtyBlocks.set(blockOffset, dirty);
        }
      }
      dirty.set(payload.subarray(done, done + chunk), inBlock);
      done += chunk;
    }
  }

  close(): Promise<void> {
    this.closing ??= this.reader.close();
    return this.closing;
  }

  private checkBounds(offset: number, length: number) {
    if (this.closing) {throw new ContentIOError("ABORTED");}
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) ||
      offset < 0 || length < 0 || offset + length > this.sizeBytes) {
      throw new ContentIOError("BOUNDS");
    }
  }

  private async finishAsyncRead(offset: number, length: number, out: Uint8Array, startDone: number): Promise<Uint8Array> {
    let done = startDone;
    while (done < length) {
      const current = offset + done;
      const blockOffset = Math.floor(current / blockSize) * blockSize;
      const inBlock = current - blockOffset;
      const chunk = Math.min(length - done, blockSize - inBlock);
      const dirty = this.dirtyBlocks.get(blockOffset);
      if (dirty) {
        out.set(dirty.subarray(inBlock, inBlock + chunk), done);
      } else {
        const slice = out.subarray(done, done + chunk);
        if (this.reader.tryReadInto(current, slice) === null) {
          await this.reader.readInto(current, slice);
        }
      }
      done += chunk;
    }
    return out;
  }

  private async finishAsyncWrite(offset: number, payload: Uint8Array): Promise<void> {
    let done = 0;
    while (done < payload.byteLength) {
      const current = offset + done;
      const blockOffset = Math.floor(current / blockSize) * blockSize;
      const inBlock = current - blockOffset;
      const fullBlockBytes = Math.min(blockSize, this.sizeBytes - blockOffset);
      const chunk = Math.min(payload.byteLength - done, fullBlockBytes - inBlock);
      let dirty = this.dirtyBlocks.get(blockOffset);
      if (!dirty) {
        dirty = new Uint8Array(fullBlockBytes);
        if (!(inBlock === 0 && chunk === fullBlockBytes)) {
          if (this.reader.tryReadInto(blockOffset, dirty) === null) {
            await this.reader.readInto(blockOffset, dirty);
          }
        }
        this.dirtyBlocks.set(blockOffset, dirty);
      }
      dirty.set(payload.subarray(done, done + chunk), inBlock);
      done += chunk;
    }
  }
}
