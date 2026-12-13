// @vitest-environment node
import {expect, it, vi} from "vitest";
import {createHash} from "node:crypto";
import {BlockPool, type BlockObject} from "./block-pool.js";
import {ContentStoreManager} from "./store/manager.js";
import {ContentMaterializer} from "./materializer.js";
import {fetchWholeWindow} from "./http.js";

it.each([
  {encoding: "br", corrupt: false},
  {encoding: "br", corrupt: true},
  {encoding: "gzip", corrupt: false},
  {encoding: "gzip", corrupt: true},
])("fully hashes decoded core bytes before publishing a $encoding response (corrupt=$corrupt)", async ({encoding, corrupt}) => {
  const expected = new Uint8Array([1, 2, 3]), received = corrupt ? new Uint8Array([9, 2, 3]) : expected;
  const object: BlockObject = {key: "a".repeat(64), state: {generation: "test", revoked: false, pinnedEtag: null}, source: {
    identity: {kind: "FILE_SHA256", sha256: createHash("sha256").update(expected).digest("hex")}, sizeBytes: 3,
    url: "https://example.test/core.wasm", purpose: "CORE_ASSET", transport: "WHOLE_ALLOWED", etagPolicy: "NONE_FULL_SHA256", contentLengthPolicy: "EXACT_IF_PRESENT"}};
  const pool = new BlockPool(0), store = new ContentStoreManager("https://example.test", pool.credits);
  const materializer = new ContentMaterializer(pool, store);
  const response = new Response(received, {headers: {"Content-Encoding": encoding, "Content-Length": "7"}});
  Object.defineProperty(response, "url", {value: object.source.url});
  vi.stubGlobal("fetch", vi.fn(async () => response));
  try {
    const pending = materializer.prepare(object, {kind: "BYTES", maxBytes: 3});
    if (corrupt) {await expect(pending).rejects.toThrow("CHECKSUM_MISMATCH"); expect(object.state.revoked).toBe(true);}
    else {expect(await pending).toMatchObject({kind: "BYTES", bytes: expected});}
  } finally {materializer.close(); store.close(); pool.close(); vi.unstubAllGlobals();}
});

it.each(["br", "gzip"])("streams small %s core windows without trusting wire Content-Length", async encoding => {
  const expected = new Uint8Array([4, 5, 6, 7]);
  const source = {
    identity: {kind: "FILE_SHA256" as const, sha256: createHash("sha256").update(expected).digest("hex")},
    sizeBytes: expected.byteLength,
    url: "https://example.test/mame-build.json",
    purpose: "CORE_ASSET" as const,
    transport: "WHOLE_ALLOWED" as const,
    etagPolicy: "NONE_FULL_SHA256" as const,
    contentLengthPolicy: "EXACT_IF_PRESENT" as const,
  };
  const makeResponse = (body: Uint8Array<ArrayBuffer>) => {
    const response = new Response(body, {headers: {"Content-Encoding": encoding, "Content-Length": "2"}});
    Object.defineProperty(response, "url", {value: source.url});
    return response;
  };
  const chunks: Uint8Array[] = [];
  for await (const chunk of fetchWholeWindow(source, {generation: "g", revoked: false, pinnedEtag: null}, undefined,
    {fetch: async () => makeResponse(expected)})) {chunks.push(chunk);}
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(expected));
  await expect((async () => {
    for await (const chunk of fetchWholeWindow(source, {generation: "g", revoked: false, pinnedEtag: null}, undefined,
      {fetch: async () => makeResponse(new Uint8Array([4, 5]))})) {void chunk;}
  })()).rejects.toThrow("CONTENT_IO_LENGTH_MISMATCH");
});
