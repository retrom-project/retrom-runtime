import type {ContentDiagnostic} from "./session-diagnostics.js";
import type {ContentFetchPolicyV1} from "../../contracts/content-io/v1/content-io.js";
import {fail} from "./errors.js";
import {BLOCK_BYTES, integer, record} from "./source.js";

export const TEMPORARY_BYTES = 16 * 1024 * 1024;
export const CACHE_WRITE_BYTES = 2 * BLOCK_BYTES;
export const OUTPUT_BYTES = 3 * 1024 * 1024;
// Transfer limits are independent of the temporary pool. Whole small files may
// exceed a Range window; both reserve the native tee and stream blocks.
export const MAX_FETCH_BYTES = 2 * 1024 * 1024;
export const MAX_SMALL_FILE_BYTES = 5 * 1024 * 1024;
/** Large WHOLE_ALLOWED files above 4 MiB use 256 KiB persistent Range blocks so mid-stream drops resume cleanly. */
export const RESUMABLE_BLOCK_THRESHOLD_BYTES = 4 * 1024 * 1024;
export const windowScratchBytes = (length: number) => 2 * length + 2 * BLOCK_BYTES;
export type FetchPolicy = ContentFetchPolicyV1;
export type ContentSessionOptions = Readonly<{fetchPolicy?: Partial<FetchPolicy>; onDiagnostic?: (diagnostic: ContentDiagnostic) => void;
  /** On-demand reads are waiting for the network (WAITING) or every waiting read has succeeded again (RESTORED). */
  onNetwork?: (state: import("./network-wait.js").ContentNetworkState) => void;
  /** Foreground on-demand reads have exceeded the slow-load threshold (LOADING) or finished (IDLE). */
  onLoading?: (state: import("./slow-loading.js").ContentLoadingState) => void}>;
export const DEFAULT_FETCH_POLICY: FetchPolicy = Object.freeze({
  smallFileThresholdBytes: MAX_SMALL_FILE_BYTES, networkWindowBytes: MAX_FETCH_BYTES,
});

export function validateFetchPolicy(value: unknown = {}): FetchPolicy {
  if (!record(value) || Object.keys(value).some(key => !Object.hasOwn(DEFAULT_FETCH_POLICY, key))) {fail("SOURCE_INVALID");}
  const smallFileThresholdBytes = Object.hasOwn(value, "smallFileThresholdBytes") ? value.smallFileThresholdBytes : DEFAULT_FETCH_POLICY.smallFileThresholdBytes;
  const networkWindowBytes = Object.hasOwn(value, "networkWindowBytes") ? value.networkWindowBytes : DEFAULT_FETCH_POLICY.networkWindowBytes;
  if (!integer(smallFileThresholdBytes, 0, MAX_SMALL_FILE_BYTES) || !integer(networkWindowBytes, BLOCK_BYTES, MAX_FETCH_BYTES) ||
    networkWindowBytes % BLOCK_BYTES !== 0) {fail("SOURCE_INVALID");}
  return Object.freeze({smallFileThresholdBytes, networkWindowBytes});
}

export type FetchWindow = Readonly<{start: number; length: number; firstBlock: number; blockCount: number; wholeFile: boolean}>;
export function fetchWindow(sizeBytes: number, blockIndex: number, policy: FetchPolicy): FetchWindow {
  if (!integer(sizeBytes, 1) || !integer(blockIndex) || blockIndex > Math.floor((sizeBytes - 1) / BLOCK_BYTES)) {fail("BOUNDS");}
  const wholeFile = sizeBytes <= policy.smallFileThresholdBytes;
  const start = wholeFile ? 0 : Math.floor(blockIndex * BLOCK_BYTES / policy.networkWindowBytes) * policy.networkWindowBytes;
  const length = Math.min(wholeFile ? sizeBytes : policy.networkWindowBytes, sizeBytes - start);
  return {start, length, firstBlock: start / BLOCK_BYTES, blockCount: Math.ceil(length / BLOCK_BYTES), wholeFile};
}

/** Successful demand reads in the second half may fetch only the adjacent window. */
export function nextFetchWindow(sizeBytes: number, blockIndex: number, policy: FetchPolicy,
  readEnd = Math.min(sizeBytes, (blockIndex + 1) * BLOCK_BYTES)): FetchWindow | undefined {
  const current = fetchWindow(sizeBytes, blockIndex, policy);
  const next = current.start + current.length;
  if (current.wholeFile || next >= sizeBytes || readEnd <= current.start + current.length / 2) {return;}
  return fetchWindow(sizeBytes, next / BLOCK_BYTES, policy);
}

export type MissingRange = Readonly<{start: number; length: number}>;
export function missingRanges(window: FetchWindow, present: ReadonlySet<number>): MissingRange[] {
  const result: {start: number; length: number}[] = [];
  for (let relative = 0; relative < window.blockCount; relative++) {
    const index = window.firstBlock + relative;
    if (present.has(index)) {continue;}
    const start = index * BLOCK_BYTES, length = Math.min(BLOCK_BYTES, window.length - relative * BLOCK_BYTES);
    const previous = result.at(-1);
    if (previous && previous.start + previous.length === start && previous.length + length <= MAX_FETCH_BYTES) {previous.length += length;}
    else {result.push({start, length});}
  }
  return result;
}
