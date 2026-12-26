import type {ContentReaderV1} from "../../contracts/content-io/v1/content-io.js";
import {checkSignal} from "../content-io/abort.js";
import {ContentIOError} from "../content-io/errors.js";
import {abi as contentIoAbi} from "../content-io/identity.js";
import {BLOCK_BYTES, validateReadBounds} from "../content-io/source.js";
import {serveContentReads} from "../provider/content-read-bridge.js";
import type {Eka2l1BinaryPayload, Eka2l1Core} from "./core.js";

/**
 * Exposes a materialized Blob (OPFS-backed) or Uint8Array over content-read-v1 so EKA2L1 can
 * read/gunzip SYM.ROM directly without duplicating tens of MiB into WasmFS MemoryBackend.
 */
export class PayloadContentReader implements ContentReaderV1 {
  readonly abi = contentIoAbi;
  readonly id = crypto.randomUUID();
  readonly sizeBytes: number;
  private closed = false;

  constructor(private readonly payload: Eka2l1BinaryPayload) {
    this.sizeBytes = payload instanceof Uint8Array ? payload.byteLength : payload.size;
  }

  async readInto(offset: number, destination: Uint8Array, signal?: AbortSignal): Promise<number> {
    if (this.closed) {throw new ContentIOError("ABORTED");}
    checkSignal(signal);
    validateReadBounds(this.sizeBytes, offset, destination.byteLength);
    if (destination.byteLength === 0) {return 0;}
    if (this.payload instanceof Uint8Array) {
      destination.set(this.payload.subarray(offset, offset + destination.byteLength));
      return destination.byteLength;
    }
    const buf = await this.payload.slice(offset, offset + destination.byteLength).arrayBuffer();
    if (this.closed) {throw new ContentIOError("ABORTED");}
    checkSignal(signal);
    const bytes = new Uint8Array(buf);
    if (bytes.byteLength !== destination.byteLength) {throw new ContentIOError("RANGE_INVALID");}
    destination.set(bytes);
    return bytes.byteLength;
  }

  tryReadInto(offset: number, destination: Uint8Array): number | null {
    if (this.closed) {throw new ContentIOError("ABORTED");}
    validateReadBounds(this.sizeBytes, offset, destination.byteLength);
    if (destination.byteLength === 0) {return 0;}
    if (this.payload instanceof Uint8Array) {
      destination.set(this.payload.subarray(offset, offset + destination.byteLength));
      return destination.byteLength;
    }
    return null;
  }

  async *stream(offset: number, length: number, signal?: AbortSignal): AsyncIterable<Uint8Array> {
    if (this.closed) {throw new ContentIOError("ABORTED");}
    checkSignal(signal);
    validateReadBounds(this.sizeBytes, offset, length);
    for (let done = 0; done < length;) {
      const chunk = new Uint8Array(Math.min(BLOCK_BYTES, length - done));
      await this.readInto(offset + done, chunk, signal);
      yield chunk;
      done += chunk.byteLength;
    }
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

export type MountedFirmwareContent = {
  romPath: string;
  rpkgPath: string;
  close(): void;
  dispose(): Promise<void>;
};

export function mountFirmwareContentFiles(input: {
  core: Eka2l1Core;
  romBytes: Eka2l1BinaryPayload | null;
  romReader: ContentReaderV1 | null;
  rpkgBytes: Eka2l1BinaryPayload | null;
  rofsReader: ContentReaderV1 | null;
  onFailure: (error: Error) => void;
}): MountedFirmwareContent | null {
  const {core, romBytes, romReader, rpkgBytes, rofsReader, onFailure} = input;
  if (typeof core._eka2l1_web_get_content_read_slot !== "function") {
    if (romReader || rofsReader) {throw new ContentIOError("ABI_MISMATCH");}
    return null;
  }
  const slotOffset = core._eka2l1_web_get_content_read_slot() >>> 0;
  const readers: ContentReaderV1[] = [];
  const register = (path: string, reader: ContentReaderV1) => {
    const id = readers.length;
    readers.push(reader);
    const rc = Number(core.ccall("eka2l1_web_register_content_file", "number", ["string", "number", "number"], [path, id, reader.sizeBytes]));
    if (rc !== 0) {throw new ContentIOError("ABI_MISMATCH");}
  };

  const romPath = "/rom/symbian.rom";
  if (romReader) {
    register(romPath, romReader);
  } else if (romBytes) {
    register(romPath, new PayloadContentReader(romBytes));
  } else {
    throw new ContentIOError("ABI_MISMATCH");
  }

  let rpkgPath = "";
  if (rofsReader) {
    rpkgPath = "/rofs/symbian.zip";
    register(rpkgPath, rofsReader);
  } else if (rpkgBytes) {
    rpkgPath = "/rofs/symbian.rpkg";
    register(rpkgPath, new PayloadContentReader(rpkgBytes));
  }

  let closed = false;
  let disconnect: (() => void) | null = null;
  const close = () => {
    if (closed) {return;}
    closed = true;
    disconnect?.();
    disconnect = null;
  };
  disconnect = serveContentReads(
    core.HEAPU8.buffer as SharedArrayBuffer,
    slotOffset,
    readers,
    error => {
      const shouldReport = !closed;
      close();
      if (shouldReport) {onFailure(error);}
    },
  );

  let disposed: Promise<void> | null = null;
  const dispose = () => {
    close();
    disposed ??= Promise.allSettled(readers.map(reader => reader.close())).then(() => undefined);
    return disposed;
  };

  return {romPath, rpkgPath, close, dispose};
}
