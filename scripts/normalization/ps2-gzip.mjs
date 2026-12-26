import {createHash} from "node:crypto";
import {mkdir, open, rm} from "node:fs/promises";
import {dirname, join} from "node:path";
import {Transform} from "node:stream";
import {createGunzip} from "node:zlib";
import {contentStream, openContent} from "../runtime-host-content.mjs";
import {requireLocator, safePath} from "../runtime-archive-input.mjs";
import {
  CDROM_TRACK_METADATA2_TAG,
  ChdV5StreamWriter,
  DVD_METADATA_TAG,
} from "./chd-v5.mjs";

const GZIP_MIN_BYTES = 18;
const GZIP_MAGIC_0 = 0x1f;
const GZIP_MAGIC_1 = 0x8b;
const GZIP_METHOD_DEFLATE = 0x08;
const GZIP_RESERVED_FLAGS = 0xe0;

const DVD_SECTOR_BYTES = 2048;
const DVD_HUNK_BYTES = 8 * DVD_SECTOR_BYTES; // 16 KiB (8 DVD sectors)
const CD_INPUT_SECTOR_BYTES = 2352;
const CD_UNIT_BYTES = 2448; // 2352 raw sector + 96 subcode bytes
const CD_HUNK_BYTES = 8 * CD_UNIT_BYTES; // 19,584 bytes (8 CD frames)
const MIN_ISO_SECTORS = 17;
const GEOMETRY_PROBE_BYTES = MIN_ISO_SECTORS * CD_INPUT_SECTOR_BYTES; // 39,984 bytes
const MAX_UNCOMPRESSED_BYTES = 9 * 1024 ** 3; // covers up to DVD-9 dual layer (~8.54 GB)
const MAX_OUTPUT_BYTES = 8 * 1024 ** 3;
const HASH_READ_BYTES = 256 * 1024;
const ISO_CD001 = Buffer.from("CD001", "ascii");
const CD_SYNC_HEADER = Buffer.from([0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00]);

const NON_GZIP_CONTAINER_RE = /\.(?:chd|cso|zso)$/iu;

function hasIsoPvdMarker(buffer, sectorBytes, userOffset) {
  const typeOffset = 16 * sectorBytes + userOffset;
  return buffer.length >= typeOffset + 6 &&
    buffer[typeOffset] === 0x01 &&
    buffer.subarray(typeOffset + 1, typeOffset + 6).equals(ISO_CD001);
}

function hasCdSyncHeader(buffer) {
  const sector16 = 16 * CD_INPUT_SECTOR_BYTES;
  return buffer.length >= sector16 + CD_SYNC_HEADER.length &&
    buffer.subarray(sector16, sector16 + CD_SYNC_HEADER.length).equals(CD_SYNC_HEADER);
}

export function detectPs2DiscGeometry(prefix) {
  if (hasIsoPvdMarker(prefix, DVD_SECTOR_BYTES, 0)) {
    return {
      kind: "dvd",
      inputSectorBytes: DVD_SECTOR_BYTES,
      unitBytes: DVD_SECTOR_BYTES,
      hunkBytes: DVD_HUNK_BYTES,
    };
  }
  if (hasCdSyncHeader(prefix) && hasIsoPvdMarker(prefix, CD_INPUT_SECTOR_BYTES, 24)) {
    return {
      kind: "cd-mode2-raw",
      trackType: "MODE2_RAW",
      inputSectorBytes: CD_INPUT_SECTOR_BYTES,
      unitBytes: CD_UNIT_BYTES,
      hunkBytes: CD_HUNK_BYTES,
    };
  }
  if (hasCdSyncHeader(prefix) && hasIsoPvdMarker(prefix, CD_INPUT_SECTOR_BYTES, 16)) {
    return {
      kind: "cd-mode1-raw",
      trackType: "MODE1_RAW",
      inputSectorBytes: CD_INPUT_SECTOR_BYTES,
      unitBytes: CD_UNIT_BYTES,
      hunkBytes: CD_HUNK_BYTES,
    };
  }
  return null;
}

export function rewritePs2GzipLogicalKey(logicalKey) {
  const slash = logicalKey.lastIndexOf("/");
  const dir = slash >= 0 ? logicalKey.slice(0, slash + 1) : "";
  const base = logicalKey.slice(dir.length);
  const withoutGz = base.replace(/\.gz$/iu, "");
  const stem = withoutGz.replace(/\.(?:iso|bin|img)$/iu, "");
  if (!stem || stem === "." || stem === "..") {
    throw new Error("RUNTIME_PS2_GZIP_INVALID");
  }
  const outputKey = `${dir}${stem}.chd`;
  if (!safePath(outputKey)) {
    throw new Error("RUNTIME_NORMALIZATION_OUTPUT_INVALID");
  }
  return outputKey;
}

async function readHead(locator, length) {
  const handle = await openContent(locator);
  try {
    const buf = Buffer.alloc(length);
    const {bytesRead} = await handle.read(buf, 0, length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

function isGzipHeader(head) {
  return head.length >= 4 &&
    head[0] === GZIP_MAGIC_0 &&
    head[1] === GZIP_MAGIC_1 &&
    head[2] === GZIP_METHOD_DEFLATE &&
    (head[3] & GZIP_RESERVED_FLAGS) === 0;
}

async function probe(context) {
  if (context.platformId !== "ps2" || context.files.length !== 1) {return [];}
  const file = context.files[0];
  const hasGzExtension = /\.gz$/iu.test(file.logicalKey);
  if (!hasGzExtension && NON_GZIP_CONTAINER_RE.test(file.logicalKey)) {return [];}

  const locator = requireLocator(context, file);
  if (hasGzExtension) {
    if (file.sizeBytes < GZIP_MIN_BYTES) {throw new Error("RUNTIME_PS2_GZIP_INVALID");}
    const head = await readHead(locator, 4);
    if (!isGzipHeader(head)) {throw new Error("RUNTIME_PS2_GZIP_INVALID");}
  } else {
    if (file.sizeBytes < GZIP_MIN_BYTES) {return [];}
    const head = await readHead(locator, 4);
    if (!isGzipHeader(head)) {return [];}
  }

  const outputKey = rewritePs2GzipLogicalKey(file.logicalKey);
  return [{
    format: "ps2-gzip-chd",
    claims: [file.logicalKey],
    outputs: [outputKey],
    file,
    outputKey,
  }];
}

async function hashAndStatFile(path, signal) {
  const handle = await open(path, "r");
  try {
    const info = await handle.stat();
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(HASH_READ_BYTES);
    let position = 0;
    while (position < info.size) {
      signal?.throwIfAborted();
      const {bytesRead} = await handle.read(buffer, 0, Math.min(buffer.length, info.size - position), position);
      if (!bytesRead) {throw new Error("RUNTIME_NORMALIZATION_OUTPUT_INVALID");}
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    return {sizeBytes: info.size, sha256: hash.digest("hex")};
  } finally {
    await handle.close();
  }
}

function createDiscAssembler(geometry, writer) {
  const rawSha1 = createHash("sha1");
  const hunkBuf = Buffer.alloc(geometry.hunkBytes);
  let hunkFill = 0;
  let totalRawBytes = 0;

  if (geometry.kind === "dvd") {
    return {
      async push(chunk) {
        let pos = 0;
        while (pos < chunk.length) {
          const take = Math.min(chunk.length - pos, geometry.hunkBytes - hunkFill);
          chunk.copy(hunkBuf, hunkFill, pos, pos + take);
          hunkFill += take;
          pos += take;
          totalRawBytes += take;
          if (hunkFill === geometry.hunkBytes) {
            rawSha1.update(hunkBuf);
            await writer.writeHunk(hunkBuf);
            hunkFill = 0;
          }
        }
      },
      async finish() {
        if (totalRawBytes < MIN_ISO_SECTORS * DVD_SECTOR_BYTES || totalRawBytes % DVD_SECTOR_BYTES !== 0) {
          throw new Error("RUNTIME_PS2_GZIP_INVALID");
        }
        if (hunkFill > 0) {
          rawSha1.update(hunkBuf.subarray(0, hunkFill));
          hunkBuf.fill(0, hunkFill);
          await writer.writeHunk(hunkBuf);
          hunkFill = 0;
        }
        return {
          logicalBytes: BigInt(totalRawBytes),
          rawSha1: rawSha1.digest(),
          metadataTag: DVD_METADATA_TAG,
          metadataPayload: Buffer.from([0x00]),
          totalRawBytes,
        };
      },
    };
  }

  const sectorBuf = Buffer.allocUnsafe(CD_INPUT_SECTOR_BYTES);
  let sectorFill = 0;
  let totalFrames = 0;
  let frameInHunk = 0;
  const zeroUnit = Buffer.alloc(CD_UNIT_BYTES);

  const emitUnit = async (rawSectorOrNull) => {
    const destOffset = frameInHunk * CD_UNIT_BYTES;
    if (rawSectorOrNull) {
      rawSectorOrNull.copy(hunkBuf, destOffset, 0, CD_INPUT_SECTOR_BYTES);
      hunkBuf.fill(0, destOffset + CD_INPUT_SECTOR_BYTES, destOffset + CD_UNIT_BYTES);
    } else {
      zeroUnit.copy(hunkBuf, destOffset);
    }
    rawSha1.update(hunkBuf.subarray(destOffset, destOffset + CD_UNIT_BYTES));
    frameInHunk++;
    if (frameInHunk === 8) {
      await writer.writeHunk(hunkBuf);
      frameInHunk = 0;
    }
  };

  return {
    async push(chunk) {
      let pos = 0;
      while (pos < chunk.length) {
        const take = Math.min(chunk.length - pos, CD_INPUT_SECTOR_BYTES - sectorFill);
        chunk.copy(sectorBuf, sectorFill, pos, pos + take);
        sectorFill += take;
        pos += take;
        totalRawBytes += take;
        if (sectorFill === CD_INPUT_SECTOR_BYTES) {
          sectorFill = 0;
          totalFrames++;
          await emitUnit(sectorBuf);
        }
      }
    },
    async finish() {
      if (sectorFill !== 0 || totalFrames < MIN_ISO_SECTORS) {
        throw new Error("RUNTIME_PS2_GZIP_INVALID");
      }
      const paddedFrames = Math.ceil(totalFrames / 4) * 4;
      for (let i = totalFrames; i < paddedFrames; i++) {
        await emitUnit(null);
      }
      if (frameInHunk > 0) {
        hunkBuf.fill(0, frameInHunk * CD_UNIT_BYTES);
        await writer.writeHunk(hunkBuf);
        frameInHunk = 0;
      }
      const trackMeta = `TRACK:1 TYPE:${geometry.trackType} SUBTYPE:NONE FRAMES:${totalFrames} PREGAP:0 PGTYPE:MODE1 PGSUB:NONE POSTGAP:0\0`;
      return {
        logicalBytes: BigInt(paddedFrames) * BigInt(CD_UNIT_BYTES),
        rawSha1: rawSha1.digest(),
        metadataTag: CDROM_TRACK_METADATA2_TAG,
        metadataPayload: Buffer.from(trackMeta, "ascii"),
        totalRawBytes,
      };
    },
  };
}

/**
 * Stream-convert a single PS2 gzipped disc image into a seekable CHD v5 (`zstd`)
 * image compatible with both PCSX2 and Play!.
 */
export async function convertPs2GzipToChd({
  locator, expectedSourceSha256, outputPath, signal, zstdLevel = 3, dvdHunkBytes = DVD_HUNK_BYTES,
}) {
  await mkdir(dirname(outputPath), {recursive: true});
  const handle = await open(outputPath, "wx", 0o600);
  const rawSource = contentStream(locator, {signal});
  const sourceHash = expectedSourceSha256 ? createHash("sha256") : null;
  const tap = sourceHash
    ? new Transform({
      highWaterMark: 65536,
      transform(chunk, _encoding, callback) {
        sourceHash.update(chunk);
        callback(null, chunk);
      },
    })
    : null;
  const gunzip = createGunzip({highWaterMark: 65536});
  let sourceError = null;
  const forwardError = err => {
    sourceError ??= err;
    gunzip.destroy(err);
  };
  rawSource.on("error", forwardError);
  if (tap) {
    tap.on("error", forwardError);
    rawSource.pipe(tap).pipe(gunzip);
  } else {
    rawSource.pipe(gunzip);
  }

  try {
    const probeChunks = [];
    let probeLength = 0;
    let totalUncompressed = 0;
    let writer = null;
    let assembler = null;
    let geometry = null;

    const startWriter = async (prefix) => {
      const detected = detectPs2DiscGeometry(prefix);
      if (!detected) {throw new Error("RUNTIME_PS2_GZIP_INVALID");}
      geometry = detected.kind === "dvd" ? {...detected, hunkBytes: dvdHunkBytes} : detected;
      writer = new ChdV5StreamWriter(handle, {
        hunkBytes: geometry.hunkBytes,
        unitBytes: geometry.unitBytes,
        zstdLevel,
        maxOutputBytes: MAX_OUTPUT_BYTES,
        signal,
      });
      await writer.init();
      assembler = createDiscAssembler(geometry, writer);
      await assembler.push(prefix);
    };

    try {
      for await (const chunk of gunzip) {
        signal?.throwIfAborted();
        totalUncompressed += chunk.length;
        if (totalUncompressed > MAX_UNCOMPRESSED_BYTES) {
          throw new Error("RUNTIME_PS2_GZIP_LIMIT");
        }
        if (!assembler) {
          probeChunks.push(chunk);
          probeLength += chunk.length;
          if (probeLength >= GEOMETRY_PROBE_BYTES) {
            const prefix = Buffer.concat(probeChunks, probeLength);
            probeChunks.length = 0;
            await startWriter(prefix);
          }
        } else {
          await assembler.push(chunk);
        }
      }
    } catch (error) {
      if (sourceError) {throw sourceError;}
      if (signal?.aborted) {throw signal.reason;}
      if (/^RUNTIME_[A-Z0-9_]+$/u.test(error?.message ?? "")) {throw error;}
      throw new Error("RUNTIME_PS2_GZIP_INVALID", {cause: error});
    }

    if (sourceError) {throw sourceError;}
    signal?.throwIfAborted();
    if (gunzip.bytesWritten !== locator.sizeBytes) {
      throw new Error("RUNTIME_PS2_GZIP_INVALID");
    }
    if (sourceHash && sourceHash.digest("hex") !== expectedSourceSha256) {
      throw new Error("RUNTIME_CONTENT_CHANGED");
    }

    if (!assembler) {
      if (probeLength < MIN_ISO_SECTORS * DVD_SECTOR_BYTES) {
        throw new Error("RUNTIME_PS2_GZIP_INVALID");
      }
      const prefix = Buffer.concat(probeChunks, probeLength);
      probeChunks.length = 0;
      await startWriter(prefix);
    }

    const finished = await assembler.finish();
    const chdResult = await writer.finalize({
      logicalBytes: finished.logicalBytes,
      rawSha1: finished.rawSha1,
      metadataTag: finished.metadataTag,
      metadataPayload: finished.metadataPayload,
    });
    await handle.close();

    const {sizeBytes, sha256} = await hashAndStatFile(outputPath, signal);
    if (sizeBytes !== chdResult.fileSize) {throw new Error("RUNTIME_NORMALIZATION_OUTPUT_INVALID");}
    return {
      sizeBytes,
      sha256,
      geometry: geometry.kind,
      uncompressedBytes: finished.totalRawBytes,
      hunkCount: chdResult.hunkCount,
      dedupCount: chdResult.dedupCount,
      rawSha1: chdResult.rawSha1,
      overallSha1: chdResult.overallSha1,
    };
  } catch (error) {
    rawSource.destroy();
    tap?.destroy();
    gunzip.destroy();
    await handle.close().catch(() => {});
    await rm(outputPath, {force: true}).catch(() => {});
    throw error;
  } finally {
    rawSource.destroy();
    tap?.destroy();
    gunzip.destroy();
  }
}

async function convert(context, plan) {
  const locator = requireLocator(context, plan.file);
  const outputPath = join(context.outputRoot, plan.outputKey);
  const result = await convertPs2GzipToChd({
    locator,
    expectedSourceSha256: plan.file.sha256,
    outputPath,
    signal: context.signal,
  });
  return {
    files: [{
      logicalKey: plan.outputKey,
      name: plan.outputKey.split("/").at(-1),
      path: outputPath,
      sizeBytes: result.sizeBytes,
      sha256: result.sha256,
    }],
    summary: {
      archiveCount: 1,
      verifiedEntries: result.hunkCount,
      details: [{
        code: "PS2_GZIP_TO_CHD",
        file: plan.file.logicalKey,
        member: plan.outputKey,
        sourceSha256: plan.file.sha256,
        outputSha256: result.sha256,
        sourceSize: plan.file.sizeBytes,
        outputSize: result.sizeBytes,
      }],
    },
  };
}

export const ps2GzipChd = Object.freeze({
  id: "ps2-gzip-chd",
  phase: "resource",
  version: 1,
  priority: 100,
  platforms: ["ps2"],
  formats: ["ps2-gzip-chd"],
  probe,
  convert,
});
