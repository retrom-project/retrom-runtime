// @vitest-environment jsdom
import {createHash} from "node:crypto";
import {describe, expect, it, vi} from "vitest";
import type {AdapterContentSession} from "../provider/content-inputs.js";
import {mountEka2l1} from "./adapter.js";
import type {Eka2l1Core, Eka2l1CoreEvent, Eka2l1ModuleLoader} from "./core.js";
import type {Eka2l1FS} from "./native-saves.js";

function sha(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function createFakeFS(): Eka2l1FS {
  const dirs = new Set<string>(["/"]);
  const files = new Map<string, Uint8Array>();
  return {
    mkdirTree(path: string) {dirs.add(path);},
    writeFile(path: string, data: Uint8Array) {files.set(path, data.slice());},
    readFile(path: string) {const d = files.get(path); if (!d) {throw new Error("ENOENT");} return d.slice();},
    readdir() {return [];},
    stat(path: string) {
      const f = files.get(path);
      if (f) {return {size: f.byteLength, mode: 0o100644};}
      if (dirs.has(path)) {return {size: 0, mode: 0o040755};}
      throw new Error("ENOENT");
    },
    isDir: mode => (mode & 0o170000) === 0o040000,
    isFile: mode => (mode & 0o170000) === 0o100000,
  };
}

function createFixtureSession(
  byUrl: Map<string, Uint8Array>,
  rangeReadInto: () => Promise<number>,
): {session: AdapterContentSession; getRomReleased: () => number} {
  const opened = new Map<number, Uint8Array>();
  let nextReaderId = 1;
  let romReleased = 0;
  const session = {
    inputPolicy: (role: string) => role === "rom" || role === "rofs"
      ? {mode: "RANGE", bridge: "WASMFS", result: "READER", maxFileBytes: 256 * 1024 * 1024, workspace: "NONE", writes: "DENY", contentLengthPolicy: "EXACT_IF_PRESENT"}
      : {mode: "EAGER", bridge: "NONE", result: role === "external" ? "BLOB" : "BYTES", maxFileBytes: 256 * 1024 * 1024, workspace: "NONE", writes: "DENY", contentLengthPolicy: "EXACT_IF_PRESENT"},
    open: async (source: {url: string}) => {
      const bytes = byUrl.get(source.url)!;
      const id = nextReaderId++;
      opened.set(id, bytes);
      return {
        id,
        sizeBytes: bytes.byteLength,
        readInto: rangeReadInto,
        tryReadInto: () => null,
        close: async () => {opened.delete(id);},
      };
    },
    materialize: async (id: number, req: {kind: string}) => {
      const bytes = opened.get(id)!;
      if (req.kind === "BLOB") {
        return {kind: "BLOB", blob: new Blob([bytes as Uint8Array<ArrayBuffer>]), release: async () => {romReleased++;}};
      }
      return {kind: "BYTES", bytes};
    },
    closeFile: async (id: number) => {opened.delete(id);},
  } as unknown as AdapterContentSession;
  return {session, getRomReleased: () => romReleased};
}

describe("eka2l1 firmware content-read-v1 error & lifecycle edges", () => {
  const gameBytes = Uint8Array.of(10, 20, 30);
  const romBytes = Uint8Array.of(0x1f, 0x8b, 0x08, 0x00, 1, 2, 3, 4);
  const rofsBytes = new Uint8Array(4096);
  const mjsBytes = new TextEncoder().encode("export default () => {};");
  const wasmBytes = Uint8Array.of(0, 97, 115, 109);
  const dataBytes = Uint8Array.of(42);
  const byUrl = new Map<string, Uint8Array>([
    ["https://game.test/demo.sisx", gameBytes],
    ["https://bios.test/symbian_s60v3.rom", romBytes],
    ["https://bios.test/symbian_s60v3_rofs.zip", rofsBytes],
    ["https://rt.test/assets/eka2l1/eka2l1.mjs", mjsBytes],
    ["https://rt.test/assets/eka2l1/eka2l1.wasm", wasmBytes],
    ["https://rt.test/assets/eka2l1/eka2l1.data", dataBytes],
  ]);
  const assetIndex = {
    "assets/eka2l1/eka2l1.mjs": {sha256: sha(mjsBytes), sizeBytes: mjsBytes.byteLength},
    "assets/eka2l1/eka2l1.wasm": {sha256: sha(wasmBytes), sizeBytes: wasmBytes.byteLength},
    "assets/eka2l1/eka2l1.data": {sha256: sha(dataBytes), sizeBytes: dataBytes.byteLength},
  };
  const baseConfig = {
    game: {url: "https://game.test/demo.sisx", sha256: sha(gameBytes), sizeBytes: gameBytes.byteLength},
    bios: [{logicalName: "symbian_s60v3.rom", url: "https://bios.test/symbian_s60v3.rom", sha256: sha(romBytes), sizeBytes: romBytes.byteLength}],
    rofs: {kind: "SEEKABLE_BLOB" as const, rangeRequired: true as const, url: "https://bios.test/symbian_s60v3_rofs.zip", sha256: sha(rofsBytes), sizeBytes: rofsBytes.byteLength},
    runtimeBaseUrl: "https://rt.test/assets/eka2l1/",
    assetIndex,
    rotation: 0 as const,
  };

  it("reports fatal mid-read ROFS failures and transitions the SAB slot to closedState (4) to wake blocked threads", async () => {
    const sab = new SharedArrayBuffer(64 + 256 * 1024 + 64);
    const control = new Int32Array(sab, 0, 16);
    let emitEvent: ((e: Eka2l1CoreEvent) => void) | undefined;
    let emitResult: ((id: number, ok: boolean, payload: Record<string, unknown>) => void) | undefined;
    let nextId = 1;

    const fakeCore: Eka2l1Core = {
      HEAPU8: new Uint8Array(sab),
      HEAPF32: new Float32Array(1024),
      FS: createFakeFS(),
      ccall: name => {
        if (name === "eka2l1_web_register_content_file") {return 0;}
        const id = nextId++;
        queueMicrotask(() => emitResult?.(id, true, {}));
        return id;
      },
      _malloc: () => 64,
      _free: () => undefined,
      _eka2l1_web_abi_version: () => 1,
      _eka2l1_web_get_content_read_slot: () => {Atomics.store(control, 1, 1); return 0;},
      _eka2l1_web_init: () => {queueMicrotask(() => emitEvent?.({type: "ready", payload: {}, at: 0})); return 1;},
      _eka2l1_web_shutdown: () => {queueMicrotask(() => emitEvent?.({type: "shutdown", payload: {}, at: 1}));},
      _eka2l1_web_key: () => undefined,
      _eka2l1_web_touch: () => undefined,
      _eka2l1_web_set_paused: () => undefined,
      _eka2l1_web_set_rotation: () => undefined,
      _eka2l1_web_set_video_mode: () => undefined,
      _eka2l1_web_set_render_surface_size: () => undefined,
      _eka2l1_web_audio_read: () => 0,
      _eka2l1_web_set_master_volume: () => undefined,
      _eka2l1_web_frame_count: () => 1,
      _eka2l1_web_screen_width: () => 240,
      _eka2l1_web_screen_height: () => 320,
    };
    const loader: Eka2l1ModuleLoader = async () => ({
      default: async (opts: Record<string, unknown>) => {
        emitEvent = opts.onCoreEvent as typeof emitEvent;
        emitResult = opts.onCommandResult as typeof emitResult;
        return fakeCore;
      },
    });
    const {session, getRomReleased} = createFixtureSession(byUrl, async () => {throw new Error("HTTP 500 simulated ROFS drop");});
    const failures: Error[] = [];
    const target = document.createElement("div");
    document.body.append(target);

    const adapter = await mountEka2l1(
      baseConfig, target, window, null, () => undefined, () => undefined, err => failures.push(err),
      undefined, loader, {contentSession: session, assetIndex},
    );

    // Worker issues ROFS read (ID 1) -> simulated HTTP 500 -> slot transitions to closedState (4) & onFailure fires.
    Atomics.store(control, 2, 1);
    Atomics.store(control, 4, 0);
    Atomics.store(control, 7, 16);
    Atomics.store(control, 9, 1);
    Atomics.store(control, 10, 0);
    Atomics.store(control, 11, 0);
    Atomics.store(control, 0, 1);
    Atomics.notify(control, 0);

    await vi.waitFor(() => expect(Atomics.load(control, 0)).toBe(4), {timeout: 3000});
    expect(Atomics.load(control, 6)).toBe(1);
    expect(failures.length).toBe(1);

    await adapter.exit();
    expect(getRomReleased()).toBe(1);
    target.remove();
  });

  it("cleans up immediately without waiting 2s for shutdown when content-read-v1 registration fails before init", async () => {
    let shutdownCalls = 0;
    const fakeCore: Eka2l1Core = {
      HEAPU8: new Uint8Array(new SharedArrayBuffer(1024)),
      HEAPF32: new Float32Array(256),
      FS: createFakeFS(),
      ccall: () => 0,
      _malloc: () => 64,
      _free: () => undefined,
      _eka2l1_web_abi_version: () => 1,
      _eka2l1_web_init: () => 1,
      _eka2l1_web_shutdown: () => {shutdownCalls++;},
      _eka2l1_web_key: () => undefined,
      _eka2l1_web_touch: () => undefined,
      _eka2l1_web_set_paused: () => undefined,
      _eka2l1_web_set_rotation: () => undefined,
      _eka2l1_web_set_video_mode: () => undefined,
      _eka2l1_web_set_render_surface_size: () => undefined,
      _eka2l1_web_audio_read: () => 0,
      _eka2l1_web_set_master_volume: () => undefined,
      _eka2l1_web_frame_count: () => 0,
      _eka2l1_web_screen_width: () => 240,
      _eka2l1_web_screen_height: () => 320,
    };
    const loader: Eka2l1ModuleLoader = async () => ({default: async () => fakeCore});
    const {session, getRomReleased} = createFixtureSession(byUrl, async () => 0);
    const target = document.createElement("div");
    document.body.append(target);

    const t0 = performance.now();
    await expect(mountEka2l1(
      baseConfig, target, window, null, () => undefined, () => undefined, () => undefined,
      undefined, loader, {contentSession: session, assetIndex},
    )).rejects.toThrow(/ABI_MISMATCH/u);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(shutdownCalls).toBe(0);
    expect(getRomReleased()).toBe(1);
    target.remove();
  });

  it("reports fatal mid-read SEEKABLE_BLOB ROM failures (ID 0) and wakes blocked threads via closedState (4)", async () => {
    const sab = new SharedArrayBuffer(64 + 256 * 1024 + 64);
    const control = new Int32Array(sab, 0, 16);
    let emitEvent: ((e: Eka2l1CoreEvent) => void) | undefined;
    let emitResult: ((id: number, ok: boolean, payload: Record<string, unknown>) => void) | undefined;
    let nextId = 1;

    const fakeCore: Eka2l1Core = {
      HEAPU8: new Uint8Array(sab),
      HEAPF32: new Float32Array(1024),
      FS: createFakeFS(),
      ccall: name => {
        if (name === "eka2l1_web_register_content_file") {return 0;}
        const id = nextId++;
        queueMicrotask(() => emitResult?.(id, true, {}));
        return id;
      },
      _malloc: () => 64,
      _free: () => undefined,
      _eka2l1_web_abi_version: () => 1,
      _eka2l1_web_get_content_read_slot: () => {Atomics.store(control, 1, 1); return 0;},
      _eka2l1_web_init: () => {queueMicrotask(() => emitEvent?.({type: "ready", payload: {}, at: 0})); return 1;},
      _eka2l1_web_shutdown: () => {queueMicrotask(() => emitEvent?.({type: "shutdown", payload: {}, at: 1}));},
      _eka2l1_web_key: () => undefined,
      _eka2l1_web_touch: () => undefined,
      _eka2l1_web_set_paused: () => undefined,
      _eka2l1_web_set_rotation: () => undefined,
      _eka2l1_web_set_video_mode: () => undefined,
      _eka2l1_web_set_render_surface_size: () => undefined,
      _eka2l1_web_audio_read: () => 0,
      _eka2l1_web_set_master_volume: () => undefined,
      _eka2l1_web_frame_count: () => 1,
      _eka2l1_web_screen_width: () => 240,
      _eka2l1_web_screen_height: () => 320,
    };
    const loader: Eka2l1ModuleLoader = async () => ({
      default: async (opts: Record<string, unknown>) => {
        emitEvent = opts.onCoreEvent as typeof emitEvent;
        emitResult = opts.onCommandResult as typeof emitResult;
        return fakeCore;
      },
    });
    const {session} = createFixtureSession(byUrl, async () => {throw new Error("HTTP 503 simulated ROM Range drop");});
    const failures: Error[] = [];
    const target = document.createElement("div");
    document.body.append(target);

    const adapter = await mountEka2l1(
      {
        ...baseConfig,
        bios: [],
        rom: {kind: "SEEKABLE_BLOB", rangeRequired: true, url: "https://bios.test/symbian_s60v3.rom", sha256: sha(romBytes), sizeBytes: romBytes.byteLength},
      },
      target, window, null, () => undefined, () => undefined, err => failures.push(err),
      undefined, loader, {contentSession: session, assetIndex},
    );

    // Worker issues ROM Range read (ID 0) -> simulated HTTP 503 -> slot closes (4) & onFailure fires.
    Atomics.store(control, 2, 1);
    Atomics.store(control, 4, 0);
    Atomics.store(control, 7, 8);
    Atomics.store(control, 9, 0);
    Atomics.store(control, 10, 0);
    Atomics.store(control, 11, 0);
    Atomics.store(control, 0, 1);
    Atomics.notify(control, 0);

    await vi.waitFor(() => expect(Atomics.load(control, 0)).toBe(4), {timeout: 3000});
    expect(Atomics.load(control, 6)).toBe(1);
    expect(failures.length).toBe(1);

    await adapter.exit();
    target.remove();
  });
});
