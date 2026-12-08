import type {FileHandle} from "node:fs/promises";
export function readEmbeddedPE(handle: FileHandle, size: number, signal?: AbortSignal): Promise<{
  bytes: Buffer; sourceOffset: number; sizeBytes: number;
} | null>;
export function restoreVirtualBoxPE(handle: FileHandle, size: number, signal?: AbortSignal): Promise<{
  bytes: Buffer; evidence: Record<string, unknown>;
} | null>;
