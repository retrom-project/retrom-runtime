import type {ContentReaderV1} from "../../../contracts/content-io/v1/content-io.js";
import {contentLimits} from "../../content-io/limits.js";
import {ContentIOError} from "../../content-io/errors.js";
import type {VirtualContentActivity} from "./virtual-content-fs.js";

export const neoCDRangeBlockSize = 256 * 1024;
type Disc = {sizeBytes: number; sha256: string};
/** Native Asyncify facade. All acquisition, caching and cancellation belong to the public Reader. */
export function createNeoCDRange(disc: Disc, reader: ContentReaderV1, fail: (error: Error) => void, activity?: VirtualContentActivity) {
  return new NeoCDRange(disc, reader, fail, `${disc.sha256}.chd`, contentLimits.signedDisc, activity);
}
export function createFlycastRange(disc: Disc, filename: string, reader: ContentReaderV1,
  fail: (error: Error) => void, activity?: VirtualContentActivity) {
  return new NeoCDRange(disc, reader, fail, filename, contentLimits.signedDisc, activity);
}
export class NeoCDRange {
  readonly canSuspend = true;
  readonly filename: string;
  readonly sizeBytes: number;
  private readonly waiters = new Set<() => void>();
  private suspended = 0;
  private closing: Promise<void> | undefined;
  private pendingAsyncReads = 0;
  private lastAsyncActivityAt = performance.now();
  constructor(disc: Disc, private readonly reader: ContentReaderV1, private readonly onError: (error: Error) => void,
    filename = `${disc.sha256}.chd`, maxFileBytes = contentLimits.signedDisc, private readonly activity?: VirtualContentActivity) {
    if (!/^[a-f0-9]{64}$/u.test(disc.sha256) || !Number.isSafeInteger(disc.sizeBytes) ||
      disc.sizeBytes < 1 || disc.sizeBytes > maxFileBytes || reader.sizeBytes !== disc.sizeBytes || reader.abi !== "content-io-v1") {
      throw new ContentIOError("SOURCE_INVALID");
    }
    this.filename = filename;
    this.sizeBytes = disc.sizeBytes;
  }
  fail(error: Error) {if (!this.closing) {this.onError(error);}}
  begin() {
    if (this.closing) {throw new ContentIOError("ABORTED");}
    if (this.suspended++ === 0) {this.activity?.onSuspendStart?.();}
  }
  end() {
    if (this.suspended === 0) {throw new ContentIOError("INTERNAL");}
    if (--this.suspended === 0) {
      try {this.activity?.onSuspendEnd?.();}
      finally {for (const resolve of this.waiters) {resolve();} this.waiters.clear();}
    }
  }
  idle() {return this.suspended ? new Promise<void>(resolve => this.waiters.add(resolve)) : Promise.resolve();}
  quietFor(milliseconds: number) {
    return !this.closing && this.pendingAsyncReads === 0 && performance.now() - this.lastAsyncActivityAt >= milliseconds;
  }
  dispose(): Promise<void> {
    // Closing the Reader settles pending reads; native finally/end remains its own barrier.
    this.closing ??= Promise.resolve().then(async () => {await this.reader.close(); await this.idle();});
    return this.closing;
  }
  read(position: number, length: number): Uint8Array | Promise<Uint8Array> {
    if (this.closing) {throw new ContentIOError("ABORTED");}
    if (!Number.isSafeInteger(position) || !Number.isSafeInteger(length) || position < 0 || length < 1 ||
      length > neoCDRangeBlockSize || position > this.reader.sizeBytes - length) {throw new ContentIOError("BOUNDS");}
    const output = new Uint8Array(length);
    if (this.reader.tryReadInto(position, output) !== null) {return output;}
    this.pendingAsyncReads += 1;
    this.lastAsyncActivityAt = performance.now();
    return this.reader.readInto(position, output).then(() => {
      if (output.byteLength > 0) {this.activity?.onReadProgress?.(output.byteLength);}
      return output;
    }).finally(() => {
      this.pendingAsyncReads -= 1;
      this.lastAsyncActivityAt = performance.now();
    });
  }
}
