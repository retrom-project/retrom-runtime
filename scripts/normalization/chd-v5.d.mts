export const CHD_MAGIC: string;
export const CHD_V5_HEADER_SIZE: number;
export const CHD_METADATA_HEADER_SIZE: number;
export const CHD_MDFLAGS_CHECKSUM: number;
export const CHD_CODEC_ZSTD: number;
export const DVD_METADATA_TAG: number;
export const CDROM_TRACK_METADATA2_TAG: number;
export const COMPRESSION_TYPE_0: number;
export const COMPRESSION_NONE: number;
export const COMPRESSION_SELF: number;

export function crc16Update(crc: number, bytes: Uint8Array): number;
export function crc16(bytes: Uint8Array): number;
export function writeUInt48BE(buf: Uint8Array, offset: number, value: bigint): void;
export function readUInt48BE(buf: Uint8Array, offset: number): bigint;

export function encodeChdV5Map(input: {
  hunkCount: number;
  hunkBytes: number;
  firstOffset: bigint;
  compTypes: Uint8Array;
  lengthsOrRefs: Uint32Array;
  crcs: Uint16Array;
}): {bytes: Buffer; mapCrc: number; lengthBits: number; selfBits: number; endOffset: bigint};

export type ChdV5PreparedMap = {
  firstOffset: bigint;
  expectedCrc: number;
  lengthBits: number;
  selfBits: number;
  parentBits: number;
  rawComp: Uint8Array;
};

export function prepareChdV5CompressedMap(mapBytes: Buffer, hunkCount: number): ChdV5PreparedMap;

export function lookupChdV5MapEntries(
  prepared: ChdV5PreparedMap,
  hunkBytes: number,
  targetHunks: ReadonlySet<number>,
): Map<number, {compression: number; length: number; offset: bigint; crc: number}>;

export function decodeChdV5Map(mapBytes: Buffer, hunkCount: number, hunkBytes: number): {
  firstOffset: bigint;
  mapCrc: number;
  lengthBits: number;
  selfBits: number;
  entries: Array<{compression: number; length: number; offset: bigint; crc: number}>;
};

export class ChdV5StreamWriter {
  constructor(handle: import("node:fs/promises").FileHandle, options?: {
    hunkBytes?: number;
    unitBytes?: number;
    zstdLevel?: number;
    maxOutputBytes?: number;
    signal?: AbortSignal;
  });
  writeHunk(hunkBuffer: Buffer): Promise<void>;
  finalize(input: {
    logicalBytes: bigint;
    rawSha1: Buffer;
    metadataTag: number;
    metadataPayload: Buffer;
  }): Promise<{
    fileSize: number;
    hunkCount: number;
    dedupCount: number;
    mapOffset: bigint;
    metaOffset: bigint;
    rawSha1: string;
    overallSha1: string;
  }>;
}

export function inspectChdV5File(path: string): Promise<{
  fileSize: number;
  version: number;
  compressors: number[];
  logicalBytes: bigint;
  hunkBytes: number;
  unitBytes: number;
  hunkCount: number;
  mapOffset: bigint;
  metaOffset: bigint;
  metadata: Array<{tag: number; flags: number; payload: Buffer}>;
  rawSha1: string;
  overallSha1: string;
  map: ReturnType<typeof decodeChdV5Map>;
  logicalData: Buffer;
}>;
