// @vitest-environment node
import {afterEach, expect, it, vi} from "vitest";
import {createHash} from "node:crypto";
import type {WorkerBootV1} from "../../contracts/content-io/v1/content-io.js";
import {ContentSessionClient} from "../content-io/client.js";
import {ContentSessionService} from "../content-io/service.js";
import {controls, controlBytes, State} from "../content-io/bridge/blocking.js";
import {base} from "../content-io/bridge/protocol.js";
import {BLOCK_BYTES as B, contentObjectKey} from "../content-io/source.js";
import {contentLimits} from "../content-io/limits.js";
import {fileContentSource} from "../provider/content-inputs.js";
import {arcadeZipFetchPolicy} from "../provider/content-policies.js";
import {preloadSources} from "../provider/preload-sources.js";
import {mameArcadeTarget} from "../providers/retrom-runtime/mame-declaration.js";
import {mame as mameParameters} from "../providers/retrom-runtime/target-parameters.js";
import {targetEnvelope, wasmEnvelope} from "../../tests/provider-fixtures.js";
import {planArcadeContent} from "./files.js";
import {decodeState, encodeState} from "./state.js";

afterEach(() => {vi.unstubAllGlobals();});

function digest(bytes: Uint8Array) {return createHash("sha256").update(bytes).digest("hex");}

// Published v1 checkpoint vector: pacman, 40 zero game bytes, puckman.zip=[1,2,3], no BIOS.
const publishedIdentity = "89271a817bbc1b7ec30402a31e1bb404479d0475e5dc49e6ab2df9586df28ac9";
const build = "b".repeat(64), native = new Uint8Array([4, 5, 6]);

it("declares MAME Current game, parent, device BIOS and media as SYNC_WORKER Range with lifted cap and arcadeZipFetchPolicy", () => {
  expect(mameArcadeTarget.inputs.find(input => input.role === "game")).toMatchObject({kind: "SEEKABLE_BLOB", optional: false});
  for (const role of ["game", "parent", "external", "media"] as const) {
    expect(mameArcadeTarget.contentIO[role]).toMatchObject({
      mode: "RANGE", bridge: "SYNC_WORKER", result: "READER", maxFileBytes: contentLimits.indexedFile,
    });
  }
  expect(mameArcadeTarget.fetchPolicy).toEqual(arcadeZipFetchPolicy);
  const parsed = mameParameters(targetEnvelope("mame-arcade"));
  expect(parsed).toMatchObject({arcade: true, machine: "mspacman", game: {sizeBytes: 4096}});
});

it("preserves exact published v1 parent checkpoint identity without fetching or materializing parent bytes", async () => {
  const fetcher = vi.fn(() => {throw new Error("Identity must not fetch bytes");});
  vi.stubGlobal("fetch", fetcher);
  const game = new Uint8Array(40), parent = new Uint8Array([1, 2, 3]);
  const plan = planArcadeContent({
    arcade: true, machine: "pacman",
    game: {url: "http://localhost/game", sha256: digest(game), sizeBytes: game.length},
    parents: [{url: "http://localhost/parent", sha256: digest(parent), sizeBytes: parent.length,
      logicalName: "stored/puckman.zip", virtualPath: "puckman.zip"}],
    deviceBios: [], runtimeBaseUrl: "/provider/",
  });
  expect(fetcher).not.toHaveBeenCalled();
  expect(plan.identity).toBe(publishedIdentity);
  const state = await encodeState(publishedIdentity, build, native);
  expect(await decodeState(plan.identity, build, state)).toEqual(native);

  const altered = planArcadeContent({
    arcade: true, machine: "pacman",
    game: {url: "http://localhost/game", sha256: digest(game), sizeBytes: game.length},
    parents: [{url: "http://localhost/parent", sha256: digest(new Uint8Array([1, 2, 4])), sizeBytes: 3,
      logicalName: "stored/puckman.zip", virtualPath: "puckman.zip"}],
    deviceBios: [], runtimeBaseUrl: "/provider/",
  });
  await expect(decodeState(altered.identity, build, state)).rejects.toThrow("MAME_CHECKPOINT_INVALID");
});

it("matches PRELOAD persistent cache object keys across game, parent, device BIOS and media roles", async () => {
  const context = {storageOrigin: "https://example.test", allowedOrigins: ["https://example.test"]};
  const game = {url: "https://example.test/mspacman.zip", sha256: "1".repeat(64), sizeBytes: 1024};
  const parent = {url: "https://example.test/puckman.zip", sha256: "2".repeat(64), sizeBytes: 2048,
    logicalName: "puckman.zip", virtualPath: "puckman.zip"};
  const bios = {url: "https://example.test/namco51.zip", sha256: "3".repeat(64), sizeBytes: 512,
    logicalName: "namco51.zip", virtualPath: "content/roms/namco51.zip"};
  const media = {url: "https://example.test/disk.chd", sha256: "4".repeat(64), sizeBytes: 4096,
    logicalName: "disk.chd", virtualPath: "mspacman/disk.chd"};
  const envelope = wasmEnvelope();
  envelope.resources = [
    {kind: "SEEKABLE_BLOB", role: "game", ordinal: 0, rangeRequired: true, ...game},
    {kind: "EXTERNAL_FILE_SET", role: "parent", ordinal: 0, files: [parent]},
    {kind: "EXTERNAL_FILE_SET", role: "external", ordinal: 0, files: [bios]},
    {kind: "EXTERNAL_FILE_SET", role: "media", ordinal: 0, files: [media]},
  ];
  const preloaded = await preloadSources(mameArcadeTarget, envelope, {}, context, new AbortController().signal);
  const plan = planArcadeContent({arcade: true, machine: "mspacman", game, parents: [parent], deviceBios: [bios], media: [media], runtimeBaseUrl: "/provider/"});
  const runtimeSources = plan.rangeFiles.map(entry => {
    const policy = mameArcadeTarget.contentIO[entry.role];
    if (!("bridge" in policy)) {throw new Error("Expected managed policy");}
    return fileContentSource(entry.source, policy, entry.purpose);
  });
  expect(preloaded.map(s => contentObjectKey(s, context.storageOrigin)))
    .toEqual(runtimeSources.map(s => contentObjectKey(s, context.storageOrigin)));
});

it("multiplexes small BIOS and large ROM ZIPs on one sync group with whole-file small fetch and adaptive 256->512->1024->2048 KiB ramp", async () => {
  class LocalWorker extends EventTarget {
    service?: ContentSessionService;
    postMessage(boot: WorkerBootV1) {this.service = new ContentSessionService(boot);}
    terminate() {this.service?.close();}
  }
  vi.stubGlobal("Worker", LocalWorker);
  const largeSize = 24 * B;
  const smallSize = B + 4096; // <= 2 * B (512 KiB smallFileThresholdBytes)
  const largeBytes = new Uint8Array(largeSize).fill(0x5a);
  const smallBytes = new Uint8Array(smallSize).fill(0xa5);
  const largeSha = digest(largeBytes), smallSha = digest(smallBytes);
  const requests: {url: string; range: string | null; length: number}[] = [];

  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const isLarge = url.endsWith("/large.zip");
    const data = isLarge ? largeBytes : smallBytes, sha = isLarge ? largeSha : smallSha;
    const range = new Headers(init?.headers).get("Range");
    if (range) {
      const match = /^bytes=(\d+)-(\d+)$/u.exec(range);
      if (!match) {throw new Error(`Unexpected Range header: ${range}`);}
      const start = Number(match[1]), end = Number(match[2]);
      const slice = data.subarray(start, end + 1);
      requests.push({url, range, length: slice.length});
      const response = new Response(slice, {status: 206, headers: {
        ETag: `"sha256-${sha}"`, "Content-Length": String(slice.length), "Content-Range": `bytes ${start}-${end}/${data.length}`,
      }});
      Object.defineProperty(response, "url", {value: url}); return response;
    }
    requests.push({url, range: null, length: data.length});
    const response = new Response(data, {status: 200, headers: {
      ETag: `"sha256-${sha}"`, "Content-Length": String(data.length),
    }});
    Object.defineProperty(response, "url", {value: url}); return response;
  }));

  const diagnostics = vi.fn();
  const session = new ContentSessionClient(new Worker("unused"),
    {storageOrigin: "https://example.test", allowedOrigins: ["https://example.test"]},
    undefined, {onDiagnostic: diagnostics, fetchPolicy: mameArcadeTarget.fetchPolicy});
  try {
    const gamePolicy = mameArcadeTarget.contentIO.game;
    const biosPolicy = mameArcadeTarget.contentIO.external;
    if (!("bridge" in gamePolicy) || !("bridge" in biosPolicy)) {throw new Error("Expected managed policy");}
    const largeReader = await session.open(fileContentSource({url: "https://example.test/large.zip", sha256: largeSha, sizeBytes: largeSize}, gamePolicy, "GAME"), gamePolicy);
    const smallReader = await session.open(fileContentSource({url: "https://example.test/bios.zip", sha256: smallSha, sizeBytes: smallSize}, biosPolicy, "FIRMWARE"), biosPolicy);
    const group = await session.createSyncChannelGroup([largeReader.id, smallReader.id]);
    const address = {sessionId: group.sessionId, channelId: group.channelId, epoch: group.epoch};
    const control = controls(group.buffer);
    let seq = 0;
    const syncRead = async (fileId: string, offset: number, length: number) => {
      const id = ++seq;
      Atomics.store(control, 2, id); Atomics.store(control, 7, length); Atomics.store(control, 0, State.REQUESTED);
      group.port.postMessage({...base(address, id), type: "READ", fileId, offset, length, timeoutMs: 15000});
      await vi.waitFor(() => expect(Atomics.load(control, 0)).toBe(State.OK));
      const first = new Uint8Array(group.buffer, controlBytes, 1)[0];
      Atomics.store(control, 0, State.IDLE);
      group.port.postMessage({...base(address, 0), type: "SLOT_FREE", completedRequestId: id});
      return first;
    };

    // 1. Small BIOS ZIP fetches in 1 whole-file request, and second block hits memory cache with zero extra requests.
    expect(await syncRead(smallReader.id, 0, B)).toBe(0xa5);
    expect(await syncRead(smallReader.id, B, 4096)).toBe(0xa5);
    const smallReqs = requests.filter(r => r.url.endsWith("/bios.zip"));
    expect(smallReqs).toHaveLength(1);
    expect(smallReqs[0].length).toBe(smallSize);

    // 2. Random tail EOCD probe on large ZIP fetches only 1 base block (256 KiB).
    expect(await syncRead(largeReader.id, 23 * B, B)).toBe(0x5a);
    const tailReq = requests.filter(r => r.url.endsWith("/large.zip"));
    expect(tailReq).toHaveLength(1);
    expect(tailReq[0].length).toBe(B);

    // 3. Sustained sequential read from block 0 ramps 256 -> 512 -> 1024 -> 2048 KiB.
    for (let block = 0; block < 16; block++) {
      expect(await syncRead(largeReader.id, block * B, B)).toBe(0x5a);
    }
    const largeLengths = requests.filter(r => r.url.endsWith("/large.zip")).map(r => r.length);
    expect(largeLengths).toContain(B);
    expect(largeLengths).toContain(2 * B);
    expect(largeLengths).toContain(4 * B);
    expect(largeLengths).toContain(8 * B);

    group.port.close();
    await largeReader.close();
    await smallReader.close();
    await session.close();
    const final = diagnostics.mock.calls.at(-1)?.[0];
    expect(final?.counts).toMatchObject({channels: 0, syncBufferBytes: 0, leases: 0});
  } finally {await session.close();}
});
