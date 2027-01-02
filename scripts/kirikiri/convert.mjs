import {open} from "node:fs/promises";
import {createHash} from "node:crypto";
import {magic, maximumFile, maximumIndex, requireFormat, uint64, chunk, adler32, resourceBytes, sourceHash} from "./bytes.mjs";
import {readXp3} from "./xp3.mjs";
import {resolveFilteredSeed, resolveSeedOnly} from "./resource-format.mjs";
import {selectResourceStage} from "./stages.mjs";

async function writeAll(handle, bytes) {
  for (let at = 0; at < bytes.length;) {
    const {bytesWritten} = await handle.write(bytes, at, bytes.length - at);
    requireFormat(bytesWritten > 0); at += bytesWritten;
  }
}
function record(entry, offset, size, checksum) {
  const name = Buffer.from(entry.name, "utf16le"), info = Buffer.alloc(22), segment = Buffer.alloc(28), adler = Buffer.alloc(4);
  info.writeBigUInt64LE(BigInt(size), 4); info.writeBigUInt64LE(BigInt(size), 12); info.writeUInt16LE(name.length / 2, 20);
  segment.writeBigUInt64LE(BigInt(offset), 4); segment.writeBigUInt64LE(BigInt(size), 12); segment.writeBigUInt64LE(BigInt(size), 20); adler.writeUInt32LE(checksum);
  return chunk("File", Buffer.concat([chunk("info", Buffer.concat([info, name])), chunk("segm", segment), chunk("adlr", adler),
    ...(entry.time ? [chunk("time", entry.time)] : [])]));
}
async function transformed(archive, entry, filter, target, signal) {
  if (archive.format === "xp3-native" && (entry.seedOnly || archive.filterSeedOnly)) {
    requireFormat(filter.verified && (archive.filterSeedOnly ? entry.flags === 0x80000000 : entry.flags === 0 && entry.adler === 0) &&
      !entry.infoSizeCorrection && entry.readable <= 32 * 1024 * 1024, "CHECKSUM_MISMATCH");
    const chunks = [];
    for await (const bytes of resourceBytes(archive.locator, entry, signal)) {chunks.push(bytes);}
    const raw = Buffer.concat(chunks), output = archive.filterSeedOnly ? resolveFilteredSeed(raw, filter, entry.h) : resolveSeedOnly(raw, filter, entry.h);
    requireFormat(!archive.filterSeedOnly || adler32(output) !== entry.adler, "SOURCE_CHANGED");
    await writeAll(target, output);
    return {size: output.length, checksum: adler32(output), sha256: createHash("sha256").update(output).digest("hex"),
      rawSha256: createHash("sha256").update(raw).digest("hex"), sourceIntegrityVerified: false,
      corrections: [archive.filterSeedOnly ? "FILTER_SEED_ONLY" : "REUSED_FILTER_SEED"]};
  }
  const unflaggedStages = archive.unflaggedProtected && entry.flags === 0 && !entry.warningMetadata && !entry.seedOnly && !(entry.size === 0 && entry.adler === 0)
    ? [{id: "clear", apply: bytes => bytes}, ...(filter.stages ?? [{id: filter.kind, apply: filter.rawApply ?? filter.apply}])]
    : null;
  const stage = unflaggedStages ? await selectResourceStage(archive.locator, entry, {stages: unflaggedStages}, signal) :
    filter.stages && entry.flags === 0x80000000 ? await selectResourceStage(archive.locator, entry, filter, signal) : null;
  const apply = entry.warningMetadata ? bytes => bytes : stage?.apply ?? filter.apply;
  const rawHash = createHash("sha256"), decodedHash = createHash("sha256"), outputHash = createHash("sha256");
  let size = 0, checksum = 1, outputSize = 0, outputChecksum = 1;
  async function* decoded() {
    for await (const bytes of resourceBytes(archive.locator, entry, signal)) {
      rawHash.update(bytes); apply(bytes, entry.h, size, entry);
      checksum = adler32(bytes, checksum); decodedHash.update(bytes); size += bytes.length;
      requireFormat(size <= entry.readable); yield bytes;
    }
  }
  for await (const bytes of filter.rewriteResources ? filter.rewriteResources(decoded()) : decoded()) {
    outputSize += bytes.length; outputChecksum = adler32(bytes, outputChecksum); outputHash.update(bytes);
    requireFormat(outputSize <= entry.readable); await writeAll(target, bytes);
  }
  requireFormat(size === entry.readable);
  const corrections = [];
  if (size !== entry.size || entry.segments.reduce((sum, segment) => sum + segment.packed, 0) !== entry.packed) {
    // The parser validated the entire bounded raw metadata representation.
    // This remains an audited correction, never a decoded source checksum pass.
    requireFormat(filter.verified && entry.warningMetadata === true);
    corrections.push("FORMAT_WARNING_SHORT_STREAM");
  }
  if (checksum !== entry.adler && !corrections.length) {
    if (size === 0 && entry.adler === 0 && filter.verified) {
      corrections.push("EMPTY_RESOURCE_ZERO_CHECKSUM");
    } else {
      // Modified CxFilterFS tables can reuse h as a filter seed for different
      // contents. The native reader does not validate it as a decoded checksum.
      // Require the repeated seed structure and an independently validated filter.
      requireFormat(["tiny", "classic"].includes(filter.kind) && entry.seedOnly && filter.verified, "CHECKSUM_MISMATCH");
      corrections.push("REUSED_FILTER_SEED");
    }
  }
  const sourceSha256 = decodedHash.digest("hex"), sha256 = outputHash.digest("hex"), rawSha256 = rawHash.digest("hex");
  requireFormat(!stage || stage.sha256 === sourceSha256 && stage.rawSha256 === rawSha256, "SOURCE_CHANGED");
  const sourceIntegrityVerified = corrections.length === 0;
  if (entry.infoSizeCorrection) {
    requireFormat(sourceIntegrityVerified && checksum === entry.adler, "CHECKSUM_MISMATCH");
    corrections.push("INFO_CHUNK_SIZE");
  }
  requireFormat(sha256 === sourceSha256 || sourceIntegrityVerified, "CHECKSUM_MISMATCH");
  requireFormat(outputSize === size);
  return {size: outputSize, checksum: outputChecksum, sha256, sourceSha256, rawSha256, corrections, sourceIntegrityVerified, ...(stage ? {filterStage: stage.id} : {})};
}
async function verify(path, entries, signal) {
  const handle = await open(path, "r"); let sizeBytes;
  try {sizeBytes = (await handle.stat()).size;} finally {await handle.close();}
  const locator = {path, offset: 0, sizeBytes}, archive = await readXp3(locator, {signal, includePlainEntries: true});
  requireFormat(archive?.format === null && archive.entries.length === entries.length, "OUTPUT_MISMATCH");
  for (let i = 0; i < entries.length; i++) {
    const expected = entries[i], entry = archive.entries[i], digest = createHash("sha256");
    requireFormat(entry.name === expected.name && entry.size === expected.size && entry.adler === expected.checksum && entry.flags === 0, "OUTPUT_MISMATCH");
    let count = 0, checksum = 1;
    for await (const bytes of resourceBytes(locator, entry, signal)) {count += bytes.length; checksum = adler32(bytes, checksum); digest.update(bytes);}
    requireFormat(count === expected.size && checksum === expected.checksum && digest.digest("hex") === expected.sha256, "OUTPUT_MISMATCH");
  }
  return {sizeBytes, sha256: await sourceHash(locator, signal)};
}
/** Stream one protected logical namespace to an ordinary, independently reread XP3. */
export async function convertXp3(archive, file, path, filter, audit, signal) {
  requireFormat(await sourceHash(archive.sourceLocator ?? archive.locator, signal) === file.sha256, "SOURCE_CHANGED");
  const target = await open(path, "wx", 0o600), records = [...(archive.extraIndexChunks ?? [])], expected = [];
  let position = 19, indexSize = records.reduce((sum, bytes) => sum + bytes.length, 0), verifiedEntries = 0, metadataCorrections = 0;
  requireFormat(indexSize <= maximumIndex, "ARCHIVE_LIMIT");
  try {
    await writeAll(target, Buffer.concat([magic, Buffer.alloc(8)]));
    for (const entry of archive.entries) {
      signal?.throwIfAborted();
      requireFormat(position + entry.readable <= maximumFile, "ARCHIVE_LIMIT");
      const result = await transformed(archive, entry, filter, target, signal), item = record(entry, position, result.size, result.checksum);
      records.push(item); indexSize += item.length; requireFormat(indexSize <= maximumIndex, "ARCHIVE_LIMIT");
      expected.push({name: entry.name, ...result}); position += result.size;
      if (result.corrections.length) {metadataCorrections++;} else {verifiedEntries++;}
      await audit({archive: file.logicalKey, kind: "resource", logicalName: entry.name, physicalName: entry.physical,
        sourceSize: entry.size, sourcePackedSize: entry.packed, sourceAdler32: entry.adler, sourceSeed: entry.h, sourceFlags: entry.flags,
        outputSize: result.size, outputAdler32: result.checksum, outputSha256: result.sha256, decodedSourceSha256: result.sourceSha256, rawStreamSha256: result.rawSha256,
        sourceIntegrityVerified: result.sourceIntegrityVerified, infoSizeCorrection: entry.infoSizeCorrection,
        corrections: result.corrections, filterStage: result.filterStage});
    }
    requireFormat(position + 9 + indexSize <= maximumFile, "ARCHIVE_LIMIT");
    await writeAll(target, Buffer.concat([Buffer.from([0]), uint64(indexSize)]));
    for (const bytes of records) {await writeAll(target, bytes);}
    const {bytesWritten} = await target.write(uint64(position), 0, 8, 11); requireFormat(bytesWritten === 8);
    await target.sync();
  } finally {await target.close();}
  for (const entry of archive.omitted) {
    const digest = createHash("sha256"); let count = 0;
    for await (const bytes of resourceBytes(archive.locator, entry, signal)) {count += bytes.length; digest.update(bytes);}
    await audit({archive: file.logicalKey, kind: "physical-only", physicalName: entry.physical, sourceSize: entry.size, readableSize: count,
      sourceFlags: entry.flags, sourceAdler32: entry.adler, rawStreamSha256: digest.digest("hex"), reason: "OUTSIDE_LOGICAL_NAMESPACE"});
  }
  const result = await verify(path, expected, signal);
  requireFormat(await sourceHash(archive.sourceLocator ?? archive.locator, signal) === file.sha256, "SOURCE_CHANGED");
  return {...file, ...result, path, verifiedEntries, metadataCorrections, omittedPhysicalEntries: archive.omitted.length};
}
