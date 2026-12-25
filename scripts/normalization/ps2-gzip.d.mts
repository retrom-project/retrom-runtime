import type {Normalizer} from "./pipeline.mjs";
import type {HostContentLocator} from "../runtime-host-content.mjs";

export function detectPs2DiscGeometry(prefix: Uint8Array): {
  kind: "dvd" | "cd-mode2-raw" | "cd-mode1-raw";
  trackType?: "MODE2_RAW" | "MODE1_RAW";
  inputSectorBytes: number;
  unitBytes: number;
  hunkBytes: number;
} | null;

export function rewritePs2GzipLogicalKey(logicalKey: string): string;

export function convertPs2GzipToChd(options: {
  locator: HostContentLocator;
  expectedSourceSha256?: string;
  outputPath: string;
  signal?: AbortSignal;
  zstdLevel?: number;
  dvdHunkBytes?: number;
}): Promise<{
  sizeBytes: number;
  sha256: string;
  geometry: "dvd" | "cd-mode2-raw" | "cd-mode1-raw";
  uncompressedBytes: number;
  hunkCount: number;
  dedupCount: number;
  rawSha1: string;
  overallSha1: string;
}>;

export const ps2GzipChd: Normalizer;
