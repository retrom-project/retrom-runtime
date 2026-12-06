import type {Normalizer} from "./pipeline.mjs";
import type {FileHandle} from "node:fs/promises";
export const enigmaVirtualBox: Normalizer;
type VirtualRow = {name: string; offset: number; sizeBytes: number; stored: number; compressed: boolean};
export function virtualBoxPE(handle: FileHandle, size: number, signal?: AbortSignal): Promise<{
  masks: string[]; internal: {base: number; size: number}; evidence: Record<string, unknown>;
} | null>;
export function virtualBoxTree(handle: FileHandle, sourceSize: number, base: number, size: number, signal?: AbortSignal): Promise<{
  rows: VirtualRow[]; timestamp: number; metadataBytes: number;
} | null>;
export function virtualBoxResource(handle: FileHandle, size: number, row: VirtualRow, signal?: AbortSignal): AsyncGenerator<Buffer>;
