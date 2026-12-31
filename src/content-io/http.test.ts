// @vitest-environment node
import {afterEach, expect, it, vi} from "vitest";
import {fetchRangeBlock, fetchWholeStream, fetchWholeWindow, blockRange, type ContentObjectState} from "./http.js";
import {validateSource} from "./source.js";
import type {ContentSourceV1} from "../../contracts/content-io/v1/content-io.js";
import {hashStream} from "./bounded-stream.js";
const origin = "https://example.test", sha = "a".repeat(64), etag = `"sha256-${sha}"`;
function source(patch: Partial<ContentSourceV1> = {}): ContentSourceV1 {
  return validateSource({identity: {kind: "FILE_SHA256", sha256: sha}, sizeBytes: 1, url: `${origin}/game`, purpose: "GAME",
    transport: "RANGE_REQUIRED", etagPolicy: "EXPECTED_SHA256", contentLengthPolicy: "EXACT_IF_PRESENT",  ...patch},
  {storageOrigin: origin, allowedOrigins: [origin]});
}
const state = (): ContentObjectState => ({generation: "generation", revoked: false, pinnedEtag: null});
function response(headers: Record<string, string | null | undefined> = {}, status = 206, body: BodyInit | null = new Uint8Array([17])) {
  const combined = new Headers({ETag: etag, "Content-Range": "bytes 0-0/1", "Content-Length": "1"});
  for (const [key, value] of Object.entries(headers)) {if (value === null || value === undefined) {combined.delete(key);} else {combined.set(key, value);}}
  const result = new Response(body, {status, headers: combined});
  Object.defineProperty(result, "url", {value: `${origin}/game`});
  return result;
}
const read = (result: Response, input = source(), object = state()) => fetchRangeBlock(input, object, 0, undefined, 15000,
  {fetch: async () => result});
afterEach(() => vi.useRealTimers());

it.each(["br", "gzip"])("accepts browser-decoded %s only for fully hashed whole core assets", async (encoding) => {
  const input = source({purpose: "CORE_ASSET", etagPolicy: "NONE_FULL_SHA256", transport: "WHOLE_ALLOWED"});
  const fetch = async () => response({"Content-Encoding": encoding, "Content-Length": "19"}, 200);
  expect(await hashStream(fetchWholeStream(input, state(), undefined, {fetch}))).toMatchObject({sizeBytes: 1});
  await expect(hashStream(fetchWholeStream(source({transport: "WHOLE_ALLOWED"}), state(), undefined, {fetch})))
    .rejects.toThrow("CONTENT_IO_RANGE_INVALID");
  await expect(read(response({"Content-Encoding": encoding}), source({purpose: "CORE_ASSET", etagPolicy: "IMMUTABLE_ASSET"})))
    .rejects.toThrow("CONTENT_IO_RANGE_INVALID");
  for (const body of [new Uint8Array(), new Uint8Array(2)]) {
    await expect(hashStream(fetchWholeStream(input, state(), undefined,
      {fetch: async () => response({"Content-Encoding": encoding, "Content-Length": "19"}, 200, body)})))
      .rejects.toThrow("CONTENT_IO_LENGTH_MISMATCH");
  }
});

it("[IO-14] UNIT/transport rejects missing strong ETag before accepting project bytes", async () => {
  const result = response({ETag: null}), getReader = vi.spyOn(result.body!, "getReader");
  await expect(read(result, source({identity: {kind: "INDEX_ENTRY", projectDigest: sha, logicalPath: "game.dat"}, etagPolicy: "PIN_STRONG"})))
    .rejects.toThrow("CONTENT_IO_IDENTITY_CHANGED");
  expect(getReader).not.toHaveBeenCalled();
});
it("[IO-11] UNIT/transport refuses whole fallback before reading or allocating a whole object", async () => {
  const result = response({}, 200), getReader = vi.spyOn(result.body!, "getReader"), cancel = vi.spyOn(result.body!, "cancel");
  await expect(read(result)).rejects.toThrow("CONTENT_IO_RANGE_UNSUPPORTED");
  expect(getReader).not.toHaveBeenCalled(); expect(cancel).toHaveBeenCalledOnce();
});
it.each(["bytes 1-1/1", "bytes 0-1/1", "bytes 0-0/2", "bytes 0-0/*", "bytes 0-0/1 garbage", "Bytes 0-0/1", "bytes  0-0/1"])(
  "[IO-12] UNIT/transport rejects malformed Content-Range %s", async (value) => {
    await expect(read(response({"Content-Range": value}))).rejects.toThrow("CONTENT_IO_RANGE_INVALID");
  });
it("[IO-13] UNIT/transport [X-03] UNIT/transport rejects short and long bodies and waits for actual EOF", async () => {
  await expect(read(response({}, 206, new Uint8Array()))).rejects.toThrow("CONTENT_IO_LENGTH_MISMATCH");
  await expect(read(response({}, 206, new Uint8Array([17, 18])))).rejects.toThrow("CONTENT_IO_LENGTH_MISMATCH");
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({start(controller) {controller.enqueue(new Uint8Array([17]));}, cancel});
  const result = response({}, 206, body);
  await expect(fetchRangeBlock(source(), state(), 0, undefined, 10, {fetch: async () => result})).rejects.toThrow("CONTENT_IO_TIMEOUT");
  expect(cancel).toHaveBeenCalledOnce(); expect(result.body!.locked).toBe(false);
});
it.each([null, `W/${etag}`, '"changed"'])("[IO-14] UNIT/transport rejects ETag %s", async (value) => {
  await expect(read(response({ETag: value}))).rejects.toThrow("CONTENT_IO_IDENTITY_CHANGED");
});
it("[IO-14] UNIT/transport pins a single INDEX_ENTRY representation across simultaneous first reads", async () => {
  const input = source({identity: {kind: "INDEX_ENTRY", projectDigest: sha, logicalPath: "game.dat"}, etagPolicy: "PIN_STRONG"});
  const object = state();
  const results = await Promise.allSettled([read(response({ETag: '"one"'}), input, object), read(response({ETag: '"two"'}), input, object)]);
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response({ETag: '"one"'}));
  await fetchRangeBlock(input, object, 0, undefined, 15000, {fetch});
  expect(fetch.mock.calls[0]?.[1]).toMatchObject({headers: {"If-Match": '"one"'}});
});
it("[IO-15] UNIT/transport enforces exact Content-Length only when the profile requires it", async () => {
  expect(await read(response({"Content-Length": null}))).toEqual(new Uint8Array([17]));
  await expect(read(response({"Content-Length": null}), source({contentLengthPolicy: "REQUIRED_EXACT"}))).rejects.toThrow("CONTENT_IO_LENGTH_MISMATCH");
  for (const value of ["", "2", "1, 1", "-1", "1e0", "9007199254740992"]) {
    await expect(read(response({"Content-Length": value}))).rejects.toThrow("CONTENT_IO_LENGTH_MISMATCH");
  }
});
it("[IO-16] UNIT/transport [X-02] UNIT/transport rejects 416, multipart, compressed and redirected representations", async () => {
  await expect(read(response({}, 416))).rejects.toThrow("CONTENT_IO_RANGE_INVALID");
  for (const headers of [{"Content-Type": "multipart/byteranges; boundary=x"}, {"Content-Encoding": "gzip"}]) {
    await expect(read(response(headers))).rejects.toThrow("CONTENT_IO_RANGE_INVALID");
  }
  const redirected = response(); Object.defineProperty(redirected, "redirected", {value: true});
  await expect(read(redirected)).rejects.toThrow("CONTENT_IO_SOURCE_INVALID");
});
it("[IO-17] UNIT/transport rejects unplanned 200 responses regardless of file size", async () => {
  await expect(read(response({}, 200), source())).rejects.toThrow("CONTENT_IO_RANGE_UNSUPPORTED");
  await expect(read(response({}, 200), source({sizeBytes: 262145, }))).rejects.toThrow("CONTENT_IO_RANGE_UNSUPPORTED");
});
it("[IO-20] UNIT/transport streams whole files within the declared byte length", async () => {
  const stream = fetchWholeStream(source({transport: "WHOLE_ALLOWED"}), state(), undefined, {fetch: async () => response({}, 200)});
  expect(await hashStream(stream)).toMatchObject({sizeBytes: 1});
  await expect(hashStream(fetchWholeStream(source(), state()))).rejects.toThrow("CONTENT_IO_SOURCE_INVALID");
  for (const status of [206, 204, 304]) {
    await expect(hashStream(fetchWholeStream(source({transport: "WHOLE_ALLOWED"}), state(), undefined,
      {fetch: async () => response({}, status, status === 206 ? new Uint8Array([17]) : null)}))).rejects.toThrow("CONTENT_IO_RANGE_INVALID");
  }
});
it("[IO-21] UNIT/transport keeps project pins separate from expected file hashes", async () => {
  const input = source({identity: {kind: "INDEX_ENTRY", projectDigest: sha, logicalPath: "game.dat"}, etagPolicy: "PIN_STRONG"});
  const object = state();
  expect(await read(response({ETag: '"opaque-server-revision"'}), input, object)).toEqual(new Uint8Array([17]));
  expect(object.pinnedEtag).toBe('"opaque-server-revision"');
});
it("[IO-24] UNIT/transport retries temporary failures within the original budget", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(response({}, 503)).mockResolvedValueOnce(response());
  let now = 0;
  const wait = vi.fn(async (ms: number) => {now += ms;});
  await fetchRangeBlock(source(), state(), 0, undefined, 1000, {fetch, now: () => now, wait});
  expect(fetch).toHaveBeenCalledTimes(2); expect(wait.mock.calls[0][0]).toBe(250);
  const failFetch = vi.fn(async () => response({}, 503));
  await expect(fetchRangeBlock(source(), state(), 0, undefined, 1000, {fetch: failFetch, now: () => now, wait})).rejects.toThrow("CONTENT_IO_NETWORK_FAILED");
  expect(failFetch).toHaveBeenCalledTimes(3);
  const delayed = vi.fn(async () => response({"Retry-After": "10"}, 429));
  await expect(fetchRangeBlock(source(), state(), 0, undefined, 1000, {fetch: delayed, now: () => now, wait})).rejects.toThrow("CONTENT_IO_NETWORK_FAILED");
  expect(delayed).toHaveBeenCalledOnce();
});
it("[IO-24] UNIT/transport keeps a bounded Range read alive through a short service restart", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(response({}, 503))
    .mockRejectedValueOnce(new TypeError("connection reset"))
    .mockResolvedValueOnce(response({}, 503))
    .mockResolvedValueOnce(response());
  let now = 0;
  const wait = vi.fn(async (ms: number) => {now += ms;});
  await expect(fetchRangeBlock(source(), state(), 0, undefined, 15000, {fetch, now: () => now, wait}))
    .resolves.toEqual(new Uint8Array([17]));
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(wait.mock.calls.map(([ms]) => ms)).toEqual([250, 500, 1000]);
});
it("rejects failed headers without reading a response body", async () => {
  for (const [status, error] of [[401, "AUTHORIZATION_FAILED"], [403, "AUTHORIZATION_FAILED"], [412, "IDENTITY_CHANGED"]] as const) {
    const result = response({}, status), reader = vi.spyOn(result.body!, "getReader");
    await expect(read(result)).rejects.toThrow(`CONTENT_IO_${error}`); expect(reader).not.toHaveBeenCalled();
  }
});
it("binds same-origin credentials, no redirect and conditional identity headers", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response());
  await fetchRangeBlock(source(), state(), 0, undefined, 15000, {fetch});
  expect(fetch.mock.calls[0]).toEqual([`${origin}/game`, expect.objectContaining({credentials: "same-origin", redirect: "error", cache: "no-store",
    headers: {Range: "bytes=0-0", "If-Match": etag}})]);
});
it("[X-27] UNIT/stage-S03 [X-01] UNIT/transport permits only immutable data assets without ETags, while executable assets are whole-only", async () => {
  const data = source({purpose: "CORE_ASSET", etagPolicy: "IMMUTABLE_ASSET"});
  expect(await read(response({ETag: null}), data)).toEqual(new Uint8Array([17]));
  const object = state(); await read(response({ETag: '"ordinary-strong-etag"'}), data, object);
  await expect(read(response({ETag: null}), data, object)).rejects.toThrow("CONTENT_IO_IDENTITY_CHANGED");
  const executable = source({purpose: "CORE_ASSET", etagPolicy: "NONE_FULL_SHA256", transport: "WHOLE_ALLOWED"});
  await expect(read(response(), executable)).rejects.toThrow("CONTENT_IO_SOURCE_INVALID");
  expect(await hashStream(fetchWholeStream(executable, state(), undefined, {fetch: async () => response({ETag: null}, 200)}))).toMatchObject({sizeBytes: 1});
});
it("[X-30] UNIT/stage-S03 calculates the MAX_SAFE_INTEGER tail without overflowing an intermediate addition", () => {
  const range = blockRange(source({sizeBytes: Number.MAX_SAFE_INTEGER}), 34359738367);
  expect(range).toEqual({start: 9007199254478848, end: 9007199254740990, length: 262143});
});

it("resets Range retry budget after byte progress so a drop past 15s total elapsed still retries", async () => {
  let now = 0;
  const payload = new Uint8Array([1, 2, 3, 4]);
  let calls = 0;
  let releaseDrop!: () => void;
  const firstChunkConsumed = new Promise<void>(resolve => {releaseDrop = resolve;});
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    calls += 1;
    if (calls === 1) {
      let step = 0;
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          step += 1;
          if (step === 1) {
            now += 16_000;
            controller.enqueue(new Uint8Array([1, 2]));
            return;
          }
          await firstChunkConsumed;
          now += 500;
          controller.error(new TypeError("mid-stream tcp reset"));
        },
      });
      return response({"Content-Range": "bytes 0-3/4", "Content-Length": "4"}, 206, body);
    }
    return response({"Content-Range": "bytes 0-3/4", "Content-Length": "4"}, 206, payload);
  });
  const wait = vi.fn(async (ms: number) => {now += ms;});
  const result = await fetchRangeBlock(source({sizeBytes: 4}), state(), 0, undefined, 15000, {
    fetch, now: () => now, wait, consumed: bytes => {if (bytes > 0) {releaseDrop();}},
  });
  expect(result).toEqual(payload);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(wait).toHaveBeenCalledTimes(1);
});

it("retries fetchWholeWindow when the response body drops mid-stream", async () => {
  let now = 0;
  const payload = new Uint8Array([10, 20, 30, 40]);
  let calls = 0;
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    calls += 1;
    if (calls === 1) {
      let step = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          step += 1;
          if (step === 1) {controller.enqueue(new Uint8Array([10, 20])); return;}
          controller.error(new TypeError("whole body reset"));
        },
      });
      return response({"Content-Length": "4"}, 200, body);
    }
    return response({"Content-Length": "4"}, 200, payload);
  });
  const wait = vi.fn(async (ms: number) => {now += ms;});
  const input = source({sizeBytes: 4, transport: "WHOLE_ALLOWED"});
  const chunks: Uint8Array[] = [];
  for await (const chunk of fetchWholeWindow(input, state(), undefined, {fetch, now: () => now, wait})) {
    chunks.push(chunk);
  }
  expect(chunks).toEqual([payload]);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(wait).toHaveBeenCalledTimes(1);
});
it("[IO-14] UNIT/transport withholds every first reader until the persistent ETag CAS completes", async () => {
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {release = resolve;});
  const input = source({identity: {kind: "INDEX_ENTRY", projectDigest: sha, logicalPath: "game.dat"}, etagPolicy: "PIN_STRONG"});
  const object = {...state(), persistPin: () => barrier};
  const a = response({ETag: '"same"'}), b = response({ETag: '"same"'});
  const firstReader = vi.spyOn(a.body!, "getReader"), secondReader = vi.spyOn(b.body!, "getReader");
  const first = read(a, input, object), second = read(b, input, object);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(firstReader).not.toHaveBeenCalled(); expect(secondReader).not.toHaveBeenCalled();
  release(); expect(await Promise.all([first, second])).toHaveLength(2);
});
it("[IO-24] UNIT/transport retries whole headers without replaying a partial body", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(response({}, 429)).mockResolvedValueOnce(response({}, 200));
  await expect(hashStream(fetchWholeStream(source({transport: "WHOLE_ALLOWED"}), state(), undefined,
    {fetch, wait: async () => {}}))).resolves.toMatchObject({sizeBytes: 1});
  expect(fetch).toHaveBeenCalledTimes(2);
});
it.each(["br", "gzip"])("accepts browser-decoded %s whole reads for FILE_SHA256 IMMUTABLE_ASSET core files without pinning variant ETags", async (encoding) => {
  const validated = source({purpose: "CORE_ASSET", etagPolicy: "IMMUTABLE_ASSET"});
  const input: ContentSourceV1 = {...validated, transport: "WHOLE_ALLOWED"};
  const object = state();
  const variantEtag = `"sha256-${sha}-${encoding}"`;
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
    response({"Content-Encoding": encoding, "Content-Length": "19", ETag: variantEtag}, 200, new Uint8Array([17])),
  );
  const chunks: Uint8Array[] = [];
  for await (const chunk of fetchWholeWindow(input, object, undefined, {fetch})) {
    chunks.push(chunk);
  }
  expect(chunks).toEqual([new Uint8Array([17])]);
  // Variant compressed ETag must not poison pinnedEtag for subsequent uncompressed Range reads.
  expect(object.pinnedEtag).toBeNull();
  const rangeBytes = await read(response({ETag: etag}, 206, new Uint8Array([17])), validated, object);
  expect(rangeBytes).toEqual(new Uint8Array([17]));
});
it("sends pinned identity ETag via If-Match on subsequent whole reads after a Range read", async () => {
  const validated = source({purpose: "CORE_ASSET", etagPolicy: "IMMUTABLE_ASSET"});
  const input: ContentSourceV1 = {...validated, transport: "WHOLE_ALLOWED"};
  const object = state();
  const rangeBytes = await read(response({ETag: etag}, 206, new Uint8Array([17])), validated, object);
  expect(rangeBytes).toEqual(new Uint8Array([17]));
  expect(object.pinnedEtag).toBe(etag);
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (_url, init) => {
    expect(new Headers(init?.headers).get("If-Match")).toBe(etag);
    return response({ETag: etag, "Content-Length": "1"}, 200, new Uint8Array([17]));
  });
  const chunks: Uint8Array[] = [];
  for await (const chunk of fetchWholeWindow(input, object, undefined, {fetch})) {
    chunks.push(chunk);
  }
  expect(chunks).toEqual([new Uint8Array([17])]);
});
it.each(["br", "gzip"])("accepts browser-decoded %s whole reads for INDEX_ENTRY project files when unpinned without poisoning pinnedEtag", async (encoding) => {
  const payload = new Uint8Array([123, 34, 97, 34, 58, 49, 125]); // {"a":1}
  const projectSource = source({
    identity: {kind: "INDEX_ENTRY", projectDigest: sha, logicalPath: "data/System.json"},
    sizeBytes: payload.byteLength,
    etagPolicy: "PIN_STRONG",
    transport: "WHOLE_ALLOWED",
  });
  const variantEtag = `"sha256-${sha}-${encoding}"`;
  const compressedFetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (_url, init) => {
    expect(new Headers(init?.headers).get("Range")).toBeNull();
    expect(new Headers(init?.headers).get("If-Match")).toBeNull();
    return response({"Content-Encoding": encoding, "Content-Length": "3", ETag: variantEtag}, 200, payload);
  });

  // Works for both fetchWholeWindow (WindowLoader small files) and fetchWholeStream (ContentMaterializer).
  const windowState = state();
  const windowChunks: Uint8Array[] = [];
  for await (const chunk of fetchWholeWindow(projectSource, windowState, undefined, {fetch: compressedFetch})) {
    windowChunks.push(chunk);
  }
  expect(Buffer.concat(windowChunks)).toEqual(Buffer.from(payload));
  expect(windowState.pinnedEtag).toBeNull();

  const streamState = state();
  expect(await hashStream(fetchWholeStream(projectSource, streamState, undefined, {fetch: compressedFetch})))
    .toMatchObject({sizeBytes: payload.byteLength});
  expect(streamState.pinnedEtag).toBeNull();

  // Subsequent identity Range read on the same object still succeeds and pins the identity ETag cleanly.
  const rangeSource = source({
    identity: {kind: "INDEX_ENTRY", projectDigest: sha, logicalPath: "data/System.json"},
    sizeBytes: payload.byteLength,
    etagPolicy: "PIN_STRONG",
    transport: "RANGE_REQUIRED",
  });
  const rangeBytes = await read(
    response({ETag: etag, "Content-Range": `bytes 0-${payload.byteLength - 1}/${payload.byteLength}`, "Content-Length": String(payload.byteLength)}, 206, payload),
    rangeSource,
    windowState,
  );
  expect(rangeBytes).toEqual(payload);
  expect(windowState.pinnedEtag).toBe(etag);
});

it.each(["br", "gzip"])("enforces strong ETag, exact decoded length, unpinned state, and rejects compressed Range for %s INDEX_ENTRY", async (encoding) => {
  const payload = new Uint8Array([1, 2, 3, 4]);
  const projectSource = source({
    identity: {kind: "INDEX_ENTRY", projectDigest: sha, logicalPath: "js/main.js"},
    sizeBytes: payload.byteLength,
    etagPolicy: "PIN_STRONG",
    transport: "WHOLE_ALLOWED",
  });
  const variantEtag = `"sha256-${sha}-${encoding}"`;

  // Missing or weak ETag must fail with IDENTITY_CHANGED before reading body.
  for (const badEtag of [null, `W/${variantEtag}`]) {
    const res = response({"Content-Encoding": encoding, "Content-Length": "2", ETag: badEtag}, 200, payload);
    const getReader = vi.spyOn(res.body!, "getReader");
    await expect(hashStream(fetchWholeStream(projectSource, state(), undefined, {fetch: async () => res})))
      .rejects.toThrow("CONTENT_IO_IDENTITY_CHANGED");
    expect(getReader).not.toHaveBeenCalled();
  }

  // Decoded byte length mismatch (short or long) must fail with LENGTH_MISMATCH.
  for (const badBody of [new Uint8Array([1, 2]), new Uint8Array([1, 2, 3, 4, 5])]) {
    await expect(hashStream(fetchWholeStream(projectSource, state(), undefined, {
      fetch: async () => response({"Content-Encoding": encoding, "Content-Length": "2", ETag: variantEtag}, 200, badBody),
    }))).rejects.toThrow("CONTENT_IO_LENGTH_MISMATCH");
  }

  // Already-pinned INDEX_ENTRY sent If-Match and must reject compressed responses.
  const pinned = {...state(), pinnedEtag: etag};
  await expect(hashStream(fetchWholeStream(projectSource, pinned, undefined, {
    fetch: async () => response({"Content-Encoding": encoding, "Content-Length": "2", ETag: variantEtag}, 200, payload),
  }))).rejects.toThrow("CONTENT_IO_RANGE_INVALID");

  // Compressed 206 Range responses on INDEX_ENTRY must ALWAYS be rejected as RANGE_INVALID.
  const rangeSource = source({
    identity: {kind: "INDEX_ENTRY", projectDigest: sha, logicalPath: "js/main.js"},
    sizeBytes: payload.byteLength,
    etagPolicy: "PIN_STRONG",
    transport: "RANGE_REQUIRED",
  });
  await expect(read(
    response({"Content-Encoding": encoding, "Content-Range": `bytes 0-${payload.byteLength - 1}/${payload.byteLength}`, "Content-Length": "2", ETag: variantEtag}, 206, payload),
    rangeSource,
    state(),
  )).rejects.toThrow("CONTENT_IO_RANGE_INVALID");
});
