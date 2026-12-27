// @vitest-environment jsdom
import {createHash} from "node:crypto";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {contentSessionFixture} from "../../tests/content-session-fixture.js";
import {PersistentBacking} from "../content-io/store/backing.js";
import {ContentLocks} from "../content-io/store/locks.js";
import {ContentMetadata} from "../content-io/store/metadata.js";
import type {GenerationRecord} from "../content-io/store/types.js";
import type {AdapterContentOptions} from "../provider/content-inputs.js";
import {eagerPolicy} from "../provider/content-policies.js";
import type {RuntimeStartupInteractionV1} from "../provider/module-api.js";
import {mountJ2me} from "./adapter.js";

type TestEvent = {type: string; code?: string; reason?: string; interaction?: RuntimeStartupInteractionV1 | null};
const config = {sessionId: "launch", contentDigest: "a".repeat(64), jarSizeBytes: 10,
  jarUrl: "http://localhost/content/game.jar", runtimeBaseUrl: "http://localhost/runtime/"};
const jarBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6]);
const gamepads = Object.getOwnPropertyDescriptor(navigator, "getGamepads");
let blobCounter = 0;
let revokedUrls: string[] = [];
const sessionOwners: ReturnType<typeof contentSessionFixture>[] = [];

beforeEach(() => {
  blobCounter = 0;
  revokedUrls = [];
  Object.defineProperty(navigator, "getGamepads", {configurable: true, value: () => []});
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:http://localhost/j2me-${++blobCounter}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {revokedUrls.push(url);});
});
afterEach(async () => {
  await Promise.all(sessionOwners.splice(0).map(owner => owner.close()));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (gamepads) {Object.defineProperty(navigator, "getGamepads", gamepads);}
  else {Reflect.deleteProperty(navigator, "getGamepads");}
});
function contentFixture(bytes = jarBytes): {content: AdapterContentOptions; open: ReturnType<typeof vi.fn>; materialize: ReturnType<typeof vi.fn>} {
  const close = vi.fn(async () => undefined);
  const open = vi.fn(async () => ({id: "1", close} as never));
  const receipt = {
    objectKey: config.contentDigest, storageGeneration: "gen-1", sizeBytes: bytes.byteLength,
    localSha256: config.contentDigest, assurance: "EXPECTED_SHA256" as const, pinnedEtag: null,
  };
  const materialize = vi.fn(async (_id: string, _req: unknown, _sig?: AbortSignal, report?: (v: {readyBytes: number}) => void) => {
    report?.({readyBytes: bytes.byteLength});
    return {kind: "BYTES" as const, bytes, receipt};
  });
  return {
    open,
    materialize,
    content: {
      assetIndex: {},
      contentSession: {
        open,
        materialize,
        closeFile: vi.fn(async () => undefined),
        inputPolicy: () => eagerPolicy(64 * 1024 * 1024),
      },
    },
  };
}
function fixture() {
  const target = document.createElement("div");
  let listener: (event: TestEvent) => void = () => undefined;
  const unsubscribe = vi.fn();
  const core = {mount: vi.fn(), exit: vi.fn(), pause: vi.fn(), resume: vi.fn(), screenshot: vi.fn(),
    getState: () => "RUNNING", setInput: vi.fn(), respondToStartupInteraction: vi.fn(),
    acknowledgeCheckpoint: vi.fn(async () => undefined),
    getCanvas: () => null, getFrameCount: () => 3, setVolume: vi.fn(),
    getCheckpointAvailability: () => ({available: true, blocker: null}),
    checkpoint: vi.fn(async () => ({format: "j2me-rms-bundle-v1", bytes: new Uint8Array([1, 2])})),
    subscribe: vi.fn((fn) => {listener = fn; return unsubscribe;})};
  const module = {runtimeAdapter: {adapterAbi: "j2me-rms", checkpointFormat: "j2me-rms-bundle-v1",
    automaticViewport: true}, createRuntime: vi.fn(() => core)};
  const onExit = vi.fn();
  const onFailure = vi.fn();
  const io = contentFixture();
  return {target, core, module, onExit, onFailure, unsubscribe, io, emit: (event: TestEvent) => listener(event),
    mount: (restore: Uint8Array | null = null, content: AdapterContentOptions | null = io.content) =>
      mountJ2me(config, target, window, restore, vi.fn(), onExit,
        onFailure, undefined, async () => module, undefined, undefined, undefined, content ?? undefined),
    startup: (choose: (value: RuntimeStartupInteractionV1) => Promise<string>, register: (session: {exit(): Promise<void>}) => void) =>
      mountJ2me(config, target, window, null, vi.fn(), onExit, onFailure, undefined, async () => module, undefined, choose, register, io.content)};
}

describe("J2ME Provider adapter", () => {
  it("materializes the JAR through Content I/O, passes a blob URL, revokes it on exit, and imports opaque RMS", async () => {
    const f = fixture();
    const restore = new Uint8Array([8]);
    const adapter = await f.mount(restore);
    expect(f.io.open).toHaveBeenCalledWith(expect.objectContaining({
      identity: {kind: "FILE_SHA256", sha256: config.contentDigest},
      sizeBytes: config.jarSizeBytes,
      url: config.jarUrl,
      purpose: "GAME",
    }), expect.objectContaining({mode: "EAGER"}), undefined);
    expect(f.io.materialize).toHaveBeenCalledOnce();
    expect(f.module.createRuntime).toHaveBeenCalledWith(expect.objectContaining({
      source: expect.objectContaining({
        kind: "J2ME_JAR_V1",
        sha256: config.contentDigest,
        url: "blob:http://localhost/j2me-1",
      }),
      adapter: expect.objectContaining({storage: "HOST"}),
    }), expect.objectContaining({restorePayload: restore, frameWindow: window}));
    expect(f.core.mount).toHaveBeenCalledWith(f.target);
    expect(await adapter.checkpoint()).toEqual({format: "j2me-rms-bundle-v1", bytes: new Uint8Array([1, 2])});
    expect(f.core.acknowledgeCheckpoint).not.toHaveBeenCalled();
    const saved = await adapter.checkpoint();
    await adapter.acknowledgeCheckpoint?.(saved);
    expect(f.core.acknowledgeCheckpoint).toHaveBeenCalledWith(saved);
    await adapter.pause(); await adapter.resume();
    expect(f.core.pause).toHaveBeenCalledOnce(); expect(f.core.resume).toHaveBeenCalledOnce();
    expect(revokedUrls).toEqual([]);
    await adapter.exit();
    expect(revokedUrls).toEqual(["blob:http://localhost/j2me-1"]);
  });
  it("reports native exit once and closes checkpoint availability before cleanup", async () => {
    const f = fixture(); const adapter = await f.mount();
    f.emit({type: "EXIT_REQUESTED"}); f.emit({type: "EXIT_REQUESTED"});
    expect(f.onExit).toHaveBeenCalledOnce();
    expect(adapter.getCheckpointAvailability().available).toBe(false);
    await adapter.exit(); await adapter.exit();
    expect(f.core.exit).toHaveBeenCalledOnce(); expect(f.unsubscribe).toHaveBeenCalledOnce();
    expect(revokedUrls).toEqual(["blob:http://localhost/j2me-1"]);
  });
  it("reports fatal core errors, revokes blob URLs, and cleans failed mounts", async () => {
    const f = fixture(); const adapter = await f.mount();
    f.emit({type: "FATAL_ERROR", code: "J2ME_RUNTIME_FAILED"});
    expect(f.onFailure).toHaveBeenCalledWith(expect.objectContaining({message: "J2ME_RUNTIME_FAILED", category: "CORE"}));
    await adapter.exit();
    const failed = fixture(); failed.core.mount.mockRejectedValue(new Error("load failed"));
    await expect(failed.mount()).rejects.toThrow("load failed");
    expect(failed.core.exit).toHaveBeenCalledOnce();
    expect(revokedUrls).toEqual(["blob:http://localhost/j2me-1", "blob:http://localhost/j2me-2"]);
  });
  it("forwards startup choices before READY and registers independent cancellation", async () => {
    const f = fixture();
    let answer: (id: string) => void = () => {};
    let ready: () => void = () => {};
    const choose = vi.fn(() => new Promise<string>(resolve => {answer = resolve;}));
    const register = vi.fn();
    const interaction = {id: "entry", title: "Choose", choices: [{id: "2", label: "Two"}, {id: "3", label: "Three"}]};
    f.core.mount.mockImplementation(() => {
      f.emit({type: "STARTUP_INTERACTION", interaction});
      return new Promise<void>(resolve => {ready = resolve;});
    });
    const mounting = f.startup(choose, register);
    await vi.waitFor(() => expect(choose).toHaveBeenCalledWith(interaction));
    expect(register).toHaveBeenCalledWith({exit: expect.any(Function)});
    expect(f.core.respondToStartupInteraction).not.toHaveBeenCalled();
    answer("3");
    await vi.waitFor(() => expect(f.core.respondToStartupInteraction).toHaveBeenCalledWith("entry", "3"));
    ready();
    const adapter = await mounting;
    f.emit({type: "FATAL_ERROR", code: "J2ME_STARTUP_FAILED", reason: "CONSTRUCTOR: missing MIDI API"});
    expect(f.onFailure).toHaveBeenCalledWith(expect.objectContaining({diagnostics: ["CONSTRUCTOR: missing MIDI API"]}));
    await adapter.exit();
  });
  it("rejects an incompatible ABI, missing Content I/O session, and oversized restores before creating a VM", async () => {
    const f = fixture(); f.module.runtimeAdapter.adapterAbi = "wrong";
    await expect(f.mount()).rejects.toThrow("J2ME_CORE_ABI_MISMATCH");
    await expect(f.mount(new Uint8Array(2 * 1024 * 1024 + 1))).rejects.toThrow("J2ME_RUNTIME_CONFIG_INVALID");
    await expect(f.mount(null, null)).rejects.toThrow("CONTENT_IO_ABI_MISMATCH");
    expect(f.module.createRuntime).not.toHaveBeenCalled();
  });
  it("verifies JAR sha256, rejects corrupt downloads, and reuses cached bytes on a second launch", async () => {
    const sha256 = createHash("sha256").update(jarBytes).digest("hex");
    const jarConfig = {...config, contentDigest: sha256, jarSizeBytes: jarBytes.byteLength};
    const owner = contentSessionFixture("http://localhost", undefined, "j2me");
    sessionOwners.push(owner);
    const cache = new Map<string, Uint8Array<ArrayBuffer>>();
    let committedBacking: PersistentBacking | undefined;
    vi.spyOn(owner.store, "stage").mockImplementation(async (object, index, bytes) => {
      cache.set(`${object.key}:${index}`, Uint8Array.from(bytes));
      const generation: GenerationRecord = {
        objectKey: object.key, generation: object.state.generation, backend: "OPFS", state: "COMPLETE",
        pinnedEtag: object.state.pinnedEtag, completionAssurance: "EXPECTED_SHA256",
        localSha256: sha256, committedBytes: jarBytes.byteLength, revision: 1, retiredAtMs: null,
      };
      const metadata = new ContentMetadata({onversionchange: null} as IDBDatabase);
      vi.spyOn(metadata, "generation").mockResolvedValue(generation);
      const locks = new ContentLocks();
      vi.spyOn(locks, "data").mockImplementation(async (_key, _signal, action) => action());
      committedBacking = new PersistentBacking({
        metadata, locks,
        data: {
          backend: "OPFS", location: () => "jar",
          read: async () => Uint8Array.from(cache.get(`${object.key}:0`)!),
          write: async () => undefined, remove: async () => undefined,
        },
      }, {
        generation,
        object: {
          key: object.key, ...generation, identity: object.source.identity,
          sizeBytes: jarBytes.byteLength, purpose: "GAME", sourceOrigin: "http://localhost", lastAccessMs: 0,
        },
      }, object);
    });
    vi.spyOn(owner.store, "prepare").mockResolvedValue();
    vi.spyOn(owner.store, "local").mockImplementation(async (object, index) => {
      const hit = cache.get(`${object.key}:${index}`);
      return hit ? Uint8Array.from(hit) : null;
    });
    vi.spyOn(owner.store, "persistent").mockImplementation(() => committedBacking);
    const fetcher = vi.fn(async (url: string) => {
      const response = new Response(jarBytes, {headers: {ETag: `"sha256-${sha256}"`}});
      Object.defineProperty(response, "url", {value: url});
      return response;
    });
    vi.stubGlobal("fetch", fetcher);
    const first = fixture();
    const adapter1 = await mountJ2me(jarConfig, first.target, window, null, vi.fn(), first.onExit,
      first.onFailure, undefined, async () => first.module, undefined, undefined, undefined,
      {assetIndex: {}, contentSession: owner.session});
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(committedBacking).not.toBeNull();
    await adapter1.exit();
    const second = fixture();
    const adapter2 = await mountJ2me(jarConfig, second.target, window, null, vi.fn(), second.onExit,
      second.onFailure, undefined, async () => second.module, undefined, undefined, undefined,
      {assetIndex: {}, contentSession: owner.session});
    expect(fetcher).toHaveBeenCalledTimes(1);
    await adapter2.exit();
    const corruptOwner = contentSessionFixture("http://localhost", undefined, "j2me");
    sessionOwners.push(corruptOwner);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const response = new Response(new Uint8Array(jarBytes.byteLength), {headers: {ETag: `"sha256-${sha256}"`}});
      Object.defineProperty(response, "url", {value: url});
      return response;
    }));
    const corrupt = fixture();
    await expect(mountJ2me(jarConfig, corrupt.target, window, null, vi.fn(), corrupt.onExit,
      corrupt.onFailure, undefined, async () => corrupt.module, undefined, undefined, undefined,
      {assetIndex: {}, contentSession: corruptOwner.session})).rejects.toThrow("CHECKSUM_MISMATCH");
    expect(corrupt.module.createRuntime).not.toHaveBeenCalled();
  });
  it("passes explicit viewport overrides to the core while preserving automatic viewport default", async () => {
    const auto = fixture();
    const autoAdapter = await auto.mount();
    expect(auto.module.createRuntime).toHaveBeenCalledWith(expect.objectContaining({
      adapter: expect.not.objectContaining({viewport: expect.anything()}),
    }), expect.anything());
    await autoAdapter.exit();

    const explicit = fixture();
    const explicitAdapter = await mountJ2me(
      {...config, viewport: {width: 128, height: 128}},
      explicit.target, window, null, vi.fn(), explicit.onExit, explicit.onFailure,
      undefined, async () => explicit.module, undefined, undefined, undefined, explicit.io.content,
    );
    expect(explicit.module.createRuntime).toHaveBeenCalledWith(expect.objectContaining({
      adapter: expect.objectContaining({viewport: {width: 128, height: 128}}),
    }), expect.anything());
    await explicitAdapter.exit();

    const legacy = fixture();
    legacy.module.runtimeAdapter.automaticViewport = false;
    const legacyAdapter = await legacy.mount();
    expect(legacy.module.createRuntime).toHaveBeenCalledWith(expect.objectContaining({
      adapter: expect.objectContaining({viewport: {width: 240, height: 320}}),
    }), expect.anything());
    await legacyAdapter.exit();

    const invalid = fixture();
    await expect(mountJ2me(
      {...config, viewport: {width: 0, height: 128}},
      invalid.target, window, null, vi.fn(), invalid.onExit, invalid.onFailure,
      undefined, async () => invalid.module, undefined, undefined, undefined, invalid.io.content,
    )).rejects.toThrow("J2ME_RUNTIME_CONFIG_INVALID");
    expect(invalid.module.createRuntime).not.toHaveBeenCalled();
  });
});
