// @vitest-environment node
import {afterEach, describe, expect, it} from "vitest";
import {createHash} from "node:crypto";
import {mkdtemp, mkdir, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {runNormalization} from "../scripts/normalization/pipeline.mjs";
import {cxFilterFS} from "../scripts/kirikiri/normalize.mjs";
import {inlineCrypt, inlinePE} from "./kirikiri-inline-fixture.js";
import {tinyPE} from "./kirikiri-pe-fixture.js";

const roots: string[] = [];
afterEach(async () => {await Promise.all(roots.splice(0).map(p => rm(p, {recursive: true, force: true})));});

function adler32(data: Uint8Array): number {
  let s1 = 1, s2 = 0;
  for (const b of data) {s1 = (s1 + b) % 65521; s2 = (s2 + s1) % 65521;}
  return ((s2 << 16) | s1) >>> 0;
}

function makeChunk(fourcc: string, body: Uint8Array): Buffer {
  const head = Buffer.alloc(12);
  head.write(fourcc, 0, 4, "ascii");
  head.writeBigUInt64LE(BigInt(body.length), 4);
  return Buffer.concat([head, body]);
}

function buildArchive(entries: Array<{name: string; payload: Buffer; encrypted?: boolean}>, eliF = false): Buffer {
  const sig = Buffer.from([0x58, 0x50, 0x33, 0x0d, 0x0a, 0x20, 0x0a, 0x1a, 0x8b, 0x67, 0x01]);
  const blobs: Buffer[] = [], fileRows: Buffer[] = [];
  let pos = 19;
  for (const entry of entries) {
    const seed = adler32(entry.payload);
    const stored = entry.encrypted ? inlineCrypt(Buffer.from(entry.payload), seed) : Buffer.from(entry.payload);
    const u16 = Buffer.from(entry.name, "utf16le");
    const info = Buffer.alloc(22);
    info.writeUInt32LE(entry.encrypted ? 0x80000000 : 0, 0);
    info.writeBigUInt64LE(BigInt(stored.length), 4);
    info.writeBigUInt64LE(BigInt(stored.length), 12);
    info.writeUInt16LE(u16.length / 2, 20);
    const segm = Buffer.alloc(28);
    segm.writeBigUInt64LE(BigInt(pos), 4);
    segm.writeBigUInt64LE(BigInt(stored.length), 12);
    segm.writeBigUInt64LE(BigInt(stored.length), 20);
    const adlr = Buffer.alloc(4);
    adlr.writeUInt32LE(seed, 0);
    if (eliF) {
      const logical = Buffer.from("ok.tjs", "utf16le");
      const meta = Buffer.alloc(6);
      meta.writeUInt32LE(seed, 0); meta.writeUInt16LE(logical.length / 2, 4);
      fileRows.push(makeChunk("eliF", Buffer.concat([meta, logical])));
    }
    fileRows.push(makeChunk("File", Buffer.concat([
      makeChunk("info", Buffer.concat([info, u16])),
      makeChunk("segm", segm),
      makeChunk("adlr", adlr),
    ])));
    blobs.push(stored);
    pos += stored.length;
  }
  const idx = Buffer.concat(fileRows);
  const idxOff = Buffer.alloc(8); idxOff.writeBigUInt64LE(BigInt(pos), 0);
  const idxLen = Buffer.alloc(8); idxLen.writeBigUInt64LE(BigInt(idx.length), 0);
  return Buffer.concat([sig, idxOff, ...blobs, Buffer.from([0]), idxLen, idx]);
}

function readEntryNames(xp3: Buffer): string[] {
  const indexPos = Number(xp3.readBigUInt64LE(11));
  const indexLen = Number(xp3.readBigUInt64LE(indexPos + 1));
  const names: string[] = [];
  for (let at = indexPos + 9; at < indexPos + 9 + indexLen;) {
    const fileLen = Number(xp3.readBigUInt64LE(at + 4));
    const end = at + 12 + fileLen;
    for (let sub = at + 12; sub < end;) {
      const tag = xp3.toString("ascii", sub, sub + 4);
      const len = Number(xp3.readBigUInt64LE(sub + 4));
      if (tag === "info") {
        expect(xp3.readUInt32LE(sub + 12)).toBe(0);
        names.push(xp3.toString("utf16le", sub + 12 + 22, sub + 12 + len));
      }
      sub += 12 + len;
    }
    at = end;
  }
  return names;
}

describe("XP3 embedded-NUL corrupt filename handling", () => {
  it("omits embedded-NUL corrupt entries in ordinary native XP3s and rejects them in CxFilterFS", async () => {
    const root = await mkdtemp(join(tmpdir(), "krkr-corrupt-name-")); roots.push(root);
    const outputRoot = join(root, "out"); await mkdir(outputRoot);
    const valid = [
      {name: "startup.tjs", payload: Buffer.from("System.title = 'ok';\r\n".repeat(4)), encrypted: true},
      {name: "config.tjs", payload: Buffer.from("global.lang = 'zh';\r\n".repeat(4)), encrypted: true},
      {name: "scene.ks", payload: Buffer.from("*start\r\nHello\r\n".repeat(4)), encrypted: true},
    ];
    const xp3Bytes = buildArchive([...valid, {name: "junk\0\0tail", payload: Buffer.from("garbage"), encrypted: false}]);
    const tpmBytes = inlinePE();
    const xp3Path = join(root, "patch.xp3"), tpmPath = join(root, "filter.tpm");
    await writeFile(xp3Path, xp3Bytes);
    await writeFile(tpmPath, tpmBytes);

    const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
    const result = await runNormalization({
      platformId: "kirikiri",
      files: [
        {logicalKey: "patch.xp3", name: "patch.xp3", sizeBytes: xp3Bytes.length, sha256: sha(xp3Bytes)},
        {logicalKey: "plugin/filter.tpm", name: "filter.tpm", sizeBytes: tpmBytes.length, sha256: sha(tpmBytes)},
      ],
      locators: {
        "patch.xp3": {path: xp3Path, offset: 0, sizeBytes: xp3Bytes.length},
        "plugin/filter.tpm": {path: tpmPath, offset: 0, sizeBytes: tpmBytes.length},
      },
      outputRoot,
    }, [cxFilterFS]);

    expect(result.normalization).toMatchObject({archiveCount: 1, verifiedEntries: 3});
    expect(result.normalization?.details).toContainEqual(expect.objectContaining({
      code: "OUTSIDE_LOGICAL_NAMESPACE", file: "patch.xp3",
    }));
    const outBuf = await readFile(result.files.find(f => f.logicalKey === "patch.xp3")!.path!);
    expect(readEntryNames(outBuf).sort()).toEqual(["config.tjs", "scene.ks", "startup.tjs"]);

    // CxFilterFS archives must still fail closed on embedded-NUL physical names
    const badCx = buildArchive([{name: "bad\0name", payload: Buffer.from("payload"), encrypted: false}], true);
    const badPath = join(root, "bad.xp3"), tinyPath = join(root, "tiny.tpm"), badOut = join(root, "bad-out");
    const tiny = tinyPE();
    await mkdir(badOut);
    await writeFile(badPath, badCx);
    await writeFile(tinyPath, tiny);
    await expect(runNormalization({
      platformId: "kirikiri",
      files: [
        {logicalKey: "data.xp3", name: "data.xp3", sizeBytes: badCx.length, sha256: sha(badCx)},
        {logicalKey: "plugin/tiny.tpm", name: "tiny.tpm", sizeBytes: tiny.length, sha256: sha(tiny)},
      ],
      locators: {
        "data.xp3": {path: badPath, offset: 0, sizeBytes: badCx.length},
        "plugin/tiny.tpm": {path: tinyPath, offset: 0, sizeBytes: tiny.length},
      },
      outputRoot: badOut,
    }, [cxFilterFS])).rejects.toThrow("RUNTIME_KIRIKIRI_ARCHIVE_INVALID");
  });
});
