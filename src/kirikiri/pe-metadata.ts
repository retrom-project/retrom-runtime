import type {ContentReaderV1} from "../../contracts/content-io/v1/content-io.js";

export type KirikiriMetadataFile = {path: string; reader: Pick<ContentReaderV1, "sizeBytes" | "readInto">};
export type KirikiriPeMetadata = {
  resourceRva: number;
  resourceBytes: Uint8Array | null;
  imageEnd: number;
  read: (offset: number, length: number) => Promise<Uint8Array>;
};
type ResourceMatcher = (id: number | null, name: string | null) => boolean;

export const MAXIMUM_KIRIKIRI_METADATA_FILES = 16;
export const MAXIMUM_KIRIKIRI_RESOURCE_BYTES = 1024 * 1024;
const utf16Decoder = new TextDecoder("utf-16le", {fatal: true});

export function requireKirikiriMetadataValid(value: unknown): asserts value {
  if (!value) {throw new Error("KIRIKIRI_ENGINE_METADATA_INVALID");}
}

export function peView(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export function decodeUtf16Le(bytes: Uint8Array): string {
  return utf16Decoder.decode(bytes);
}

export async function readBoundedFileRange(
  file: KirikiriMetadataFile,
  offset: number,
  length: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  signal?.throwIfAborted();
  requireKirikiriMetadataValid(offset >= 0 && length > 0 && offset + length <= file.reader.sizeBytes);
  const bytes = new Uint8Array(length);
  requireKirikiriMetadataValid(await file.reader.readInto(offset, bytes, signal) === length);
  signal?.throwIfAborted();
  return bytes;
}

// Read PE headers and optional resource section through bounded Content I/O
// readers. Executables are parsed strictly as data and are never executed.
export async function readKirikiriPeMetadata(
  file: KirikiriMetadataFile,
  signal?: AbortSignal,
  baseOffset = 0,
): Promise<KirikiriPeMetadata | null> {
  const available = file.reader.sizeBytes - baseOffset;
  const read = (offset: number, length: number) => readBoundedFileRange(file, baseOffset + offset, length, signal);
  if (baseOffset < 0 || available < 64) {return null;}
  const dos = peView(await read(0, 64));
  if (dos.getUint16(0, true) !== 0x5a4d) {return null;}
  const peAt = dos.getUint32(60, true);
  requireKirikiriMetadataValid(peAt >= 64 && peAt <= 1024 * 1024);
  const pe = peView(await read(peAt, 24));
  const count = pe.getUint16(6, true), optional = pe.getUint16(20, true);
  requireKirikiriMetadataValid(pe.getUint32(0, true) === 0x4550 && count > 0 && count <= 96 && optional >= 120 && optional <= 512);
  const header = peView(await read(peAt + 24, optional + count * 40));
  const magic = header.getUint16(0, true);
  requireKirikiriMetadataValid(magic === 0x10b || magic === 0x20b);
  const directories = magic === 0x10b ? 96 : 112;
  requireKirikiriMetadataValid(optional >= directories + 24);
  const hasResourceDirectory = header.getUint32(directories - 4, true) >= 3;
  const rva = hasResourceDirectory ? header.getUint32(directories + 16, true) : 0;
  const length = hasResourceDirectory ? header.getUint32(directories + 20, true) : 0;
  if (rva && length) {requireKirikiriMetadataValid(length <= MAXIMUM_KIRIKIRI_RESOURCE_BYTES);}
  const headerEnd = peAt + 24 + header.byteLength;
  const {matches, imageEnd} = inspectSections(header, optional, count, rva, length, headerEnd, available);
  if (!rva || !length) {return {resourceRva: 0, resourceBytes: null, imageEnd: baseOffset + imageEnd, read};}
  requireKirikiriMetadataValid(matches.length === 1);
  return {resourceRva: rva, resourceBytes: await read(matches[0]!, length), imageEnd: baseOffset + imageEnd, read};
}

function inspectSections(
  header: DataView,
  optional: number,
  count: number,
  rva: number,
  length: number,
  headerEnd: number,
  fileSize: number,
) {
  const matches: number[] = [];
  let imageEnd = headerEnd;
  for (let i = 0; i < count; i++) {
    const at = optional + i * 40, address = header.getUint32(at + 12, true);
    const size = header.getUint32(at + 16, true), offset = header.getUint32(at + 20, true);
    if (size > 0 && offset >= headerEnd && offset + size <= fileSize) {
      imageEnd = Math.max(imageEnd, offset + size);
    }
    if (rva && length && rva >= address && rva - address + length <= size) {
      requireKirikiriMetadataValid(offset >= headerEnd && offset + size <= fileSize);
      matches.push(offset + rva - address);
    }
  }
  return {matches, imageEnd};
}

function readResourceEntryKey(bytes: Uint8Array, resource: DataView, rawId: number): {id: number | null; name: string | null} {
  if (!(rawId & 0x80000000)) {return {id: rawId, name: null};}
  const nameOffset = rawId & 0x7fffffff;
  requireKirikiriMetadataValid(nameOffset + 2 <= bytes.length);
  const chars = resource.getUint16(nameOffset, true);
  requireKirikiriMetadataValid(nameOffset + 2 + chars * 2 <= bytes.length);
  return {id: null, name: decodeUtf16Le(bytes.subarray(nameOffset + 2, nameOffset + 2 + chars * 2))};
}

export function walkKirikiriPeResources(
  bytes: Uint8Array,
  resourceRva: number,
  options: {matchType: ResourceMatcher; matchName: ResourceMatcher; maxLeafBytes: number; onLeaf: (leaf: Uint8Array) => void},
): void {
  const resource = peView(bytes), visited = new Set<number>();
  let entries = 0;
  function directory(offset: number, depth: number) {
    requireKirikiriMetadataValid(depth <= 2 && !visited.has(offset) && offset + 16 <= bytes.length);
    visited.add(offset);
    const count = resource.getUint16(offset + 12, true) + resource.getUint16(offset + 14, true);
    entries += count;
    requireKirikiriMetadataValid(entries <= 256 && offset + 16 + count * 8 <= bytes.length);
    for (let i = 0; i < count; i++) {
      const at = offset + 16 + i * 8, rawId = resource.getUint32(at, true), next = resource.getUint32(at + 4, true);
      if (depth === 0) {
        const key = readResourceEntryKey(bytes, resource, rawId);
        if (!options.matchType(key.id, key.name)) {continue;}
      } else if (depth === 1) {
        const key = readResourceEntryKey(bytes, resource, rawId);
        if (!options.matchName(key.id, key.name)) {continue;}
      }
      if (next & 0x80000000) {
        directory(next & 0x7fffffff, depth + 1);
      } else {
        requireKirikiriMetadataValid(depth === 2 && next + 16 <= bytes.length);
        const data = resource.getUint32(next, true) - resourceRva, size = resource.getUint32(next + 4, true);
        requireKirikiriMetadataValid(data >= 0 && size > 0 && size <= options.maxLeafBytes && data + size <= bytes.length);
        options.onLeaf(bytes.subarray(data, data + size));
      }
    }
  }
  directory(0, 0);
}
