import type {ContentReaderV1} from "../../contracts/content-io/v1/content-io.js";
import {contentLimits} from "../content-io/limits.js";
import {ContentIOError} from "../content-io/errors.js";
import {fileContentSource, type AdapterContentSession} from "../provider/content-inputs.js";
import type {AsyncifyRangeReader} from "../provider/asyncify-content-read.js";
import type {StartupActivity} from "../provider/startup-watchdog.js";

export type PakSource = {url: string; sizeBytes: number; sha256: string};
export const maximumPakBytes = contentLimits.openborPak;
export const pakRangeBlockBytes = 256 * 1024;

export class PakRangeFile implements AsyncifyRangeReader {
  readonly canSuspend = true;
  readonly sizeBytes: number;
  private readonly waiters = new Set<() => void>();
  private suspended = 0;
  private closing: Promise<void> | undefined;

  constructor(
    private readonly reader: ContentReaderV1,
    private readonly onError: (error: Error) => void,
    private readonly activity?: StartupActivity,
  ) {
    this.sizeBytes = reader.sizeBytes;
  }

  begin() {
    if (this.closing) {throw new ContentIOError("ABORTED");}
    this.suspended += 1;
  }

  end() {
    if (this.suspended === 0) {throw new ContentIOError("INTERNAL");}
    if (--this.suspended === 0) {
      for (const resolve of this.waiters) {resolve();}
      this.waiters.clear();
    }
  }

  idle(): Promise<void> {
    return this.suspended ? new Promise<void>(resolve => this.waiters.add(resolve)) : Promise.resolve();
  }

  fail(error: Error) {
    if (!this.closing) {this.onError(error);}
  }

  dispose(): Promise<void> {
    this.closing ??= Promise.resolve().then(async () => {
      await this.reader.close();
      await this.idle();
    });
    return this.closing;
  }

  read(position: number, length: number): Uint8Array | Promise<Uint8Array> {
    if (this.closing) {throw new ContentIOError("ABORTED");}
    if (!Number.isSafeInteger(position) || !Number.isSafeInteger(length) || position < 0 || length < 1 ||
      length > pakRangeBlockBytes || position > this.sizeBytes - length) {
      throw new ContentIOError("BOUNDS");
    }
    const output = new Uint8Array(length);
    if (this.reader.tryReadInto(position, output) !== null) {return output;}
    const endActivity = this.activity?.begin();
    return this.reader.readInto(position, output).then(() => output).finally(() => endActivity?.());
  }
}

export async function openPakRange(
  source: PakSource,
  session: AdapterContentSession | undefined,
  signal: AbortSignal | undefined,
  onError: (error: Error) => void,
  activity?: StartupActivity,
): Promise<PakRangeFile> {
  if (!Number.isSafeInteger(source.sizeBytes) || source.sizeBytes < 12 || source.sizeBytes > maximumPakBytes ||
    !/^[a-f0-9]{64}$/u.test(source.sha256)) {throw new Error("OPENBOR_CONTENT_INVALID");}
  if (!session) {throw new ContentIOError("ABI_MISMATCH");}
  const policy = session.inputPolicy("game");
  const reader = await session.open(fileContentSource(source, policy, "GAME"), policy, signal);
  try {
    if (reader.sizeBytes !== source.sizeBytes) {throw new Error("OPENBOR_CONTENT_INVALID");}
    const header = new Uint8Array(8);
    const footer = new Uint8Array(4);
    await Promise.all([
      reader.readInto(0, header, signal),
      reader.readInto(source.sizeBytes - 4, footer, signal),
    ]);
    if (String.fromCharCode(...header.subarray(0, 4)) !== "PACK" ||
      new DataView(header.buffer, header.byteOffset, header.byteLength).getUint32(4, true) !== 0) {
      throw new Error("OPENBOR_CONTENT_INVALID");
    }
    return new PakRangeFile(reader, onError, activity);
  } catch (error) {
    await reader.close();
    throw error;
  }
}
