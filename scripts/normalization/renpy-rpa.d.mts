import type {Normalizer} from "./pipeline.mjs";
export const renpyCustomRpa: Normalizer;
export function decodeRpaPickle(bytes: Uint8Array): unknown;
export function encodeRpaPickle(entries: Array<[string, Array<[bigint, bigint, Buffer]>]>): Buffer;
export function readRpaArchiveIndex(context: unknown, file: {logicalKey: string; sizeBytes: number}): Promise<{
  locator: unknown;
  entries: Array<{name: string; totalSize: number; segments: Array<{offset: number; bodyLen: number; prefix: Buffer}>}>;
} | null>;
export function readRpaEntryHead(locator: unknown, segments: Array<{offset: number; bodyLen: number; prefix: Buffer}>, limit: number, signal?: AbortSignal): Promise<Buffer>;
export function extractRpaEntryToFile(locator: unknown, segments: Array<{offset: number; bodyLen: number; prefix: Buffer}>, destPath: string, signal?: AbortSignal): Promise<{sizeBytes: number; sha256: string}>;
