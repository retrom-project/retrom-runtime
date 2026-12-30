import {MAX_FETCH_BYTES, fetchWindow, nextFetchWindow, type FetchPolicy, type FetchWindow} from "./fetch-policy.js";
import {BLOCK_BYTES} from "./source.js";

const MAX_STREAMS_PER_OBJECT = 4;
const MAX_BLOCKS = MAX_FETCH_BYTES / BLOCK_BYTES;

type SequentialStream = {
  runStart: number;
  runEnd: number;
  windowStart: number;
  windowEnd: number;
  windowBlocks: number;
  prefetchedStart: number;
  prefetchedEnd: number;
  prefetchedBlocks: number;
};

/** Scales sequential demand windows from baseBlocks up to MAX_FETCH_BYTES (2 MiB). */
export function adaptiveWindowBlocks(runBlocks: number, baseBlocks: number): number {
  if (baseBlocks >= MAX_BLOCKS || runBlocks < 4) {return baseBlocks;}
  if (runBlocks < 6) {return Math.min(MAX_BLOCKS, Math.max(baseBlocks * 2, 2));}
  if (runBlocks < 8) {return Math.min(MAX_BLOCKS, Math.max(baseBlocks * 4, 4));}
  return MAX_BLOCKS;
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

  deletePrefix(prefix: string): void {
    for (const key of this.streams.keys()) {
      if (key.startsWith(prefix)) {this.streams.delete(key);}
    }
  }

  clear(): void {
    this.streams.clear();
  }

  recordTouch(genKey: string, index: number, baseBlocks: number, joined?: FetchWindow): void {
    const list = this.listFor(genKey);
    const stream = this.findAndPromote(list, index);
    if (!stream) {
      const start = joined ? joined.firstBlock : index;
      const end = joined ? joined.firstBlock + joined.blockCount : index + 1;
      const blocks = joined ? Math.max(baseBlocks, joined.blockCount) : baseBlocks;
      this.pushStream(list, {
        runStart: index, runEnd: index + 1, windowStart: start, windowEnd: end, windowBlocks: blocks,
        prefetchedStart: -1, prefetchedEnd: -1, prefetchedBlocks: 0,
      });
      return;
    }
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
    const baseBlocks = policy.networkWindowBytes / BLOCK_BYTES;
    const list = this.listFor(genKey);
    const stream = this.findAndPromote(list, index);
    if (!stream) {
      const window = fetchWindow(sizeBytes, index, policy);
      this.pushStream(list, {
        runStart: index, runEnd: index + 1,
        windowStart: window.firstBlock, windowEnd: window.firstBlock + window.blockCount, windowBlocks: baseBlocks,
        prefetchedStart: -1, prefetchedEnd: -1, prefetchedBlocks: 0,
      });
      return window;
    }
    stream.runEnd = Math.max(stream.runEnd, index + 1);
    const targetBlocks = adaptiveWindowBlocks(stream.runEnd - stream.runStart, baseBlocks);
    const window = targetBlocks > baseBlocks
      ? buildSpanWindow(sizeBytes, index, targetBlocks, isUnavailable)!
      : fetchWindow(sizeBytes, index, policy);
    stream.windowStart = window.firstBlock;
    stream.windowEnd = Math.max(stream.windowEnd, window.firstBlock + window.blockCount);
    stream.windowBlocks = targetBlocks;
    return window;
  }

  planPrefetch(genKey: string, sizeBytes: number, index: number, policy: FetchPolicy, readEnd: number,
    isUnavailable: (block: number) => boolean): FetchWindow | undefined {
    if (sizeBytes <= policy.smallFileThresholdBytes) {return undefined;}
    const baseBlocks = policy.networkWindowBytes / BLOCK_BYTES;
    const list = this.streams.get(genKey);
    const stream = list?.find(entry => index >= entry.windowStart && index < entry.windowEnd);
    if (!stream) {
      return baseBlocks === 1 ? undefined : nextFetchWindow(sizeBytes, index, policy, readEnd);
    }
    const runBlocks = stream.runEnd - stream.runStart;
    const targetBlocks = adaptiveWindowBlocks(runBlocks, baseBlocks);
    if (targetBlocks <= baseBlocks && stream.windowBlocks <= baseBlocks) {
      if (baseBlocks === 1 && runBlocks < 2) {return undefined;}
      return nextFetchWindow(sizeBytes, index, policy, readEnd);
    }
    const currentStartBytes = stream.windowStart * BLOCK_BYTES;
    const currentEndBytes = Math.min(sizeBytes, stream.windowEnd * BLOCK_BYTES);
    if (currentEndBytes >= sizeBytes || readEnd <= currentStartBytes + (currentEndBytes - currentStartBytes) / 2) {
      return undefined;
    }
    return buildSpanWindow(sizeBytes, stream.windowEnd, targetBlocks, isUnavailable, true);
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
