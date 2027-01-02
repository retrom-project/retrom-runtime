import {afterEach, expect, it, vi} from "vitest";
import {IndexedProjectContent as NexasContent} from "../provider/indexed-project-content.js";
import {nexasTarget} from "../providers/retrom-runtime/opennexas-declaration.js";
import {archiveFetchPolicy} from "../provider/content-policies.js";
import {abi} from "../content-io/identity.js";
import {BLOCK_BYTES, contentObjectKey} from "../content-io/source.js";
import {contentSessionFixture} from "../../tests/content-session-fixture.js";
import type {AdapterContentSession} from "../provider/content-inputs.js";

const owners: ReturnType<typeof contentSessionFixture>[] = [];
afterEach(async () => {
  await Promise.all(owners.splice(0).map(owner => owner.close()));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("declares SYNC_WORKER range policy with 256 KiB archiveFetchPolicy and mounts cold PAC banks without eager downloads", async () => {
  expect(nexasTarget.contentIO.game).toMatchObject({mode: "RANGE", bridge: "SYNC_WORKER", result: "READER"});
  expect(nexasTarget.fetchPolicy).toEqual(archiveFetchPolicy);
  expect(nexasTarget.fetchPolicy?.networkWindowBytes).toBe(256 * 1024);
  expect(nexasTarget.fetchPolicy?.smallFileThresholdBytes).toBe(256 * 1024);

  const rows = [
    "Config.pac",
    "Script.pac",
    "System.pac",
    "Visual.pac",
    "Stand.pac",
    "Voice.pac",
    "Movie/Opening.mpg",
  ].map((path, index) => ({
    path,
    sizeBytes: (index + 1) * 512 * 1024 * 1024,
    sha256: "a".repeat(64),
    url: `http://localhost/game/${path}`,
    mediaType: "application/octet-stream",
  }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({schemaVersion: 1, files: rows}))));
  let current = 0;
  const session: AdapterContentSession = {
    preloaded: false,
    inputPolicy: () => nexasTarget.contentIO.game as ReturnType<AdapterContentSession["inputPolicy"]>,
    open: vi.fn(async source => ({
      id: String(current++),
      sizeBytes: source.sizeBytes,
      abi,
      close: vi.fn(async () => {}),
      readInto: vi.fn(),
      tryReadInto: vi.fn(),
      stream: vi.fn(),
    })),
    closeFile: vi.fn(async () => {}),
    materialize: vi.fn(),
  };
  const content = new NexasContent({assetIndex: {}, contentSession: session}, "NEXAS_PROJECT_INDEX_INVALID");
  try {
    const files = await content.project("http://localhost/game/index.json", "b".repeat(64));
    expect(files.map(file => file.path)).toEqual(rows.map(file => file.path));
    expect(session.open).not.toHaveBeenCalled();
    expect(session.materialize).not.toHaveBeenCalled();
  } finally {await content.close();}
});

it("reuses cached blocks across separate Launch instances (Range and PRELOAD) with zero duplicate network fetches", async () => {
  const archiveSize = 3 * BLOCK_BYTES;
  const scriptPac = Uint8Array.from({length: archiveSize}, (_, i) => (i * 19 + 5) & 0xff);
  const projectDigest = "c".repeat(64);
  let rangeFetchCount = 0;

  const makeIndexResponse = (launchTag: string) => new Response(JSON.stringify({
    schemaVersion: 1,
    files: [{
      path: "Script.pac",
      sizeBytes: archiveSize,
      sha256: "d".repeat(64),
      url: `${location.origin}/launch/${launchTag}/Script.pac`,
      mediaType: "application/octet-stream",
    }],
  }));

  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    if (href.endsWith("/first/index.json")) {return makeIndexResponse("first");}
    if (href.endsWith("/second/index.json")) {return makeIndexResponse("second");}
    if (href.endsWith("/third/index.json")) {return makeIndexResponse("third");}
    rangeFetchCount += 1;
    const range = new Headers(init?.headers).get("Range");
    const match = range ? /^bytes=(\d+)-(\d+)$/u.exec(range) : null;
    const start = match ? Number(match[1]) : 0;
    const end = match ? Math.min(Number(match[2]), archiveSize - 1) : archiveSize - 1;
    const response = new Response(scriptPac.slice(start, end + 1), {
      status: match ? 206 : 200,
      headers: {
        ETag: '"nexas-script-v1"',
        "Content-Length": String(end - start + 1),
        ...(match ? {"Content-Range": `bytes ${start}-${end}/${archiveSize}`} : {}),
      },
    });
    Object.defineProperty(response, "url", {value: href});
    return response;
  });
  vi.stubGlobal("fetch", fetcher);

  // Shared block cache across distinct Launch sessions (simulating persistent cache reuse across instances).
  const persistentBlocks = new Map<string, Uint8Array<ArrayBuffer>>();
  const attachPersistentCache = (owner: ReturnType<typeof contentSessionFixture>) => {
    const origRead = owner.store.read.bind(owner.store);
    vi.spyOn(owner.store, "read").mockImplementation(async (object, index, signal) => {
      const cacheKey = `${object.key}:${index}`;
      const hit = persistentBlocks.get(cacheKey);
      if (hit) {return hit;}
      const fetched = await origRead(object, index, signal);
      persistentBlocks.set(cacheKey, fetched);
      return fetched;
    });
  };

  // Instance 1: cold on-demand Range read of block 1 inside Script.pac.
  const owner1 = contentSessionFixture(location.origin, [location.origin], "nexas");
  owners.push(owner1);
  attachPersistentCache(owner1);
  const first = new NexasContent({assetIndex: {}, contentSession: owner1.session}, "NEXAS_PROJECT_INDEX_INVALID");
  const offset = BLOCK_BYTES + 128;
  try {
    await first.project(`${location.origin}/launch/first/index.json`, projectDigest);
    expect(await first.read("Script.pac", offset, 64)).toEqual(scriptPac.slice(offset, offset + 64));
    expect(rangeFetchCount).toBe(1);
  } finally {await first.close();}

  // Instance 2: new Launch URL, same projectDigest -> exact same object key, 0 network fetches!
  const owner2 = contentSessionFixture(location.origin, [location.origin], "nexas");
  owners.push(owner2);
  attachPersistentCache(owner2);
  const second = new NexasContent({assetIndex: {}, contentSession: owner2.session}, "NEXAS_PROJECT_INDEX_INVALID");
  try {
    await second.project(`${location.origin}/launch/second/index.json`, projectDigest);
    expect(await second.read("Script.pac", offset, 64)).toEqual(scriptPac.slice(offset, offset + 64));
    expect(rangeFetchCount).toBe(1);
    const key1 = contentObjectKey({
      identity: {kind: "INDEX_ENTRY", projectDigest, logicalPath: "Script.pac"},
      sizeBytes: archiveSize,
      url: `${location.origin}/launch/first/Script.pac`,
      purpose: "GAME",
      transport: "RANGE_REQUIRED",
      etagPolicy: "PIN_STRONG",
      contentLengthPolicy: "EXACT_IF_PRESENT",
    }, location.origin);
    const key2 = contentObjectKey({
      identity: {kind: "INDEX_ENTRY", projectDigest, logicalPath: "Script.pac"},
      sizeBytes: archiveSize,
      url: `${location.origin}/launch/second/Script.pac`,
      purpose: "GAME",
      transport: "RANGE_REQUIRED",
      etagPolicy: "PIN_STRONG",
      contentLengthPolicy: "EXACT_IF_PRESENT",
    }, location.origin);
    expect(key2).toBe(key1);
  } finally {await second.close();}

  // Instance 3: PRELOAD-flagged session reads the cached range via the same reader with 0 network fetches and no materialize.
  const owner3 = contentSessionFixture(location.origin, [location.origin], "nexas");
  owners.push(owner3);
  attachPersistentCache(owner3);
  Object.assign(owner3.session, {preloaded: true});
  const materializeSpy = vi.spyOn(owner3.session, "materialize");
  const third = new NexasContent({assetIndex: {}, contentSession: owner3.session}, "NEXAS_PROJECT_INDEX_INVALID");
  try {
    await third.project(`${location.origin}/launch/third/index.json`, projectDigest);
    expect(await third.read("Script.pac", offset, 64)).toEqual(scriptPac.slice(offset, offset + 64));
    expect(rangeFetchCount).toBe(1);
    expect(materializeSpy).not.toHaveBeenCalled();
  } finally {await third.close();}
});
