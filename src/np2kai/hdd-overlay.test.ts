import {describe, expect, it} from "vitest";
import {NP2HddOverlay} from "./hdd-overlay.js";
import {diskName} from "./disk.js";
import {decodeOverlayState, decodeState, encodeOverlayState, encodeState, np2StateBlockSize} from "./state.js";
import type {ContentReaderV1} from "../../contracts/content-io/v1/content-io.js";

function makeBaseHdi(sizeBytes: number): Uint8Array {
  const bytes = new Uint8Array(sizeBytes);
  const view = new DataView(bytes.buffer);
  const body = sizeBytes - 4096;
  view.setUint32(8, 4096, true);
  view.setUint32(12, body, true);
  view.setUint32(16, 512, true);
  view.setUint32(20, 16, true);
  view.setUint32(24, 4, true);
  view.setUint32(28, body / (512 * 16 * 4), true);
  for (let i = 4096; i < sizeBytes; i++) {bytes[i] = (i * 13 + 7) & 0xff;}
  return bytes;
}

function makeReader(bytes: Uint8Array, syncAvailable = false): ContentReaderV1 & {asyncReads: number} {
  let asyncReads = 0;
  return {
    abi: "content-io-v1",
    id: "reader-hdi",
    sizeBytes: bytes.byteLength,
    async *stream() {yield bytes;},
    get asyncReads() {return asyncReads;},
    tryReadInto(offset, out) {
      if (!syncAvailable) {return null;}
      out.set(bytes.subarray(offset, offset + out.byteLength));
      return out.byteLength;
    },
    async readInto(offset, out) {
      asyncReads++;
      out.set(bytes.subarray(offset, offset + out.byteLength));
      return out.byteLength;
    },
    async close() {},
  };
}

describe("NP2kai sparse 64 KiB CoW overlay and NP2STATE wire compatibility", () => {
  it("probes HDI and D88 disk names from a 4096-byte header prefix + totalBytes", () => {
    const hdi = makeBaseHdi(4096 + 512 * 16 * 4 * 8);
    expect(diskName(hdi.subarray(0, 4096), hdi.byteLength)).toBe("game.hdi");

    const d88 = new Uint8Array(688);
    d88[27] = 0x20;
    new DataView(d88.buffer).setUint32(28, 1261568, true);
    expect(diskName(d88, 1261568)).toBe("game.d88");
  });

  it("handles sync/async clean reads, partial and full-block CoW writes, and bit-exact NP2STATE roundtrip", async () => {
    const base = makeBaseHdi(4096 + 512 * 16 * 4 * 8); // 266,240 B (> 4 blocks of 64 KiB)
    const digest = "c".repeat(64);
    const reader = makeReader(base, false);
    const overlay = new NP2HddOverlay(reader, base.byteLength);

    // Partial write inside block 1 triggers 1 async CoW base read
    const patch1 = Uint8Array.of(0xde, 0xad, 0xbe, 0xef);
    await overlay.write(np2StateBlockSize + 100, patch1);
    expect(overlay.dirtyBlocks.has(np2StateBlockSize)).toBe(true);
    expect(reader.asyncReads).toBe(1);

    // Full-block overwrite on block 2 requires ZERO network reads
    const fullBlock = new Uint8Array(np2StateBlockSize).fill(0x77);
    const syncRes = overlay.write(2 * np2StateBlockSize, fullBlock);
    expect(syncRes).toBeUndefined();
    expect(reader.asyncReads).toBe(1);

    // Cross-block read spanning block 1 (dirty) and block 2 (dirty) resolves synchronously
    const cross = overlay.read(np2StateBlockSize + np2StateBlockSize - 2, 4);
    expect(cross).toBeInstanceOf(Uint8Array);
    expect(Array.from(cross as Uint8Array)).toEqual([
      base[2 * np2StateBlockSize - 2],
      base[2 * np2StateBlockSize - 1],
      0x77,
      0x77,
    ]);

    // Encode via sparse overlay and verify BIT-FOR-BIT parity with full-disk encodeState/decodeState
    const expectedDisk = base.slice();
    expectedDisk.set(patch1, np2StateBlockSize + 100);
    expectedDisk.set(fullBlock, 2 * np2StateBlockSize);
    const stateBin = Uint8Array.of(1, 2, 3, 4, 5);
    const overlayEncoded = encodeOverlayState(digest, base.byteLength, overlay.dirtyBlocks, stateBin);
    const fullEncoded = encodeState(digest, base, expectedDisk, stateBin);
    expect(Array.from(overlayEncoded)).toEqual(Array.from(fullEncoded));

    // Decode into a fresh overlay with ZERO base disk fetches
    const decoded = decodeOverlayState(overlayEncoded, digest, base.byteLength);
    expect(Array.from(decoded.state)).toEqual([1, 2, 3, 4, 5]);
    const restoredReader = makeReader(base, false);
    const restored = new NP2HddOverlay(restoredReader, base.byteLength, decoded.dirtyBlocks);
    expect(Array.from(restored.read(np2StateBlockSize + 100, 4) as Uint8Array)).toEqual([0xde, 0xad, 0xbe, 0xef]);
    expect(Array.from(restored.read(2 * np2StateBlockSize, 3) as Uint8Array)).toEqual([0x77, 0x77, 0x77]);
    expect(restoredReader.asyncReads).toBe(0);

    // Legacy decodeState also decodes overlayEncoded identically
    const legacyDecoded = decodeState(overlayEncoded, digest, base);
    expect(Array.from(legacyDecoded.disk)).toEqual(Array.from(expectedDisk));
  });
});
