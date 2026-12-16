import {afterEach, describe, expect, it, vi} from "vitest";
import {arcadeZipFetchPolicy, supermodelZipFetchPolicy} from "../../provider/content-policies.js";
import {bootstrapContentSession} from "../../content-io/bootstrap.js";
import {ProviderContentPreload} from "../../provider/content-preload.js";
import {projectProviderManifest} from "../../provider/manifest.js";
import type {RuntimeHostV1} from "../../provider/module-api.js";
import {launchEnvelope} from "../../../tests/emulatorjs-provider-fixtures.js";
import {emulatorJsProviderDefinition} from "./catalog.js";
import {createEmulatorJsPlayer} from "./provider-runtime.js";

const openMocks: Array<{url: string; close: ReturnType<typeof vi.fn>; readInto: ReturnType<typeof vi.fn>; releaseNext?: () => void; abortNext?: (error: Error) => void}> = [];
let holdReads = false;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.mocked(bootstrapContentSession).mockClear();
  openMocks.length = 0;
  holdReads = false;
  document.body.replaceChildren();
});

function arcadeEnvelope(targetId: "fbneo" | "supermodel") {
  const target = emulatorJsProviderDefinition.targets.find(entry => entry.id === targetId)!;
  const manifest = projectProviderManifest(emulatorJsProviderDefinition).targets.find(entry => entry.id === targetId)!;
  const envelope = launchEnvelope();
  envelope.runtime.targetId = targetId;
  envelope.runtime.capabilities = manifest.capabilities;
  envelope.runtime.checkpoint = manifest.checkpoint;
  envelope.resources = [
    {
      kind: "SEEKABLE_BLOB", ordinal: 0, rangeRequired: true, role: "game",
      sha256: "a".repeat(64), sizeBytes: 1_560_000,
      url: targetId === "fbneo" ? "/runtime/content/game/wofj.zip" : "/runtime/content/game/srally2.zip",
    },
    {
      kind: "EXTERNAL_FILE_SET", ordinal: 0, role: "parent",
      files: [{
        logicalName: "wof.zip", virtualPath: "wof.zip",
        url: "/runtime/content/parent/wof.zip", sha256: "b".repeat(64), sizeBytes: 17_600_000,
      }],
    },
    ...(targetId === "fbneo" ? [{
      kind: "EXTERNAL_FILE_SET" as const, ordinal: 0, role: "external",
      files: [{
        logicalName: "neogeo.zip", virtualPath: "neogeo.zip",
        url: "/runtime/content/external/neogeo.zip", sha256: "c".repeat(64), sizeBytes: 1_862_445,
      }],
    }] : []),
  ];
  const assets = {
    [target.implementation.coreAssetPath]: {
      sha256: target.implementation.coreSha256,
      sizeBytes: target.implementation.coreSizeBytes,
    },
  };
  return {envelope, assets};
}

describe("EmulatorJS arcade ZIP Range lifecycle", () => {
  it("mounts fbneo game, parent and BIOS ZIPs as coordinated Range FS nodes with CORE_RESULT_V1", async () => {
    const {envelope, assets} = arcadeEnvelope("fbneo");
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const runtimeWindow = frame.contentWindow as Window & Record<string, unknown>;
    runtimeWindow.fetch = vi.fn(async () => new Response("{}"));
    const host: RuntimeHostV1 = {
      signal: new AbortController().signal, reportDiagnostic: vi.fn(),
      mountFrame: async () => ({contentWindow: runtimeWindow, element: frame, origin: location.origin}),
      loadRestore: async () => null,
    };
    const player = await createEmulatorJsPlayer(envelope, host, assets);
    const mounting = player.mount(document.createElement("div"));
    await vi.waitFor(() => expect(runtimeWindow.document.querySelector("script[data-retrom-loader]")).not.toBeNull());

    expect(bootstrapContentSession).toHaveBeenCalledWith(expect.objectContaining({fetchPolicy: arcadeZipFetchPolicy}));
    expect(runtimeWindow.EJS_dontExtractRom).toBe(true);
    expect((runtimeWindow.EJS_gameUrl as File).name).toBe("wofj.zip");
    expect((runtimeWindow.EJS_gameUrl as File).size).toBeLessThan(64);
    expect(openMocks).toHaveLength(3);
    // Arcade ZIP mounts must not eagerly pre-read offset 0 or end before core opens them.
    for (const entry of openMocks) {expect(entry.readInto).not.toHaveBeenCalled();}

    // Simulate EmulatorJS 4.2.3 downloadFiles() order:
    // 1. EJS_Runtime resolves (exposing _retrom_content_load_result)
    // 2. new EJS_GameManager + loadExternalFiles() writes placeholders BEFORE saveDatabaseLoaded
    // 3. saveDatabaseLoaded attaches Range stream_ops to pre-existing nodes and hooks FS.writeFile
    // 4. downloadRom() writes game marker to FS
    // 5. startGame() runs callMain() and emits EJS_onGameStart
    const toggle = vi.fn();
    type Node = {usedBytes: number; stream_ops: {read?: (stream: unknown, buffer: Uint8Array, offset: number, length: number, position: number) => number}};
    const nodes = new Map<string, Node>();
    const normalize = (path: string) => path.startsWith("/") ? path : `/${path}`;
    const fs = {
      analyzePath: (path: string) => ({exists: nodes.has(normalize(path))}),
      writeFile: (path: string, bytes: Uint8Array) => {nodes.set(normalize(path), {usedBytes: bytes.length, stream_ops: {}});},
      lookupPath: (path: string) => ({node: nodes.get(normalize(path))!}),
    };
    let lastWake = -1;
    const State = {Normal: 0, Unwinding: 1, Rewinding: 2};
    const asyncify = {
      state: State.Normal, State,
      handleSleep(start: (wake: (value: number) => void) => void) {
        start(value => {lastWake = value; this.state = State.Normal;});
        this.state = State.Unwinding;
        return 0;
      },
    };
    const module = {
      FS: fs, HEAPU8: new Uint8Array(64),
      _retrom_content_load_result: () => 1,
      retromContentIOAsyncify: () => asyncify,
    };
    runtimeWindow.EJS_Runtime = async () => module;
    await (runtimeWindow.EJS_Runtime as (config: object) => Promise<unknown>)({});

    class Manager {
      getRetroArchCfg() {return "";}
      writeFile(path: string, bytes: Uint8Array) {fs.writeFile(path, bytes);}
      async loadExternalFiles() {throw new Error("Upstream extraction must not run");}
      getState() {return new Uint8Array([1, 2, 3]);}
      toggleMainLoop = toggle;
    }
    runtimeWindow.EJS_GameManager = Manager;
    const manager = new Manager();

    const callbacks = new Map<string, () => void>();
    runtimeWindow.EJS_emulator = {
      Module: module,
      on: (event: string, callback: () => void) => {callbacks.set(event, callback);},
      gameManager: manager,
    };
    (runtimeWindow.EJS_ready as () => void)();

    await manager.loadExternalFiles();
    expect(nodes.get("/wof.zip")?.usedBytes).toBe(0);
    expect(nodes.get("/neogeo.zip")?.usedBytes).toBe(0);

    callbacks.get("saveDatabaseLoaded")!();
    expect(nodes.get("/wof.zip")?.usedBytes).toBe(17_600_000);
    expect(nodes.get("/neogeo.zip")?.usedBytes).toBe(1_862_445);

    const marker = runtimeWindow.EJS_gameUrl as File;
    fs.writeFile(marker.name, new Uint8Array(await marker.arrayBuffer()));
    expect(nodes.get("/wofj.zip")?.usedBytes).toBe(1_560_000);

    (runtimeWindow.EJS_onGameStart as () => void)();
    await mounting;
    expect(player.getState()).toBe("RUNNING");

    // Verify pause() waits for a suspended read on the parent ZIP (not just the main game ZIP).
    holdReads = true;
    const parentBuf = new Uint8Array(4);
    nodes.get("/wof.zip")!.stream_ops.read!({position: 0}, parentBuf, 0, 4, 0);
    const parentMock = openMocks.find(entry => entry.url.endsWith("/wof.zip"))!;
    await vi.waitFor(() => expect(parentMock.releaseNext).toBeDefined());

    const pausing = player.pause();
    await Promise.resolve();
    expect(toggle).not.toHaveBeenCalledWith(false);
    parentMock.releaseNext!();
    await vi.waitFor(() => expect(lastWake).toBe(4));
    await pausing;
    expect(toggle).toHaveBeenCalledWith(false);
    expect([...parentBuf]).toEqual([2, 2, 2, 2]);

    // Verify reading BIOS ZIP returns its distinct content bytes.
    holdReads = false;
    const biosBuf = new Uint8Array(3);
    nodes.get("/neogeo.zip")!.stream_ops.read!({position: 0}, biosBuf, 0, 3, 0);
    await vi.waitFor(() => expect([...biosBuf]).toEqual([3, 3, 3]));

    await player.exit();
    expect(nodes.get("/wofj.zip")?.usedBytes).toBe(marker.size);
    expect(nodes.get("/wof.zip")?.usedBytes).toBe(0);
    expect(nodes.get("/neogeo.zip")?.usedBytes).toBe(0);
    for (const entry of openMocks) {expect(entry.close).toHaveBeenCalledOnce();}
  });

  it("keeps startup deadline alive during cold Range reads exceeding 30 seconds", async () => {
    vi.useFakeTimers();
    const {envelope, assets} = arcadeEnvelope("supermodel");
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const runtimeWindow = frame.contentWindow as Window & Record<string, unknown>;
    runtimeWindow.fetch = vi.fn(async () => new Response("{}"));
    const host: RuntimeHostV1 = {
      signal: new AbortController().signal, reportDiagnostic: vi.fn(),
      mountFrame: async () => ({contentWindow: runtimeWindow, element: frame, origin: location.origin}),
      loadRestore: async () => null,
    };
    const player = await createEmulatorJsPlayer(envelope, host, assets);
    const mounting = player.mount(document.createElement("div"));
    await vi.advanceTimersByTimeAsync(0);

    type Node = {usedBytes: number; stream_ops: {read?: (stream: unknown, buffer: Uint8Array, offset: number, length: number, position: number) => number}};
    const nodes = new Map<string, Node>();
    const normalize = (path: string) => path.startsWith("/") ? path : `/${path}`;
    const fs = {
      analyzePath: (path: string) => ({exists: nodes.has(normalize(path))}),
      writeFile: (path: string, bytes: Uint8Array) => {nodes.set(normalize(path), {usedBytes: bytes.length, stream_ops: {}});},
      lookupPath: (path: string) => ({node: nodes.get(normalize(path))!}),
    };
    const State = {Normal: 0, Unwinding: 1, Rewinding: 2};
    const asyncify = {
      state: State.Normal, State,
      handleSleep(start: (wake: (value: number) => void) => void) {
        start(() => {this.state = State.Normal;});
        this.state = State.Unwinding;
        return 0;
      },
    };
    const module = {
      FS: fs, HEAPU8: Uint8Array.of(0, 1, 2, 3), cwrap: () => () => "2|1|1",
      retromContentIOAsyncify: () => asyncify,
    };
    const callbacks = new Map<string, () => void>();
    const manager = {Module: module, getState: () => Uint8Array.of(1, 2)};
    const instance = {
      Module: module,
      on: (event: string, callback: () => void) => {callbacks.set(event, callback);},
      downloadType: {rom: {dontExtractIfCore: [] as string[]}},
      gameManager: manager,
    };
    runtimeWindow.EJS_emulator = instance;
    const start = runtimeWindow.document.createElement("button");
    start.className = "ejs_start_button";
    runtimeWindow.document.body.append(start);
    (runtimeWindow.EJS_ready as () => void)();
    callbacks.get("saveDatabaseLoaded")!();
    fs.writeFile("srally2.zip", new Uint8Array([0]));

    // Simulate 3 cold 20-second Range fetches (60s total > 30s init deadline).
    holdReads = true;
    const gameMock = openMocks.find(entry => entry.url.endsWith("/srally2.zip"))!;
    for (let round = 0; round < 3; round++) {
      nodes.get("/srally2.zip")!.stream_ops.read!({position: round * 4}, new Uint8Array(4), 0, 4, round * 4);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(player.getState()).toBe("MOUNTING");
      gameMock.releaseNext!();
      await vi.advanceTimersByTimeAsync(0);
    }

    (runtimeWindow.EJS_onGameStart as () => void)();
    await mounting;
    expect(player.getState()).toBe("RUNNING");
    expect(vi.getTimerCount()).toBe(0);
    await player.exit();
  });

  it("survives >30s chained re-entrant synchronous Asyncify reads via diagnostic byte progress and still times out on true stall", async () => {
    vi.useFakeTimers();
    const setupChainedSupermodel = async () => {
      const {envelope, assets} = arcadeEnvelope("supermodel");
      const frame = document.createElement("iframe");
      document.body.append(frame);
      const runtimeWindow = frame.contentWindow as Window & Record<string, unknown>;
      runtimeWindow.fetch = vi.fn(async () => new Response("{}"));
      const host: RuntimeHostV1 = {
        signal: new AbortController().signal, reportDiagnostic: vi.fn(),
        mountFrame: async () => ({contentWindow: runtimeWindow, element: frame, origin: location.origin}),
        loadRestore: async () => null,
      };
      const player = await createEmulatorJsPlayer(envelope, host, assets);
      const mounting = player.mount(document.createElement("div"));
      await vi.advanceTimersByTimeAsync(0);
      expect(bootstrapContentSession).toHaveBeenCalledWith(expect.objectContaining({fetchPolicy: supermodelZipFetchPolicy}));

      type Node = {usedBytes: number; stream_ops: {read?: (stream: unknown, buffer: Uint8Array, offset: number, length: number, position: number) => number}};
      const nodes = new Map<string, Node>();
      const normalize = (path: string) => path.startsWith("/") ? path : `/${path}`;
      const fs = {
        analyzePath: (path: string) => ({exists: nodes.has(normalize(path))}),
        writeFile: (path: string, bytes: Uint8Array) => {nodes.set(normalize(path), {usedBytes: bytes.length, stream_ops: {}});},
        lookupPath: (path: string) => ({node: nodes.get(normalize(path))!}),
      };
      let nextReentry: (() => void) | null = null;
      const State = {Normal: 0, Unwinding: 1, Rewinding: 2};
      const asyncify = {
        state: State.Normal, State,
        handleSleep(start: (wake: (value: number) => void) => void) {
          start(() => {
            this.state = State.Normal;
            // Real Emscripten Asyncify synchronously rewinds Wasm and enters the next
            // stream_ops.read() BEFORE asyncify-content-read.ts finally { range.end(); }.
            const reentry = nextReentry;
            nextReentry = null;
            reentry?.();
          });
          this.state = State.Unwinding;
          return 0;
        },
      };
      const module = {
        FS: fs, HEAPU8: Uint8Array.of(0, 1, 2, 3), cwrap: () => () => "2|1|1",
        retromContentIOAsyncify: () => asyncify,
      };
      const callbacks = new Map<string, () => void>();
      const manager = {Module: module, getState: () => Uint8Array.of(1, 2)};
      runtimeWindow.EJS_emulator = {
        Module: module,
        on: (event: string, callback: () => void) => {callbacks.set(event, callback);},
        downloadType: {rom: {dontExtractIfCore: [] as string[]}},
        gameManager: manager,
      };
      const start = runtimeWindow.document.createElement("button");
      start.className = "ejs_start_button";
      runtimeWindow.document.body.append(start);
      (runtimeWindow.EJS_ready as () => void)();
      callbacks.get("saveDatabaseLoaded")!();
      fs.writeFile("srally2.zip", new Uint8Array([0]));
      const onDiagnostic = vi.mocked(bootstrapContentSession).mock.calls.at(-1)?.[0].onDiagnostic;
      const emitProgress = (networkBytes: number, persistentHitBytes = 0) => onDiagnostic?.({
        sessionId: "s", operation: "READ", codeNumber: 0, counts: {networkBytes, persistentHitBytes} as never,
      });
      const gameMock = openMocks.filter(entry => entry.url.endsWith("/srally2.zip")).at(-1)!;
      const startRead = (round: number) => {
        nodes.get("/srally2.zip")!.stream_ops.read!({position: round * 4}, new Uint8Array(4), 0, 4, round * 4);
      };
      return {
        player, mounting, runtimeWindow, gameMock, emitProgress, startRead,
        setNextReentry(fn: (() => void) | null) {nextReentry = fn;},
      };
    };

    // Part 1: >30s active transfer survives BOTH streaming diagnostic progress on one slow read
    // AND chained re-entrant synchronous wake() where suspended oscillates 1 -> 2 -> 1 -> 2.
    holdReads = true;
    const active = await setupChainedSupermodel();
    active.startRead(0);
    // Keep read #0 in flight for 45s (>30s) while diagnostic network/persistent bytes stream every 15s.
    for (let step = 1; step <= 3; step++) {
      await vi.advanceTimersByTimeAsync(15_000);
      active.emitProgress(step * 524_288, step * 262_144);
      expect(active.player.getState()).toBe("MOUNTING");
    }
    // Synchronously chain reads #1 and #2 inside wake() so suspended stays >= 1 across 40 more seconds.
    active.setNextReentry(() => active.startRead(1));
    active.gameMock.releaseNext!();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(active.player.getState()).toBe("MOUNTING");
    active.setNextReentry(() => active.startRead(2));
    active.gameMock.releaseNext!();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(active.player.getState()).toBe("MOUNTING");
    active.gameMock.releaseNext!();
    await vi.advanceTimersByTimeAsync(0);
    (active.runtimeWindow.EJS_onGameStart as () => void)();
    await active.mounting;
    expect(active.player.getState()).toBe("RUNNING");
    expect(vi.getTimerCount()).toBe(0);
    await active.player.exit();

    // Part 2: Genuine 30s stall after active chained reads still fires PLAYER_RESOURCE_IDLE_TIMEOUT.
    holdReads = true;
    const stalled = await setupChainedSupermodel();
    const failed = stalled.mounting.then(() => null, (error: unknown) => error);
    stalled.startRead(0);
    await vi.advanceTimersByTimeAsync(20_000);
    stalled.emitProgress(2_097_152);
    stalled.setNextReentry(() => stalled.startRead(1));
    stalled.gameMock.releaseNext!();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(stalled.player.getState()).toBe("MOUNTING");
    stalled.emitProgress(4_194_304);
    stalled.setNextReentry(() => stalled.startRead(2));
    stalled.gameMock.releaseNext!();
    await vi.advanceTimersByTimeAsync(0);
    // Now stall on read #2: even repeated diagnostics with unchanged totals must NOT reset the 30s deadline.
    stalled.emitProgress(4_194_304);
    await vi.advanceTimersByTimeAsync(15_000);
    stalled.emitProgress(4_194_304);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(stalled.player.getState()).toBe("MOUNTING");
    await vi.advanceTimersByTimeAsync(1);
    const error = await failed;
    expect(error).toMatchObject({code: "PLAYER_RESOURCE_IDLE_TIMEOUT"});
    expect(stalled.player.getState()).toBe("FAILED");
    await stalled.player.exit();
  });

  it("preloads all fbneo game, parent and BIOS Range sources before starting in PRELOAD mode", async () => {
    const {envelope, assets} = arcadeEnvelope("fbneo");
    const prepare = vi.spyOn(ProviderContentPreload.prototype, "prepare").mockResolvedValue();
    const closePreload = vi.spyOn(ProviderContentPreload.prototype, "close").mockImplementation(() => {});
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const runtimeWindow = frame.contentWindow as Window & Record<string, unknown>;
    runtimeWindow.fetch = vi.fn(async () => new Response("{}"));
    const host: RuntimeHostV1 = {
      signal: new AbortController().signal, reportDiagnostic: vi.fn(), contentLoading: "PRELOAD",
      mountFrame: async () => ({contentWindow: runtimeWindow, element: frame, origin: location.origin}),
      loadRestore: async () => null,
    };
    const player = await createEmulatorJsPlayer(envelope, host, assets);
    const mounting = player.mount(document.createElement("div"));
    await vi.waitFor(() => expect(runtimeWindow.document.querySelector("script[data-retrom-loader]")).not.toBeNull());

    expect(prepare).toHaveBeenCalledOnce();
    const preloadedSources = prepare.mock.calls[0]![0];
    expect(preloadedSources).toEqual([
      expect.objectContaining({sizeBytes: 1_560_000, purpose: "GAME", transport: "RANGE_REQUIRED"}),
      expect.objectContaining({sizeBytes: 17_600_000, purpose: "GAME", transport: "RANGE_REQUIRED"}),
      expect.objectContaining({sizeBytes: 1_862_445, purpose: "FIRMWARE", transport: "RANGE_REQUIRED"}),
    ]);
    expect(closePreload).not.toHaveBeenCalled();

    runtimeWindow.EJS_Runtime = async () => ({_retrom_content_load_result: () => 1});
    await (runtimeWindow.EJS_Runtime as (config: object) => Promise<unknown>)({});
    runtimeWindow.EJS_emulator = {on: vi.fn(), gameManager: {getState: () => new Uint8Array([1])}};
    (runtimeWindow.EJS_ready as () => void)();
    (runtimeWindow.EJS_onGameStart as () => void)();
    await mounting;
    expect(player.getState()).toBe("RUNNING");
    await player.exit();
    expect(closePreload).toHaveBeenCalledOnce();
  });

  it("streams Content I/O Range networkBytes into EmulatorJS startup tasks during cold arcade mount and stops at RUNNING", async () => {
    const {envelope, assets} = arcadeEnvelope("fbneo");
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const runtimeWindow = frame.contentWindow as Window & Record<string, unknown>;
    runtimeWindow.fetch = vi.fn(async () => new Response("{}"));
    const host: RuntimeHostV1 = {
      signal: new AbortController().signal, reportDiagnostic: vi.fn(),
      mountFrame: async () => ({contentWindow: runtimeWindow, element: frame, origin: location.origin}),
      loadRestore: async () => null,
    };
    const player = await createEmulatorJsPlayer(envelope, host, assets);
    const taskEvents: Array<{kind: string; state: string; progress: {loadedBytes: number; totalBytes: number | null} | null}> = [];
    player.subscribe(event => {if (event.type === "LOAD_TASK") {taskEvents.push(event.task);}});
    const mounting = player.mount(document.createElement("div"));
    await vi.waitFor(() => expect(runtimeWindow.document.querySelector("script[data-retrom-loader]")).not.toBeNull());

    const onDiagnostic = vi.mocked(bootstrapContentSession).mock.calls.at(-1)?.[0].onDiagnostic;
    const emitNetwork = (networkBytes: number) => onDiagnostic?.({
      sessionId: "s", operation: "READ", codeNumber: 0, counts: {networkBytes} as never,
    });

    emitNetwork(524_288);
    emitNetwork(1_572_864);
    expect(taskEvents.slice(-2)).toEqual([
      expect.objectContaining({kind: "GAME_START", state: "RUNNING", progress: {loadedBytes: 524_288, totalBytes: null}}),
      expect.objectContaining({kind: "GAME_START", state: "RUNNING", progress: {loadedBytes: 1_572_864, totalBytes: null}}),
    ]);

    runtimeWindow.EJS_Runtime = async () => ({_retrom_content_load_result: () => 1});
    await (runtimeWindow.EJS_Runtime as (config: object) => Promise<unknown>)({});
    runtimeWindow.EJS_emulator = {on: vi.fn(), gameManager: {getState: () => new Uint8Array([1])}};
    (runtimeWindow.EJS_ready as () => void)();
    (runtimeWindow.EJS_onGameStart as () => void)();
    await mounting;
    const countAtRunning = taskEvents.length;
    emitNetwork(4_194_304);
    expect(taskEvents.length).toBe(countAtRunning);
    await player.exit();
  });
});

vi.mock("../../content-io/bootstrap.js", () => ({bootstrapContentSession: vi.fn(async () => ({
  open: vi.fn(async (source: {url: string; sizeBytes: number}) => {
    const fillByte = source.url.endsWith("/wofj.zip") || source.url.endsWith("/srally2.zip") ? 1
      : source.url.endsWith("/wof.zip") ? 2 : 3;
    const record: {url: string; close: ReturnType<typeof vi.fn>; readInto: ReturnType<typeof vi.fn>; releaseNext?: () => void; abortNext?: (error: Error) => void} = {
      url: source.url,
      close: vi.fn(async () => {
        const abort = record.abortNext;
        record.releaseNext = undefined;
        record.abortNext = undefined;
        abort?.(new Error("ABORTED"));
      }),
      readInto: vi.fn(),
    };
    record.readInto = vi.fn(async (_offset: number, bytes: Uint8Array) => {
      if (holdReads) {
        await new Promise<void>((resolve, reject) => {
          record.releaseNext = resolve;
          record.abortNext = reject;
        });
        record.releaseNext = undefined;
        record.abortNext = undefined;
      }
      bytes.fill(fillByte);
      return bytes.byteLength;
    });
    openMocks.push(record);
    return {
      abi: "content-io-v1", id: `reader-${openMocks.length}`, sizeBytes: source.sizeBytes,
      tryReadInto: vi.fn(() => null), readInto: record.readInto, close: record.close,
    };
  }),
  materialize: vi.fn(() => {throw new Error("EAGER_MATERIALIZE_UNEXPECTED");}),
  close: vi.fn(async () => {}),
  fail: vi.fn(),
}))}));

vi.mock("../../provider/core-assets.js", () => ({loadCoreAsset: vi.fn(async () => new Uint8Array([1]))}));
