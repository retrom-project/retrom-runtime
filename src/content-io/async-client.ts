import type {ContentMessageV1} from "../../contracts/content-io/v1/content-io.js";
import {checkSignal, combineSignals, requestScope} from "./abort.js";
import {PortRPC, wireError} from "./bridge/async.js";
import {base, type Message} from "./bridge/protocol.js";
import {ContentIOError, fail} from "./errors.js";
import {NetworkWait, transientNetworkError} from "./network-wait.js";
import {ReadAccounting, type ReadOrigin} from "./read-accounting.js";
import {parseGroupFiles, type GroupFileEntry} from "./reader-group.js";
import {BlockScheduler} from "./scheduler.js";
import {BLOCK_BYTES, integer, validateReadBounds} from "./source.js";

export type AsyncGroupFileEntry = GroupFileEntry;
export type AsyncGroupContentReaderOptions = {
  files: readonly AsyncGroupFileEntry[];
  port: MessagePort;
  sessionId: string;
  channelId: string;
  epoch: number;
  maxConcurrency?: number;
  timeoutMs?: number;
};
export type AsyncGroupPrefetchOptions = {
  signal?: AbortSignal;
  onBlock?: (blockIndex: number, bytes: Uint8Array, origin: ReadOrigin) => void;
};
export type AsyncGroupContentReader = {
  readInto(fileId: string, offset: number, destination: Uint8Array, signal?: AbortSignal): Promise<number>;
  prefetch(fileId: string, offset: number, length: number, signalOrOptions?: AbortSignal | AsyncGroupPrefetchOptions): Promise<number>;
  close(): void;
  readonly stats: {
    inflight: number;
    queued: number;
    closed: boolean;
    blocksFetched: number;
    memoryHitBytes: number;
    persistentHitBytes: number;
  };
};

type ReadReply = Extract<ContentMessageV1, {type: "READ_OK"}>;

function isAbortSignal(value: unknown): value is AbortSignal {
  return value !== null && typeof value === "object" && "aborted" in value &&
    typeof (value as AbortSignal).addEventListener === "function";
}

function normalizePrefetchOptions(value?: AbortSignal | AsyncGroupPrefetchOptions): AsyncGroupPrefetchOptions {
  if (!value) {return {};}
  return isAbortSignal(value) ? {signal: value} : value;
}

export function createAsyncGroupContentReader(options: AsyncGroupContentReaderOptions): AsyncGroupContentReader {
  const files = parseGroupFiles(options);
  const maxConcurrency = options.maxConcurrency ?? 6;
  const timeoutMs = options.timeoutMs ?? 15000;
  if (!integer(maxConcurrency, 1, 12) || !integer(timeoutMs, 1, 15000) ||
    !options.port || typeof options.port.postMessage !== "function") {
    fail("SOURCE_INVALID");
  }

  const address = {sessionId: options.sessionId, channelId: options.channelId, epoch: options.epoch};
  const controller = new AbortController();
  const accounting = new ReadAccounting();
  const network = new NetworkWait();
  const revokedFiles = new Map<string, ContentIOError>();
  const revokedObjects = new Map<string, ContentIOError>();
  const fileControllers = new Map<string, AbortController>([...files.keys()].map(fileId => [fileId, new AbortController()]));
  let closedError: ContentIOError | undefined;
  let blocksFetched = 0;

  const terminate = (error: ContentIOError) => {
    if (closedError) {return;}
    closedError = error;
    controller.abort(error);
    scheduler.close(error);
    rpc.close(error);
  };

  const handleEvent = (message: Message) => {
    if (message.type === "CHANNEL_CLOSED") {
      terminate(wireError(message.codeNumber));
    } else if (message.type === "FILE_REVOKED") {
      const error = wireError(message.codeNumber);
      revokedFiles.set(message.fileId, error);
      fileControllers.get(message.fileId)?.abort(error);
    } else if (message.type === "OBJECT_REVOKED") {
      const error = wireError(message.codeNumber);
      revokedObjects.set(message.objectKey, error);
      for (const file of files.values()) {
        if (file.objectKey === message.objectKey) {fileControllers.get(file.fileId)?.abort(error);}
      }
    }
  };

  const rpc = new PortRPC(options.port, address, handleEvent, error => terminate(error));
  const scheduler = new BlockScheduler<ReadReply>(message => {
    if (!rpc.stats.closed) {
      try {rpc.send({...base(address, 0), type: "READ_ACK", ackRequestId: message.requestId});} catch {return;}
    }
  }, maxConcurrency);

  const lifecycleError = (file: GroupFileEntry): ContentIOError | undefined =>
    closedError ?? revokedFiles.get(file.fileId) ?? revokedObjects.get(file.objectKey);

  const checkFile = (fileId: string): GroupFileEntry => {
    if (closedError) {throw closedError;}
    const file = files.get(fileId);
    if (!file) {fail("SOURCE_INVALID");}
    const fileError = lifecycleError(file);
    if (fileError) {throw fileError;}
    return file;
  };

  const fetchBlock = async (
    file: GroupFileEntry,
    blockIndex: number,
    signal: AbortSignal,
    consume: (message: ReadReply) => void,
  ): Promise<void> => {
    const offset = blockIndex * BLOCK_BYTES;
    const length = Math.min(BLOCK_BYTES, file.sizeBytes - offset);
    const key = `${file.fileId}:${blockIndex}`;
    const token = {};
    try {
      for (let attempt = 0; ; attempt++) {
        checkFile(file.fileId); checkSignal(signal);
        const scope = requestScope(signal, timeoutMs);
        try {
          await scheduler.consume(key, async (runSignal, progress) => {
            const message = await rpc.request(
              {type: "READ", fileId: file.fileId, offset, length, timeoutMs},
              "READ_OK",
              {
                signal: runSignal,
                timeoutMs,
                cancel: requestId => {
                  if (!rpc.stats.closed) {rpc.send({...base(address, 0), type: "CANCEL", cancelRequestId: requestId});}
                },
                progress: {fileId: file.fileId, advance: progress},
              },
            );
            if (message.fileId !== file.fileId || message.offset !== offset || message.length !== length) {
              terminate(new ContentIOError("RANGE_INVALID"));
              fail("RANGE_INVALID");
            }
            blocksFetched++;
            return message;
          }, consume, {signal: scope.signal, timeoutMs, progress: () => scope.renew()});
          network.leave(token, true);
          return;
        } catch (error) {
          const fatal = lifecycleError(file);
          if (fatal) {throw fatal;}
          if (signal.aborted || !transientNetworkError(error)) {throw error;}
        } finally {scope.dispose();}
        try {
          await network.wait(token, attempt, signal);
        } catch (error) {
          throw lifecycleError(file) ?? error;
        }
      }
    } finally {network.leave(token, false);}
  };

  const runBlocks = async (
    file: GroupFileEntry,
    first: number,
    last: number,
    signal: AbortSignal | undefined,
    consume: (blockIndex: number, message: ReadReply) => void,
  ): Promise<void> => {
    const callController = new AbortController();
    const fileController = fileControllers.get(file.fileId)!;
    const combined = combineSignals([controller.signal, fileController.signal, callController.signal, ...(signal ? [signal] : [])]);
    let next = first;
    let failed: unknown;
    const workers = Math.min(maxConcurrency, last - first + 1);
    const runWorker = async () => {
      while (failed === undefined) {
        checkFile(file.fileId); checkSignal(combined.signal);
        const blockIndex = next++;
        if (blockIndex > last) {return;}
        try {
          await fetchBlock(file, blockIndex, combined.signal, message => consume(blockIndex, message));
        } catch (error) {
          if (failed === undefined) {failed = error; callController.abort(error);}
          throw error;
        }
      }
    };
    try {
      const results = await Promise.allSettled(Array.from({length: workers}, runWorker));
      if (failed !== undefined) {throw failed;}
      for (const result of results) {
        if (result.status === "rejected") {throw result.reason;}
      }
    } finally {combined.dispose();}
  };

  const readInto = async (fileId: string, offset: number, destination: Uint8Array, signal?: AbortSignal): Promise<number> => {
    const file = checkFile(fileId);
    if (!(destination instanceof Uint8Array)) {fail("BOUNDS");}
    const total = destination.byteLength;
    validateReadBounds(file.sizeBytes, offset, total);
    checkSignal(signal);
    if (total === 0) {return 0;}
    const first = Math.floor(offset / BLOCK_BYTES);
    const last = Math.floor((offset + total - 1) / BLOCK_BYTES);
    await runBlocks(file, first, last, signal, (blockIndex, message) => {
      checkFile(file.fileId);
      if (destination.byteLength !== total) {fail("BOUNDS");}
      const blockStart = blockIndex * BLOCK_BYTES;
      const copyStart = Math.max(offset, blockStart);
      const copyEnd = Math.min(offset + total, blockStart + message.length);
      const count = copyEnd - copyStart;
      destination.set(new Uint8Array(message.bytes, copyStart - blockStart, count), copyStart - offset);
      accounting.copied(message.origin, count);
    });
    return total;
  };

  const prefetch = async (
    fileId: string,
    offset: number,
    length: number,
    signalOrOptions?: AbortSignal | AsyncGroupPrefetchOptions,
  ): Promise<number> => {
    const normalized = normalizePrefetchOptions(signalOrOptions);
    const file = checkFile(fileId);
    validateReadBounds(file.sizeBytes, offset, length);
    checkSignal(normalized.signal);
    if (length === 0) {return 0;}
    const first = Math.floor(offset / BLOCK_BYTES);
    const last = Math.floor((offset + length - 1) / BLOCK_BYTES);
    await runBlocks(file, first, last, normalized.signal, (blockIndex, message) => {
      checkFile(file.fileId);
      accounting.copied(message.origin, message.length);
      normalized.onBlock?.(blockIndex, new Uint8Array(message.bytes), message.origin);
    });
    return length;
  };

  const close = () => {
    if (closedError) {return;}
    const reason = new ContentIOError("ABORTED");
    if (!rpc.stats.closed) {
      try {void rpc.request({type: "CLOSE_CHANNEL"}, "CHANNEL_CLOSED").catch(() => undefined);}
      catch {try {rpc.send({...base(address, 1), type: "CLOSE_CHANNEL"});} catch {terminate(reason); return;}}
    }
    terminate(reason);
  };

  return {
    readInto,
    prefetch,
    close,
    get stats() {
      const current = scheduler.stats;
      return {inflight: current.active, queued: current.queued, closed: Boolean(closedError), blocksFetched, ...accounting.counts};
    },
  };
}
