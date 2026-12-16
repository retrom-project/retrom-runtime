export type AsyncifyRuntime = {
  state: number;
  State: {Normal: number; Unwinding?: number; Rewinding: number};
  handleSleep(start: (wake: (value: number) => void) => void): number;
};

export type AsyncifyHeapModule = {
  HEAPU8?: Uint8Array;
};

export type AsyncifyRangeReader = {
  sizeBytes: number;
  canSuspend: boolean;
  read(position: number, length: number): Uint8Array | Promise<Uint8Array>;
  begin(): void;
  end(): void;
  fail(error: Error): void;
};

export type PendingAsyncifyRewind = {
  stream: unknown;
  offset: number;
  length: number;
  advanceStream: boolean;
};

type StreamPosition = {position?: number};

function writeTargetBuffer(buffer: Uint8Array, module: AsyncifyHeapModule | undefined, bytes: Uint8Array, offset: number) {
  const target = buffer.buffer.byteLength === 0 && module?.HEAPU8 ? module.HEAPU8 : buffer;
  target.set(bytes, offset);
}

function readSyncRange(range: AsyncifyRangeReader, chunkBytes: number, buffer: Uint8Array,
  offset: number, count: number, position: number): number {
  let done = 0;
  while (done < count) {
    const size = Math.min(chunkBytes, count - done);
    const result = range.read(position + done, size);
    if (!(result instanceof Uint8Array)) {throw new Error("EMULATORJS_CONTENT_FS_UNEXPECTED_ASYNC_READ");}
    if (result.byteLength !== size) {throw new Error("EMULATORJS_CONTENT_FS_SHORT_READ");}
    buffer.set(result, offset + done);
    done += size;
  }
  return done;
}

function readRewind(asyncify: AsyncifyRuntime, pendingRewind: {current: PendingAsyncifyRewind | null},
  stream: unknown, offset: number, length: number): number {
  const suspended = pendingRewind.current;
  if (suspended && (suspended.stream !== stream || suspended.offset !== offset || suspended.length !== length)) {
    // An earlier iovec in the same doReadv() call already succeeded synchronously
    // before a later iovec suspended. Keep stream.position intact so FS.read's
    // `stream.position += bytesRead` is a net no-op until doReadv reaches the suspended iovec.
    if (suspended.advanceStream && stream && typeof (stream as StreamPosition).position === "number") {
      (stream as StreamPosition).position! -= length;
    }
    return length;
  }
  pendingRewind.current = null;
  return asyncify.handleSleep(() => {});
}

function suspendRead(args: {
  range: AsyncifyRangeReader; chunkBytes: number; module: AsyncifyHeapModule | undefined;
  asyncify: AsyncifyRuntime; pendingRewind: {current: PendingAsyncifyRewind | null};
  stream: unknown; buffer: Uint8Array; offset: number; length: number; position: number;
  count: number; done: number; pending: Promise<Uint8Array>; pendingSize: number;
}): number {
  const {range, chunkBytes, module, asyncify, pendingRewind, stream, buffer, offset, length, position, count, done, pending, pendingSize} = args;
  const advanceStream = Boolean(stream && typeof (stream as StreamPosition).position === "number" &&
    (stream as StreamPosition).position === position);
  const value = asyncify.handleSleep(wake => {
    let suspended = false, settled = false;
    const finish = (bytesRead: number) => {
      if (settled) {return;} settled = true;
      try {wake(bytesRead);} finally {if (suspended) {range.end();}}
    };
    const fail = (error: unknown) => {
      finish(-1); range.fail(error instanceof Error ? error : new Error("EMULATORJS_CONTENT_FS_READ_FAILED"));
    };
    const advance = (currentDone: number) => {
      try {
        while (currentDone < count) {
          const size = Math.min(chunkBytes, count - currentDone);
          const result = range.read(position + currentDone, size);
          if (result instanceof Uint8Array) {
            if (result.byteLength !== size) {throw new Error("EMULATORJS_CONTENT_FS_SHORT_READ");}
            writeTargetBuffer(buffer, module, result, offset + currentDone);
            currentDone += size;
            continue;
          }
          if (!suspended) {range.begin(); suspended = true;}
          void result.then(bytes => {
            if (bytes.byteLength !== size) {fail(new Error("EMULATORJS_CONTENT_FS_SHORT_READ")); return;}
            writeTargetBuffer(buffer, module, bytes, offset + currentDone);
            advance(currentDone + size);
          }, fail);
          return;
        }
        finish(currentDone);
      } catch (error) {if (settled) {throw error;} fail(error);}
    };
    range.begin(); suspended = true;
    void pending.then(bytes => {
      if (bytes.byteLength !== pendingSize) {fail(new Error("EMULATORJS_CONTENT_FS_SHORT_READ")); return;}
      writeTargetBuffer(buffer, module, bytes, offset + done);
      advance(done + pendingSize);
    }, fail);
  });
  // Emscripten handleSleep returns the previous call's handleSleepReturnValue
  // while unwinding; return 0 so FS.read does not advance stream.position prematurely.
  if (asyncify.State.Unwinding !== undefined && asyncify.state === asyncify.State.Unwinding) {
    pendingRewind.current = {stream, offset, length, advanceStream};
    return 0;
  }
  return value;
}

/** Shared Emscripten MEMFS stream_ops.read implementation backed by an Asyncify Content I/O reader. */
export function readAsyncifyRangeContent(args: {
  range: AsyncifyRangeReader; chunkBytes: number; module: AsyncifyHeapModule | undefined;
  asyncify: AsyncifyRuntime | undefined; pendingRewind: {current: PendingAsyncifyRewind | null};
  stream: unknown; buffer: Uint8Array; offset: number; length: number; position: number;
}): number {
  const {range, chunkBytes, module, asyncify, pendingRewind, stream, buffer, offset, length, position} = args;
  if (!Number.isSafeInteger(position) || !Number.isSafeInteger(length) || position < 0 || length < 0) {
    throw new Error("EMULATORJS_CONTENT_FS_BOUNDS");
  }
  const count = Math.min(length, Math.max(0, range.sizeBytes - position));
  if (count === 0) {return 0;}
  if (!range.canSuspend) {return readSyncRange(range, chunkBytes, buffer, offset, count, position);}
  if (!asyncify) {throw new Error("EMULATORJS_CONTENT_FS_UNAVAILABLE");}
  // On rewind the original read has already filled the Wasm buffer. Asyncify
  // must consume its saved return value before any new Content I/O work.
  if (asyncify.state === asyncify.State.Rewinding) {return readRewind(asyncify, pendingRewind, stream, offset, length);}
  let done = 0;
  while (done < count) {
    const size = Math.min(chunkBytes, count - done);
    const result = range.read(position + done, size);
    if (!(result instanceof Uint8Array)) {
      if (asyncify.state !== asyncify.State.Normal) {throw new Error("EMULATORJS_CONTENT_FS_REENTRANT");}
      return suspendRead({range, chunkBytes, module, asyncify, pendingRewind, stream, buffer, offset, length, position, count, done, pending: result, pendingSize: size});
    }
    if (result.byteLength !== size) {throw new Error("EMULATORJS_CONTENT_FS_SHORT_READ");}
    buffer.set(result, offset + done);
    done += size;
  }
  return done;
}
