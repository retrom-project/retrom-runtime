import {abortable, checkSignal, delay, requestScope} from "../content-io/abort.js";
import {ContentIOError} from "../content-io/errors.js";
import {parseContentAddressedRunIndex, readCachedRunIndex, writeCachedRunIndex} from "./project-index-cache.js";
const RETRYABLE_METADATA_STATUSES = new Set([408, 429, 502, 503, 504]);
const MAX_METADATA_RETRIES = 3;
/** Budget preserves the index producer's file-count/path limits, including JSON and URL escaping. */
export function indexByteBudget(maximumFiles: number, maximumPathCodeUnits: number): number {
  const value = Math.max(16 * 1024 * 1024, 65536 + maximumFiles * (18 * maximumPathCodeUnits + 8192));
  if (!Number.isSafeInteger(value) || maximumFiles < 1 || maximumPathCodeUnits < 1) {throw new Error("METADATA_LIMIT_INVALID");}
  return value;
}
class RetryableMetadataError extends Error {
  constructor(readonly original: unknown) {super("METADATA_RETRYABLE");}
}
export async function boundedJson(response: Response, maximum: number, signal?: AbortSignal): Promise<unknown> {
  if (!response.ok || response.redirected || !response.body) {throw new Error("METADATA_UNAVAILABLE");}
  const header = response.headers.get("Content-Length");
  if (header !== null && (!/^\d+$/u.test(header) || Number(header) > maximum)) {
    await response.body.cancel().catch(() => {}); throw new Error("METADATA_SIZE_INVALID");
  }
  const reader = response.body.getReader(), decoder = new TextDecoder("utf-8", {fatal: true}), chunks: string[] = [];
  let consumed = 0;
  try {
    for (;;) {
      const scope = requestScope(signal, 20000);
      let part: ReadableStreamReadResult<Uint8Array>;
      try {
        try {part = await abortable(reader.read(), scope.signal);}
        catch (error) {
          checkSignal(signal);
          if (error instanceof ContentIOError) {throw error;}
          throw new RetryableMetadataError(error);
        }
        checkSignal(signal);
      } finally {scope.dispose();}
      if (part.done) {break;}
      consumed += part.value.byteLength;
      if (consumed > maximum) {throw new Error("METADATA_SIZE_INVALID");}
      chunks.push(decoder.decode(part.value, {stream: true}));
    }
    chunks.push(decoder.decode()); return JSON.parse(chunks.join("")) as unknown;
  } finally {void reader.cancel().catch(() => {}); reader.releaseLock();}
}
async function parseMetadataResponse(response: Response, maximum: number, signal?: AbortSignal): Promise<unknown> {
  if (!response.redirected && RETRYABLE_METADATA_STATUSES.has(response.status)) {
    await response.body?.cancel().catch(() => {});
    throw new RetryableMetadataError(new Error("METADATA_UNAVAILABLE"));
  }
  return await boundedJson(response, maximum, signal);
}
export async function fetchMetadataJson(url: string | URL, maximum: number, signal?: AbortSignal,
  wait: typeof delay = delay): Promise<unknown> {
  const runIndex = parseContentAddressedRunIndex(url);
  if (runIndex) {
    const cached = await readCachedRunIndex(runIndex, maximum, signal);
    if (cached !== null) {return cached;}
  }
  let parsed: unknown;
  for (let attempt = 0; ; attempt++) {
    const scope = requestScope(signal, 20000);
    try {
      let response: Response;
      try {
        response = await abortable(fetch(url, {credentials: "same-origin", redirect: "error", signal: scope.signal}), scope.signal);
      } catch (error) {
        checkSignal(signal);
        if (error instanceof ContentIOError) {throw error;}
        throw new RetryableMetadataError(error);
      } finally {scope.dispose();}
      parsed = await parseMetadataResponse(response, maximum, signal);
      break;
    } catch (error) {
      if (!(error instanceof RetryableMetadataError) || attempt >= MAX_METADATA_RETRIES) {
        throw error instanceof RetryableMetadataError ? error.original : error;
      }
      await wait(Math.min(250 * 2 ** attempt, 1000), signal);
      checkSignal(signal);
    }
  }
  if (runIndex) {await writeCachedRunIndex(runIndex, parsed);}
  return parsed;
}
