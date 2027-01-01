import {MAX_FETCH_BYTES, fetchWindow, nextFetchWindow, type FetchPolicy, type FetchWindow} from "./fetch-policy.js";
import {BLOCK_BYTES} from "./source.js";

const MAX_STREAMS_PER_OBJECT = 4;
const MAX_BLOCKS = MAX_FETCH_BYTES / BLOCK_BYTES;
export const SLOW_THROUGHPUT_BYTES_PER_SEC = 75 * 1024;
export const LOW_THROUGHPUT_BYTES_PER_SEC = 150 * 1024;
export const MEDIUM_THROUGHPUT_BYTES_PER_SEC = 400 * 1024;
const SAMPLE_THROUGHPUT_CAP_BYTES_PER_SEC = 1024 * 1024;
const MIN_THROUGHPUT_SAMPLE_BYTES = 16 * 1024;

type SequentialStream = {
  runStart: number;
  runEnd: number;
  lastBlock: number;
  localRun: number;
  windowStart: number;
  windowEnd: number;
  windowBlocks: number;
  prefetchedStart: number;
  prefetchedEnd: number;
  prefetchedBlocks: number;
};

/** Maps measured network throughput to a HoL-safe maximum fetch window in 256 KiB blocks. */
export function throughputWindowBlocks(bytesPerSec: number | null): number {
  if (bytesPerSec === null || !Number.isFinite(bytesPerSec)) {return MAX_BLOCKS;}
  if (bytesPerSec < SLOW_THROUGHPUT_BYTES_PER_SEC) {return 1;}
  if (bytesPerSec < LOW_THROUGHPUT_BYTES_PER_SEC) {return 2;}
  if (bytesPerSec < MEDIUM_THROUGHPUT_BYTES_PER_SEC) {return 4;}
  return MAX_BLOCKS;
}

/** Scales sequential demand windows from baseBlocks up to maxBlocks (default MAX_FETCH_BYTES = 2 MiB). */
export function adaptiveWindowBlocks(runBlocks: number, baseBlocks: number, maxBlocks = MAX_BLOCKS): number {
  const cap = Math.max(1, Math.min(MAX_BLOCKS, maxBlocks));
  const effectiveBase = Math.min(baseBlocks, cap);
  if (effectiveBase >= cap || runBlocks < 4) {return effectiveBase;}
  if (runBlocks < 6) {return Math.min(cap, Math.max(effectiveBase * 2, 2));}
  if (runBlocks < 8) {return Math.min(cap, Math.max(effectiveBase * 4, 4));}
  return cap;
}

function buildSpanWindow(sizeBytes: number, firstBlock: number, targetBlocks: number,
  isUnavailable: (block: number) => boolean, checkFirst = false): FetchWindow | undefined {
  const totalBlocks = Math.ceil(sizeBytes / BLOCK_BYTES);
  if (firstBlock >= totalBlocks || checkFirst && isUnavailable(firstBlock)) {return undefined;}
  const maxCount = Math.min(targetBlocks, totalBlocks - firstBlock);
  let blockCount = 1;
  while (blockCount < maxCount && !isUnavailable(firstBlock + blockCount)) {
    blockCount++;
  }
  const start = firstBlock * BLOCK_BYTES;
  const length = Math.min(blockCount * BLOCK_BYTES, sizeBytes - start);
  return {start, length, firstBlock, blockCount, wholeFile: false};
}

/**
 * Tracks up to four concurrent sequential read streams per object generation so
 * archive-backed engines (such as stored ZIP packages interleaving graphics,
 * scripts, and voice reads) keep 256 KiB random probes while ramping sustained
 * sequential reads smoothly up to 2 MiB windows.
 */
export class AdaptiveWindowTracker {
  private readonly streams = new Map<string, SequentialStream[]>();
  private ewmaBytesPerSec: number | null = null;

  /** Current HoL-safe maximum fetch window in 256 KiB blocks based on measured network throughput. */
  get maxBlocks(): number {
    return throughputWindowBlocks(this.ewmaBytesPerSec);
  }

  /** Current HoL-safe maximum fetch window in bytes. */
  get maxFetchBytes(): number {
    return this.maxBlocks * BLOCK_BYTES;
  }

  /** Records a completed network transfer so Slow 3G links cap window sizes before starving concurrent reads. */
  recordTransfer(networkBytes: number, durationMs: number): void {
    if (!Number.isFinite(networkBytes) || networkBytes < MIN_THROUGHPUT_SAMPLE_BYTES ||
      !Number.isFinite(durationMs) || durationMs <= 0) {return;}
    const sample = Math.min(SAMPLE_THROUGHPUT_CAP_BYTES_PER_SEC, (networkBytes * 1000) / durationMs);
    if (this.ewmaBytesPerSec === null) {
      this.ewmaBytesPerSec = sample;
    } else {
      const alpha = sample < this.ewmaBytesPerSec ? 0.75 : 0.4;
      this.ewmaBytesPerSec = this.ewmaBytesPerSec * (1 - alpha) + sample * alpha;
    }
  }

  deletePrefix(prefix: string): void {
    for (const key of this.streams.keys()) {
      if (key.startsWith(prefix)) {this.streams.delete(key);}
    }
  }

  clear(): void {
    this.streams.clear();
    this.ewmaBytesPerSec = null;
  }

  recordTouch(genKey: string, index: number, baseBlocks: number, joined?: FetchWindow): void {
    const list = this.listFor(genKey);
    const stream = this.findAndPromote(list, index);
    if (!stream) {
      const start = joined ? joined.firstBlock : index;
      const end = joined ? joined.firstBlock + joined.blockCount : index + 1;
      const blocks = joined ? Math.max(baseBlocks, joined.blockCount) : baseBlocks;
      this.pushStream(list, {
        runStart: index, runEnd: index + 1, lastBlock: index, localRun: 1, windowStart: start, windowEnd: end, windowBlocks: blocks,
        prefetchedStart: -1, prefetchedEnd: -1, prefetchedBlocks: 0,
      });
      return;
    }
    stream.localRun = index === stream.lastBlock + 1 ? stream.localRun + 1 : 1;
    stream.lastBlock = index;
    stream.runEnd = Math.max(stream.runEnd, index + 1);
    if (joined) {
      stream.windowStart = joined.firstBlock;
      stream.windowEnd = Math.max(stream.windowEnd, joined.firstBlock + joined.blockCount);
      stream.windowBlocks = Math.max(stream.windowBlocks, joined.blockCount);
    } else if (stream.prefetchedStart >= 0 && index >= stream.prefetchedStart && index < stream.prefetchedEnd) {
      stream.windowStart = stream.prefetchedStart;
      stream.windowEnd = Math.max(stream.windowEnd, stream.prefetchedEnd);
      stream.windowBlocks = Math.max(stream.windowBlocks, stream.prefetchedBlocks);
      stream.prefetchedStart = -1;
      stream.prefetchedEnd = -1;
      stream.prefetchedBlocks = 0;
    } else {
      stream.windowEnd = Math.max(stream.windowEnd, index + 1);
    }
  }

  planDemand(genKey: string, sizeBytes: number, index: number, policy: FetchPolicy,
    isUnavailable: (block: number) => boolean): FetchWindow {
    if (sizeBytes <= policy.smallFileThresholdBytes) {
      return fetchWindow(sizeBytes, index, policy);
    }
    const maxBlocks = this.maxBlocks;
    const cappedPolicy = this.effectivePolicy(policy, maxBlocks);
    const baseBlocks = cappedPolicy.networkWindowBytes / BLOCK_BYTES;
    const list = this.listFor(genKey);
    const stream = this.findAndPromote(list, index);
    if (!stream) {
      const window = fetchWindow(sizeBytes, index, cappedPolicy);
      this.pushStream(list, {
        runStart: index, runEnd: index + 1, lastBlock: index, localRun: 1,
        windowStart: window.firstBlock, windowEnd: window.firstBlock + window.blockCount, windowBlocks: baseBlocks,
        prefetchedStart: -1, prefetchedEnd: -1, prefetchedBlocks: 0,
      });
      return window;
    }
    stream.localRun = index === stream.lastBlock + 1 ? stream.localRun + 1 : 1;
    stream.lastBlock = index;
    stream.runEnd = Math.max(stream.runEnd, index + 1);
    const targetBlocks = adaptiveWindowBlocks(stream.runEnd - stream.runStart, baseBlocks, maxBlocks);
    const window = targetBlocks > baseBlocks
      ? buildSpanWindow(sizeBytes, index, targetBlocks, isUnavailable)!
      : fetchWindow(sizeBytes, index, cappedPolicy);
    stream.windowStart = window.firstBlock;
    stream.windowEnd = Math.max(stream.windowEnd, window.firstBlock + window.blockCount);
    stream.windowBlocks = targetBlocks;
    return window;
  }

  planPrefetch(genKey: string, sizeBytes: number, index: number, policy: FetchPolicy, readEnd: number,
    isUnavailable: (block: number) => boolean): FetchWindow | undefined {
    if (sizeBytes <= policy.smallFileThresholdBytes) {return undefined;}
    const maxBlocks = this.maxBlocks;
    const cappedPolicy = this.effectivePolicy(policy, maxBlocks);
    const baseBlocks = cappedPolicy.networkWindowBytes / BLOCK_BYTES;
    const list = this.streams.get(genKey);
    const stream = list?.find(entry => index >= entry.windowStart && index < entry.windowEnd);
    if (!stream) {
      return baseBlocks === 1 ? undefined : nextFetchWindow(sizeBytes, index, cappedPolicy, readEnd);
    }
    const runBlocks = stream.runEnd - stream.runStart;
    const targetBlocks = adaptiveWindowBlocks(runBlocks, baseBlocks, maxBlocks);
    if (targetBlocks <= baseBlocks && Math.min(stream.windowBlocks, maxBlocks) <= baseBlocks) {
      if (baseBlocks === 1 && runBlocks < 2) {return undefined;}
      return nextFetchWindow(sizeBytes, index, cappedPolicy, readEnd);
    }
    const currentStartBytes = stream.windowStart * BLOCK_BYTES;
    const currentEndBytes = Math.min(sizeBytes, stream.windowEnd * BLOCK_BYTES);
    if (currentEndBytes >= sizeBytes || readEnd <= currentStartBytes + (currentEndBytes - currentStartBytes) / 2) {
      return undefined;
    }
    return buildSpanWindow(sizeBytes, stream.windowEnd, targetBlocks, isUnavailable, true);
  }

  /**
   * Plans a contiguous local persistent-cache read batch so warm sequential reads amortize
   * OPFS handle opens, Web Locks, and IDB range queries while random probes remain single-block.
   */
  planLocalBatch(genKey: string, sizeBytes: number, index: number, maxBlocks: number,
    canInclude: (block: number) => boolean): number[] {
    const totalBlocks = Math.ceil(sizeBytes / BLOCK_BYTES);
    if (maxBlocks <= 1 || index >= totalBlocks) {return [index];}
    const stream = this.streams.get(genKey)?.find(entry => index === entry.lastBlock + 1);
    if (!stream) {return [index];}
    const nextRun = stream.localRun + 1;
    const target = Math.min(maxBlocks, nextRun < 4 ? 4 : MAX_BLOCKS);
    const indices = [index];
    const limit = Math.min(totalBlocks, index + target);
    for (let next = index + 1; next < limit; next++) {
      if (!canInclude(next)) {break;}
      indices.push(next);
    }
    return indices;
  }

  private effectivePolicy(policy: FetchPolicy, maxBlocks: number): FetchPolicy {
    const maxBytes = maxBlocks * BLOCK_BYTES;
    if (policy.networkWindowBytes <= maxBytes) {return policy;}
    return {smallFileThresholdBytes: policy.smallFileThresholdBytes, networkWindowBytes: maxBytes};
  }

  recordPrefetch(genKey: string, index: number, window: FetchWindow): void {
    const list = this.streams.get(genKey);
    const stream = list?.find(entry => index >= entry.windowStart && index < entry.windowEnd);
    if (!stream || window.firstBlock !== stream.windowEnd) {return;}
    stream.prefetchedStart = window.firstBlock;
    stream.prefetchedEnd = window.firstBlock + window.blockCount;
    stream.prefetchedBlocks = window.blockCount;
  }

  private listFor(genKey: string): SequentialStream[] {
    let list = this.streams.get(genKey);
    if (!list) {list = []; this.streams.set(genKey, list);}
    return list;
  }

  private findAndPromote(list: SequentialStream[], index: number): SequentialStream | undefined {
    for (let i = 0; i < list.length; i++) {
      const entry = list[i]!;
      // Only extend a sequential stream when the caller actually reaches the
      // contiguous read frontier (runEnd), not when another concurrent reader
      // jumps directly to an unconsumed window boundary.
      if (index >= entry.runStart && index <= entry.runEnd) {
        if (i > 0) {list.splice(i, 1); list.unshift(entry);}
        return entry;
      }
    }
    return undefined;
  }

  private pushStream(list: SequentialStream[], stream: SequentialStream): void {
    list.unshift(stream);
    if (list.length > MAX_STREAMS_PER_OBJECT) {list.length = MAX_STREAMS_PER_OBJECT;}
  }
}
