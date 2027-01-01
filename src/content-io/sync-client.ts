import {writeSyncMetrics} from "./sync-metrics.js";
import {ReadAccounting} from "./read-accounting.js";
import {base, parseMessage} from "./bridge/protocol.js";
import {blockingRead, checkSlot, closeSyncBuffer, controls, State, TransientSlotError} from "./bridge/blocking.js";
import {networkRetryDelaysMs} from "./network-wait.js";
import {fail} from "./errors.js";
import {ByteLRU} from "./lru.js";
import {parseGroupFiles, type GroupFileEntry} from "./reader-group.js";
import {BLOCK_BYTES, integer, validateReadBounds} from "./source.js";
export {abi, contractSha256} from "./identity.js";
export {
  createAsyncGroupContentReader,
  type AsyncGroupContentReader,
  type AsyncGroupContentReaderOptions,
  type AsyncGroupFileEntry,
  type AsyncGroupPrefetchOptions,
} from "./async-client.js";
type GroupOptions = {files: readonly GroupFileEntry[]; port: MessagePort; buffer: SharedArrayBuffer;
  sessionId: string; channelId: string; epoch: number; l1BudgetBytes: number};
type Options = GroupFileEntry & Omit<GroupOptions, "files">;

export function createSyncContentReader(options: Options) {
  const group = createSyncGroupContentReader({
    files: [{fileId: options.fileId, objectKey: options.objectKey, sizeBytes: options.sizeBytes}],
    port: options.port, buffer: options.buffer, sessionId: options.sessionId,
    channelId: options.channelId, epoch: options.epoch, l1BudgetBytes: options.l1BudgetBytes,
  });
  return {
    readInto: (offset: number, destination: Uint8Array, timeoutMs = 15000) => group.readInto(options.fileId, offset, destination, timeoutMs),
    tryReadInto: (offset: number, destination: Uint8Array) => group.tryReadInto(options.fileId, offset, destination),
    warmBlock: (blockIndex: number, bytes: Uint8Array) => group.warmBlock(options.fileId, blockIndex, bytes),
    close: () => group.close(),
    get stats() {return group.stats;},
  };
}

export function createSyncGroupContentReader(options: GroupOptions) {
  if (!integer(options.l1BudgetBytes, 0, 2097152)) {fail("SOURCE_INVALID");}
  const files = parseGroupFiles(options);
  const control = controls(options.buffer), cache = new ByteLRU(options.l1BudgetBytes);
  const address = {sessionId: options.sessionId, channelId: options.channelId, epoch: options.epoch};
  let sequence = 0;
  const accounting = new ReadAccounting();
  const report = () => writeSyncMetrics(control, {...accounting.counts, cacheBytesL1: cache.byteLength, peakCacheBytesL1: cache.peakByteLength});
  const key = (objectKey: string, index: number) => `${objectKey}:${index}`;
  const check = () => {try {checkSlot(control, options.epoch);} catch (error) {cache.clear(); report(); throw error;}};
  const requireFile = (fileId: string) => {const file = files.get(fileId); if (!file) {fail("SOURCE_INVALID");} return file;};
  const warmBlock = (fileId: string, blockIndex: number, bytes: Uint8Array): boolean => {
    check(); const file = requireFile(fileId);
    if (!integer(blockIndex) || file.sizeBytes === 0 || blockIndex > Math.floor((file.sizeBytes - 1) / BLOCK_BYTES)) {fail("BOUNDS");}
    const expectedLength = Math.min(BLOCK_BYTES, file.sizeBytes - blockIndex * BLOCK_BYTES);
    if (!(bytes instanceof Uint8Array) || bytes.byteLength !== expectedLength) {fail("LENGTH_MISMATCH");}
    const stored = cache.put(key(file.objectKey, blockIndex), bytes);
    report();
    return stored;
  };
  const tryReadInto = (fileId: string, offset: number, destination: Uint8Array): number | null => {
    check(); const file = requireFile(fileId); validateReadBounds(file.sizeBytes, offset, destination.length);
    if (destination.length === 0) {return 0;}
    const first = Math.floor(offset / BLOCK_BYTES), last = Math.floor((offset + destination.length - 1) / BLOCK_BYTES);
    for (let index = first; index <= last; index++) {if (!cache.has(key(file.objectKey, index), Math.min(BLOCK_BYTES, file.sizeBytes - index * BLOCK_BYTES))) {return null;}}
    for (let written = 0; written < destination.length;) {
      const position = offset + written, within = position % BLOCK_BYTES, length = Math.min(BLOCK_BYTES - within, destination.length - written);
      cache.copyInto(key(file.objectKey, Math.floor(position / BLOCK_BYTES)), within, destination.subarray(written, written + length)); written += length;
    }
    accounting.copied("MEMORY", destination.length); report(); return destination.length;
  };
  const fetchBlock = (file: GroupFileEntry, index: number, within: number, target: Uint8Array, timeoutMs: number) => {
    const length = Math.min(BLOCK_BYTES, file.sizeBytes - index * BLOCK_BYTES);
    for (let attempt = 0; ; attempt++) {
      if (sequence >= 2147483647) {closeSyncBuffer(options.buffer, 14); cache.clear(); fail("CAPACITY_EXCEEDED");}
      const id = ++sequence;
      try {
        blockingRead({buffer: options.buffer, epoch: options.epoch, requestId: id, length, timeoutMs,
          send: () => options.port.postMessage({...base(address, id), type: "READ", fileId: file.fileId, offset: index * BLOCK_BYTES, length, timeoutMs}),
          acknowledge: () => options.port.postMessage({...base(address, 0), type: "SLOT_FREE", completedRequestId: id}),
          cancel: () => options.port.postMessage({...base(address, 0), type: "CANCEL", cancelRequestId: id}),
          consume: (bytes, origin) => {check(); cache.put(key(file.objectKey, index), bytes); target.set(bytes.subarray(within, within + target.length)); accounting.copied(origin, target.length); report();}});
        return;
      } catch (error) {
        if (!(error instanceof TransientSlotError)) {throw error;}
        Atomics.wait(control, 0, State.IDLE, networkRetryDelaysMs[Math.min(attempt, networkRetryDelaysMs.length - 1)]);
        check();
      }
    }
  };
  /**
   * `timeoutMs` bounds network inactivity. The consumer adds a short watchdog grace so the service answers first;
   * a transient network failure waits and retries the block instead of closing the channel.
   */
  const readInto = (fileId: string, offset: number, destination: Uint8Array, timeoutMs = 15000): number => {
    check(); const file = requireFile(fileId); validateReadBounds(file.sizeBytes, offset, destination.length);
    if (!integer(timeoutMs, 1, 15000)) {fail("BOUNDS");}
    for (let written = 0; written < destination.length;) {
      check(); const position = offset + written, index = Math.floor(position / BLOCK_BYTES), within = position % BLOCK_BYTES;
      const count = Math.min(destination.length - written, BLOCK_BYTES - within), target = destination.subarray(written, written + count);
      if (cache.copyInto(key(file.objectKey, index), within, target)) {accounting.copied("MEMORY", count); report();}
      else {fetchBlock(file, index, within, target, timeoutMs);}
      written += count;
    }
    report(); return destination.length;
  };
  const close = () => {
    const alreadyClosed = Atomics.load(control, 6) !== 0; closeSyncBuffer(options.buffer); cache.clear(); report();
    try {if (!alreadyClosed) {options.port.postMessage({...base(address, ++sequence), type: "CLOSE_CHANNEL"});}} finally {options.port.close();}
  };
  options.port.onmessage = ({data}: MessageEvent<unknown>) => {
    try {if (parseMessage(data, address).type === "CHANNEL_CLOSED") {cache.clear(); report(); options.port.close();}}
    catch {closeSyncBuffer(options.buffer, 17); cache.clear(); report(); options.port.close();}
  };
  options.port.start();
  return {readInto, tryReadInto, warmBlock, close, get stats() {return {lruBytes: cache.byteLength, peakLruBytes: cache.peakByteLength, ...accounting.counts};}};
}
