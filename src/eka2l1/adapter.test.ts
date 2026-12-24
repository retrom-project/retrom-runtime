// @vitest-environment jsdom
import {createHash} from "node:crypto";
import {describe, expect, it, vi} from "vitest";
import {mountEka2l1} from "./adapter.js";
import type {Eka2l1Core, Eka2l1CoreEvent, Eka2l1ModuleLoader} from "./core.js";
import {eka2l1KeyCodes} from "./input.js";
import {encodeSave, saveFormat} from "./save.js";
import type {AdapterContentSession} from "../provider/content-inputs.js";

function sha(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function createFakeMemFS() {
  const dirs = new Set<string>(["/", "/data", "/data/drives", "/data/drives/c", "/data/drives/e", "/inbox"]);
  const files = new Map<string, Uint8Array>();
  const mkdirTree = (path: string) => {
    let cur = "";
    for (const part of path.split("/").filter(Boolean)) {
      cur += `/${part}`;
      dirs.add(cur);
    }
  };
  const writeFile = (path: string, bytes: Uint8Array, opts?: {flags?: string | number}) => {
    const i = path.lastIndexOf("/");
    if (i > 0) {mkdirTree(path.slice(0, i));}
    if (opts?.flags === "a" && files.has(path)) {
      const prev = files.get(path)!;
      const merged = new Uint8Array(prev.byteLength + bytes.byteLength);
      merged.set(prev, 0);
      merged.set(bytes, prev.byteLength);
      files.set(path, merged);
      return;
    }
    files.set(path, Uint8Array.from(bytes));
  };
  return {
    files,
    fs: {
      mkdirTree,
      writeFile,
      readFile: (p: string) => {const v = files.get(p); if (!v) {throw new Error("ENOENT");} return v;},
      readdir: (dir: string) => {
        const pre = dir === "/" ? "/" : `${dir}/`;
        const names = new Set<string>();
        for (const k of [...dirs, ...files.keys()]) {
          if (k.startsWith(pre)) {
            const rest = k.slice(pre.length);
            if (rest && !rest.includes("/")) {names.add(rest);}
          }
        }
        return [".", "..", ...names];
      },
      stat: (p: string) => files.has(p) ? {size: files.get(p)!.byteLength, mode: 0o100644}
        : dirs.has(p) ? {size: 0, mode: 0o040755} : (() => {throw new Error("ENOENT");})(),
      isDir: (m: number) => (m & 0o170000) === 0o040000,
      isFile: (m: number) => (m & 0o170000) === 0o100000,
    },
  };
}

describe("mountEka2l1 adapter", () => {
  it("mounts ROM+RPKG+SISX, restores native save, forwards input, handles pause/exit, and reports clean app exit", async () => {
    const gameBytes = Uint8Array.of(1, 2, 3, 4);
    const romBytes = Uint8Array.of(5, 6, 7);
    const rpkgBytes = Uint8Array.of(8, 9);
    const mjsBytes = new TextEncoder().encode("export default () => {};");
    const wasmBytes = Uint8Array.of(0, 97, 115, 109);
    const dataBytes = Uint8Array.of(42);
    const byUrl = new Map<string, Uint8Array>([
      ["https://game.test/mario.sisx", gameBytes],
      ["https://bios.test/symbian.rom", romBytes],
      ["https://bios.test/symbian.rpkg", rpkgBytes],
      ["https://rt.test/assets/eka2l1/eka2l1.mjs", mjsBytes],
      ["https://rt.test/assets/eka2l1/eka2l1.wasm", wasmBytes],
      ["https://rt.test/assets/eka2l1/eka2l1.data", dataBytes],
    ]);

    const mem = createFakeMemFS();
    const calls: string[] = [];
    const keys: [number, number][] = [];
    let emitEvent: ((e: Eka2l1CoreEvent) => void) | undefined;
    let emitResult: ((id: number, ok: boolean, payload: Record<string, unknown>) => void) | undefined;
    let nextId = 1;
    let frames = 12;
    let width = 240;
    let height = 320;
    let pausedFlag = 0;

    const fakeCore: Eka2l1Core = {
      HEAPU8: new Uint8Array(4096),
      HEAPF32: new Float32Array(1024),
      FS: mem.fs,
      ccall: (name, _ret, _types, args) => {
        calls.push(`${name}:${JSON.stringify(args)}`);
        const id = nextId++;
        queueMicrotask(() => emitResult?.(id, true, {}));
        return id;
      },
      _malloc: () => 64,
      _free: () => undefined,
      _eka2l1_web_abi_version: () => 1,
      _eka2l1_web_init: () => {
        calls.push("init");
        queueMicrotask(() => emitEvent?.({type: "ready", payload: {}, at: 0}));
        return 1;
      },
      _eka2l1_web_shutdown: () => {
        calls.push("shutdown");
        queueMicrotask(() => emitEvent?.({type: "shutdown", payload: {}, at: 1}));
      },
      _eka2l1_web_key: (c, p) => {keys.push([c, p]);},
      _eka2l1_web_touch: () => undefined,
      _eka2l1_web_set_paused: p => {pausedFlag = p;},
      _eka2l1_web_set_rotation: deg => {calls.push(`rot:${deg}`); width = deg % 180 ? 320 : 240; height = deg % 180 ? 240 : 320;},
      _eka2l1_web_audio_read: () => 0,
      _eka2l1_web_set_master_volume: () => undefined,
      _eka2l1_web_frame_count: () => frames,
      _eka2l1_web_screen_width: () => width,
      _eka2l1_web_screen_height: () => height,
    };

    const loader: Eka2l1ModuleLoader = async () => ({
      default: async (opts: Record<string, unknown>) => {
        emitEvent = opts.onCoreEvent as typeof emitEvent;
        emitResult = opts.onCommandResult as typeof emitResult;
        expect(opts.wasmBinary).toBeInstanceOf(Uint8Array);
        expect(typeof opts.mainScriptUrlOrBlob).toBe("string");
        return fakeCore;
      },
    });

    const opened = new Map<number, Uint8Array>();
    let nextReaderId = 1;
    const contentSession = {
      inputPolicy: () => ({mode: "EAGER", bridge: "NONE", result: "BYTES", maxFileBytes: 256 * 1024 * 1024, workspace: "NONE", writes: "DENY", contentLengthPolicy: "EXACT_IF_PRESENT"}),
      open: async (source: {url: string}) => {
        const data = byUrl.get(source.url);
        if (!data) {throw new Error(`unexpected ${source.url}`);}
        const id = nextReaderId++;
        opened.set(id, data);
        return {id, sizeBytes: data.byteLength, close: async () => {opened.delete(id);}};
      },
      materialize: async (id: number) => ({kind: "BYTES", bytes: opened.get(id)!}),
      closeFile: async (id: number) => {opened.delete(id);},
    } as unknown as AdapterContentSession;

    const restore = encodeSave(sha(gameBytes), [["c/private/2001/slot1.sav", Uint8Array.of(7, 8, 9)]]);
    const target = document.createElement("div");
    document.body.append(target);
    const onExitRequested = vi.fn();
    const onFailure = vi.fn();
    const assetIndex = {
      "assets/eka2l1/eka2l1.mjs": {sha256: sha(mjsBytes), sizeBytes: mjsBytes.byteLength},
      "assets/eka2l1/eka2l1.wasm": {sha256: sha(wasmBytes), sizeBytes: wasmBytes.byteLength},
      "assets/eka2l1/eka2l1.data": {sha256: sha(dataBytes), sizeBytes: dataBytes.byteLength},
    };

    const adapter = await mountEka2l1(
      {
        game: {url: "https://game.test/mario.sisx", sha256: sha(gameBytes), sizeBytes: gameBytes.byteLength},
        bios: [
          {logicalName: "symbian.rom", url: "https://bios.test/symbian.rom", sha256: sha(romBytes), sizeBytes: romBytes.byteLength},
          {logicalName: "symbian.rpkg", url: "https://bios.test/symbian.rpkg", sha256: sha(rpkgBytes), sizeBytes: rpkgBytes.byteLength},
        ],
        runtimeBaseUrl: "https://rt.test/assets/eka2l1/",
        assetIndex,
        rotation: 270,
      },
      target,
      window,
      restore,
      () => undefined,
      onExitRequested,
      onFailure,
      undefined,
      loader,
      {contentSession, assetIndex},
    );

    expect(calls).toEqual([
      "init",
      "eka2l1_web_install_rom:[\"/inbox/symbian.rom\",\"/inbox/symbian.rpkg\"]",
      "eka2l1_web_boot_device:[0,\"ekalynx\"]",
      "eka2l1_web_install_package:[\"/inbox/game.sisx\",1]",
      "rot:270",
      "eka2l1_web_launch_app:[0]",
    ]);
    expect(Array.from(mem.files.get("/data/drives/c/private/2001/slot1.sav") ?? [])).toEqual([7, 8, 9]);
    expect(adapter.getFrameCount?.()).toBe(12);
    expect(adapter.getDisplayAspectRatio?.()).toBeCloseTo(320 / 240);

    // Keyboard down + pause must release held key BEFORE blocking further presses.
    window.dispatchEvent(new KeyboardEvent("keydown", {code: "Enter"}));
    await adapter.pause();
    expect(pausedFlag).toBe(1);
    expect(keys).toEqual([[eka2l1KeyCodes.FIRE, 1], [eka2l1KeyCodes.FIRE, 0]]);
    await adapter.resume();
    expect(pausedFlag).toBe(0);

    // In-game native save capture + acknowledge.
    mem.fs.writeFile("/data/drives/c/private/2001/slot1.sav", Uint8Array.of(7, 8, 10));
    const cp = await adapter.checkpoint();
    expect(cp.format).toBe(saveFormat);
    await adapter.acknowledgeCheckpoint?.(cp);

    // Clean guest exit reports EXIT_REQUESTED exactly once.
    emitEvent?.({type: "app-exited", payload: {uid: 1, exitType: 0}, at: 2});
    emitEvent?.({type: "app-exited", payload: {uid: 1, exitType: 0}, at: 3});
    expect(onExitRequested).toHaveBeenCalledTimes(1);
    expect(onFailure).not.toHaveBeenCalled();

    frames = 99;
    expect(adapter.getFrameCount?.()).toBe(99);
    await adapter.exit();
    expect(adapter.getCanvas()).toBeNull();
    expect(calls).toContain("shutdown");
    target.remove();
  });

  it("streams Blob firmware payloads cleanly and wires fs_write_seq into native saves", async () => {
    const gameBytes = Uint8Array.of(10, 20, 30);
    const romBytes = Uint8Array.of(1, 2, 3, 4, 5);
    const rpkgBytes = Uint8Array.of(6, 7, 8, 9);
    const mjsBytes = new TextEncoder().encode("export default () => {};");
    const wasmBytes = Uint8Array.of(0, 97, 115, 109);
    const dataBytes = Uint8Array.of(42);
    const byUrl = new Map<string, Uint8Array>([
      ["https://game.test/demo.sis", gameBytes],
      ["https://bios.test/symbian.rom", romBytes],
      ["https://bios.test/symbian.rpkg", rpkgBytes],
      ["https://rt.test/assets/eka2l1/eka2l1.mjs", mjsBytes],
      ["https://rt.test/assets/eka2l1/eka2l1.wasm", wasmBytes],
      ["https://rt.test/assets/eka2l1/eka2l1.data", dataBytes],
    ]);
    const mem = createFakeMemFS();
    let emitEvent: ((e: Eka2l1CoreEvent) => void) | undefined;
    let emitResult: ((id: number, ok: boolean, payload: Record<string, unknown>) => void) | undefined;
    let nextId = 1;
    let writeSeq = 5;
    const fakeCore: Eka2l1Core = {
      HEAPU8: new Uint8Array(4096),
      HEAPF32: new Float32Array(1024),
      FS: mem.fs,
      ccall: () => {const id = nextId++; queueMicrotask(() => emitResult?.(id, true, {})); return id;},
      _malloc: () => 64,
      _free: () => undefined,
      _eka2l1_web_abi_version: () => 1,
      _eka2l1_web_init: () => {queueMicrotask(() => emitEvent?.({type: "ready", payload: {}, at: 0})); return 1;},
      _eka2l1_web_shutdown: () => {queueMicrotask(() => emitEvent?.({type: "shutdown", payload: {}, at: 1}));},
      _eka2l1_web_key: () => undefined,
      _eka2l1_web_touch: () => undefined,
      _eka2l1_web_set_paused: () => undefined,
      _eka2l1_web_set_rotation: () => undefined,
      _eka2l1_web_audio_read: () => 0,
      _eka2l1_web_set_master_volume: () => undefined,
      _eka2l1_web_frame_count: () => 1,
      _eka2l1_web_screen_width: () => 240,
      _eka2l1_web_screen_height: () => 320,
      _eka2l1_web_fs_write_seq: () => writeSeq,
    };
    const loader: Eka2l1ModuleLoader = async () => ({
      default: async (opts: Record<string, unknown>) => {
        emitEvent = opts.onCoreEvent as typeof emitEvent;
        emitResult = opts.onCommandResult as typeof emitResult;
        return fakeCore;
      },
    });
    const opened = new Map<number, {url: string; bytes: Uint8Array; expectedResult: string}>();
    let nextReaderId = 1;
    let releasedBlobs = 0;
    const contentSession = {
      inputPolicy: (role: string) => ({
        mode: "EAGER",
        bridge: "NONE",
        result: role === "external" ? "BLOB" : "BYTES",
        maxFileBytes: 256 * 1024 * 1024,
        workspace: "NONE",
        writes: "DENY",
        contentLengthPolicy: "EXACT_IF_PRESENT",
      }),
      open: async (source: {url: string}, policy: {result: string}) => {
        const bytes = byUrl.get(source.url)!;
        const id = nextReaderId++;
        opened.set(id, {url: source.url, bytes, expectedResult: policy.result});
        return {id, sizeBytes: bytes.byteLength, close: async () => {opened.delete(id);}};
      },
      materialize: async (id: number, req: {kind: string}) => {
        const entry = opened.get(id)!;
        if (req.kind !== entry.expectedResult) {throw new Error("CONTENT_IO_SOURCE_INVALID");}
        if (req.kind === "BLOB") {
          return {
            kind: "BLOB",
            blob: new Blob([entry.bytes as Uint8Array<ArrayBuffer>]),
            release: async () => {releasedBlobs++;},
          };
        }
        return {kind: "BYTES", bytes: entry.bytes};
      },
      closeFile: async (id: number) => {opened.delete(id);},
    } as unknown as AdapterContentSession;
    const assetIndex = {
      "assets/eka2l1/eka2l1.mjs": {sha256: sha(mjsBytes), sizeBytes: mjsBytes.byteLength},
      "assets/eka2l1/eka2l1.wasm": {sha256: sha(wasmBytes), sizeBytes: wasmBytes.byteLength},
      "assets/eka2l1/eka2l1.data": {sha256: sha(dataBytes), sizeBytes: dataBytes.byteLength},
    };
    const target = document.createElement("div");
    document.body.append(target);
    const adapter = await mountEka2l1(
      {
        game: {url: "https://game.test/demo.sis", sha256: sha(gameBytes), sizeBytes: gameBytes.byteLength},
        bios: [
          {logicalName: "symbian.rom", url: "https://bios.test/symbian.rom", sha256: sha(romBytes), sizeBytes: romBytes.byteLength},
          {logicalName: "symbian.rpkg", url: "https://bios.test/symbian.rpkg", sha256: sha(rpkgBytes), sizeBytes: rpkgBytes.byteLength},
        ],
        runtimeBaseUrl: "https://rt.test/assets/eka2l1/",
        assetIndex,
        rotation: 0,
      },
      target, window, null, () => undefined, () => undefined, () => undefined, undefined, loader, {contentSession, assetIndex},
    );
    expect(Array.from(mem.files.get("/inbox/symbian.rom") ?? [])).toEqual(Array.from(romBytes));
    expect(Array.from(mem.files.get("/inbox/symbian.rpkg") ?? [])).toEqual(Array.from(rpkgBytes));
    expect(releasedBlobs).toBe(2);
    expect((await adapter.getCheckpointAvailability?.())?.blocker).toBe("NO_SAVE");
    writeSeq++;
    await adapter.exit();
    target.remove();
  });

  it("mounts gzip ROM and SEEKABLE_BLOB ROFS over content-read-v1 without MemoryBackend copies or startup totalBytes inflation", async () => {
    const gameBytes = Uint8Array.of(10, 20, 30);
    const romBytes = Uint8Array.of(0x1f, 0x8b, 0x08, 0x00, 1, 2, 3, 4, 5);
    const rofsBytes = new Uint8Array(4096);
    rofsBytes.set([0x50, 0x4b, 0x03, 0x04], 0);
    rofsBytes.set([0x50, 0x4b, 0x05, 0x06], 4074);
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

    const mem = createFakeMemFS();
    const sab = new SharedArrayBuffer(64 + 256 * 1024 + 64);
    const control = new Int32Array(sab, 0, 16);
    const payload = new Uint8Array(sab, 64, 256 * 1024);
    const calls: string[] = [];
    let emitEvent: ((e: Eka2l1CoreEvent) => void) | undefined;
    let emitResult: ((id: number, ok: boolean, payload: Record<string, unknown>) => void) | undefined;
    let nextId = 1;

    const fakeCore: Eka2l1Core = {
      HEAPU8: new Uint8Array(sab),
      HEAPF32: new Float32Array(1024),
      FS: mem.fs,
      ccall: (name, _ret, _types, args) => {
        calls.push(`${name}:${JSON.stringify(args)}`);
        if (name === "eka2l1_web_register_content_file") {return 0;}
        const id = nextId++;
        queueMicrotask(() => emitResult?.(id, true, {}));
        return id;
      },
      _malloc: () => 64,
      _free: () => undefined,
      _eka2l1_web_abi_version: () => 1,
      _eka2l1_web_get_content_read_slot: () => {
        Atomics.store(control, 1, 1);
        return 0;
      },
      _eka2l1_web_init: () => {
        calls.push("init");
        queueMicrotask(() => emitEvent?.({type: "ready", payload: {}, at: 0}));
        return 1;
      },
      _eka2l1_web_shutdown: () => {
        calls.push("shutdown");
        queueMicrotask(() => emitEvent?.({type: "shutdown", payload: {}, at: 1}));
      },
      _eka2l1_web_key: () => undefined,
      _eka2l1_web_touch: () => undefined,
      _eka2l1_web_set_paused: () => undefined,
      _eka2l1_web_set_rotation: () => undefined,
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

    const opened = new Map<number, Uint8Array>();
    let nextReaderId = 1;
    let romReleased = 0;
    let rofsOpened = 0;
    let rofsClosed = 0;
    const contentSession = {
      inputPolicy: (role: string) => role === "rofs"
        ? {mode: "RANGE", bridge: "WASMFS", result: "READER", maxFileBytes: 256 * 1024 * 1024, workspace: "NONE", writes: "DENY", contentLengthPolicy: "EXACT_IF_PRESENT"}
        : {mode: "EAGER", bridge: "NONE", result: role === "external" ? "BLOB" : "BYTES", maxFileBytes: 256 * 1024 * 1024, workspace: "NONE", writes: "DENY", contentLengthPolicy: "EXACT_IF_PRESENT"},
      open: async (source: {url: string}) => {
        const bytes = byUrl.get(source.url)!;
        const id = nextReaderId++;
        opened.set(id, bytes);
        if (source.url.endsWith("_rofs.zip")) {rofsOpened++;}
        return {
          id,
          sizeBytes: bytes.byteLength,
          readInto: async (offset: number, dest: Uint8Array) => {
            dest.set(bytes.subarray(offset, offset + dest.byteLength));
            return dest.byteLength;
          },
          tryReadInto: () => null,
          close: async () => {
            opened.delete(id);
            if (source.url.endsWith("_rofs.zip")) {rofsClosed++;}
          },
        };
      },
      materialize: async (id: number, req: {kind: string}) => {
        const bytes = opened.get(id)!;
        if (req.kind === "BLOB") {
          return {
            kind: "BLOB",
            blob: new Blob([bytes as Uint8Array<ArrayBuffer>]),
            release: async () => {romReleased++;},
          };
        }
        return {kind: "BYTES", bytes};
      },
      closeFile: async (id: number) => {opened.delete(id);},
    } as unknown as AdapterContentSession;

    const progressTotals: number[] = [];
    const assetIndex = {
      "assets/eka2l1/eka2l1.mjs": {sha256: sha(mjsBytes), sizeBytes: mjsBytes.byteLength},
      "assets/eka2l1/eka2l1.wasm": {sha256: sha(wasmBytes), sizeBytes: wasmBytes.byteLength},
      "assets/eka2l1/eka2l1.data": {sha256: sha(dataBytes), sizeBytes: dataBytes.byteLength},
    };
    const target = document.createElement("div");
    document.body.append(target);

    const adapter = await mountEka2l1(
      {
        game: {url: "https://game.test/demo.sisx", sha256: sha(gameBytes), sizeBytes: gameBytes.byteLength},
        bios: [
          {logicalName: "symbian_s60v3.rom", url: "https://bios.test/symbian_s60v3.rom", sha256: sha(romBytes), sizeBytes: romBytes.byteLength},
        ],
        rofs: {
          kind: "SEEKABLE_BLOB",
          rangeRequired: true,
          url: "https://bios.test/symbian_s60v3_rofs.zip",
          sha256: sha(rofsBytes),
          sizeBytes: rofsBytes.byteLength,
        },
        runtimeBaseUrl: "https://rt.test/assets/eka2l1/",
        assetIndex,
        rotation: 0,
      },
      target,
      window,
      null,
      event => {if (event.phase === "PROJECT_CONTENT" && typeof event.totalBytes === "number") {progressTotals.push(event.totalBytes);}},
      () => undefined,
      () => undefined,
      undefined,
      loader,
      {contentSession, assetIndex},
    );

    // Registration happens BEFORE init; ROM & ROFS are never copied into WasmFS MemoryBackend.
    expect(calls.slice(0, 4)).toEqual([
      `eka2l1_web_register_content_file:["/rom/symbian.rom",0,${romBytes.byteLength}]`,
      `eka2l1_web_register_content_file:["/rofs/symbian.zip",1,${rofsBytes.byteLength}]`,
      "init",
      "eka2l1_web_install_rom:[\"/rom/symbian.rom\",\"/rofs/symbian.zip\"]",
    ]);
    expect(mem.files.has("/inbox/symbian.rom")).toBe(false);
    expect(mem.files.has("/inbox/symbian.rpkg")).toBe(false);
    // Startup PROJECT_CONTENT totalBytes excludes on-demand ROFS sizeBytes.
    const expectedStartupTotal = mjsBytes.byteLength + wasmBytes.byteLength + dataBytes.byteLength + gameBytes.byteLength + romBytes.byteLength;
    expect(progressTotals.every(total => total === expectedStartupTotal)).toBe(true);
    // ROM lease remains live until exit() so stop_app/launch_app reboots can re-read /rom/symbian.rom.
    expect(romReleased).toBe(0);
    // LazyContentReader does zero I/O until the core reads from /rofs/symbian.zip.
    expect(rofsOpened).toBe(0);

    // Exercise content-read-v1 bridge for ID 0 (ROM Blob) and ID 1 (ROFS Range reader).
    let seq = 0;
    const bridgeRead = async (id: number, offset: number, len: number) => {
      const next = ++seq;
      Atomics.store(control, 2, next);
      Atomics.store(control, 4, 0);
      Atomics.store(control, 7, len);
      Atomics.store(control, 9, id);
      Atomics.store(control, 10, offset);
      Atomics.store(control, 11, 0);
      Atomics.store(control, 0, 1);
      Atomics.notify(control, 0);
      await vi.waitFor(() => expect(Atomics.load(control, 0)).toBe(2), {timeout: 3000});
      const out = payload.slice(0, len);
      Atomics.store(control, 0, 0);
      Atomics.notify(control, 0);
      return out;
    };
    expect(Array.from(await bridgeRead(0, 0, romBytes.byteLength))).toEqual(Array.from(romBytes));
    expect(Array.from(await bridgeRead(1, 0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect(Array.from(await bridgeRead(1, 4074, 4))).toEqual([0x50, 0x4b, 0x05, 0x06]);
    expect(rofsOpened).toBe(1);

    // Clean exit disconnects content-read-v1, closes rofsReader, and releases ROM Blob lease.
    await adapter.exit();
    expect(Atomics.load(control, 6)).toBe(1);
    expect(Atomics.load(control, 0)).toBe(4);
    expect(romReleased).toBe(1);
    expect(rofsClosed).toBe(1);
    target.remove();
  });
});
