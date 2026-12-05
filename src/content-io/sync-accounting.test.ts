// @vitest-environment node
import {readSyncMetrics} from "./sync-metrics.js";
import {expect, it, vi} from "vitest";
import {createSyncContentReader, createSyncGroupContentReader} from "./sync-client.js";
import {createSyncBuffer, controls, controlBytes, State} from "./bridge/blocking.js";
import {BLOCK_BYTES as B} from "./source.js";
it("[IO-23] UNIT/sync-logical-hits attributes logical slices to their service origin and flushes cumulative totals on close", () => {
  const pair = new MessageChannel(), buffer = createSyncBuffer(1), control = controls(buffer);
  const sent = vi.spyOn(pair.port1, "postMessage").mockImplementation(message => {
    if (message.type !== "READ") {return;}
    Atomics.store(control, 8, message.offset === 0 ? 2 : 1);
    Atomics.store(control, 4, message.length); Atomics.store(control, 0, State.OK);
  });
  const reader = createSyncContentReader({buffer, port: pair.port1, fileId: crypto.randomUUID(), objectKey: "a".repeat(64),
    sizeBytes: 4 * B, sessionId: crypto.randomUUID(), channelId: crypto.randomUUID(), epoch: 1, l1BudgetBytes: 2 * B});
  try {
    expect(reader.readInto(7, new Uint8Array(13))).toBe(13);
    expect(reader.readInto(11, new Uint8Array(17))).toBe(17);
    expect(reader.tryReadInto(15, new Uint8Array(19))).toBe(19);
    expect(reader.tryReadInto(B - 1, new Uint8Array(2))).toBeNull();
    expect(reader.readInto(B + 3, new Uint8Array(23))).toBe(23);
    reader.close();
    expect(readSyncMetrics(control)).toMatchObject({memoryHitBytes: 59, persistentHitBytes: 13, cacheBytesL1: 0, peakCacheBytesL1: 2 * B});
    expect(sent.mock.calls.at(-1)?.[0].type).toBe("CLOSE_CHANNEL");
  } finally {pair.port1.close(); pair.port2.close();}
});

it("shares one sync channel and L1 ByteLRU across multiple files without cross-file collisions", () => {
  const pair = new MessageChannel(), buffer = createSyncBuffer(1), control = controls(buffer);
  const fileA = crypto.randomUUID(), fileB = crypto.randomUUID();
  let reads = 0;
  vi.spyOn(pair.port1, "postMessage").mockImplementation(message => {
    if (message.type !== "READ") {return;}
    reads++;
    new Uint8Array(buffer, controlBytes, message.length).fill(message.fileId === fileA ? 0x41 : 0x42);
    Atomics.store(control, 8, 2);
    Atomics.store(control, 4, message.length); Atomics.store(control, 0, State.OK);
  });
  const group = createSyncGroupContentReader({buffer, port: pair.port1, sessionId: crypto.randomUUID(), channelId: crypto.randomUUID(),
    epoch: 1, l1BudgetBytes: 2 * B, files: [
      {fileId: fileA, objectKey: "a".repeat(64), sizeBytes: 2 * B},
      {fileId: fileB, objectKey: "b".repeat(64), sizeBytes: 2 * B},
    ]});
  try {
    const outA = new Uint8Array(8), outB = new Uint8Array(8), hitA = new Uint8Array(8);
    expect(group.readInto(fileA, 0, outA)).toBe(8);
    expect(group.readInto(fileB, 0, outB)).toBe(8);
    expect(reads).toBe(2);
    expect(outA.every(b => b === 0x41)).toBe(true);
    expect(outB.every(b => b === 0x42)).toBe(true);
    expect(group.tryReadInto(fileA, 4, hitA)).toBe(8);
    expect(hitA.every(b => b === 0x41)).toBe(true);
    expect(group.readInto(fileB, 4, outB)).toBe(8);
    expect(reads).toBe(2);
    group.close();
  } finally {pair.port1.close(); pair.port2.close();}
});
