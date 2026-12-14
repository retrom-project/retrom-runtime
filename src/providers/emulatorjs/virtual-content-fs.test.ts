import {describe, expect, it, vi} from "vitest";
import {installSeekableContentFS, VirtualContentFiles, type VirtualContentFile} from "./virtual-content-fs.js";

describe("shared EmulatorJS content FS", () => {
  it("keeps a Daphne pthread read pending until Content I/O fills the shared buffer", async () => {
    const source = new Uint8Array([10, 11, 12, 13, 14, 15]);
    const node = {usedBytes: 0, stream_ops: {}};
    const stream = {node, position: 1};
    const fs = {streams: [null, stream], writeFile(_path: string, data: Uint8Array) {node.usedBytes = data.byteLength;},
      lookupPath() {return {node};}};
    const heap = new Uint8Array(new SharedArrayBuffer(64));
    const view = new DataView(heap.buffer);
    view.setUint32(0, 16, true); view.setUint32(4, 4, true);
    let release: ((bytes: Uint8Array) => void) | undefined;
    let active = 0;
    const file = {filename: "interstellar.m2v", sizeBytes: source.length, canSuspend: true,
      read(position: number, length: number) {
        return new Promise<Uint8Array>(resolve => {release = bytes => resolve(bytes.slice(position, position + length));});
      },
      begin() {active++;}, end() {active--;}, fail(error: Error) {throw error;},
      idle: async () => {}, dispose: async () => {},
    };
    const module = {FS: fs, HEAPU8: heap, retromContentIOAsyncify: () => ({state: 0,
      State: {Normal: 0, Rewinding: 2}, handleSleep: () => 0}),
      retromDaphneFdRead: undefined as ((fd: number, iov: number, iovcnt: number, pnum: number) => Promise<number | null>) | undefined};
    const cleanup = installSeekableContentFS({Module: module}, file, true);
    fs.writeFile("/framefile/interstellar.m2v", new Uint8Array([0]));
    const read = module.retromDaphneFdRead!(1, 0, 1, 8);
    await Promise.resolve(); await Promise.resolve();
    expect(active).toBe(1);
    expect(stream.position).toBe(1);
    release!(source);
    expect(await read).toBe(0);
    expect([...heap.slice(16, 20)]).toEqual([11, 12, 13, 14]);
    expect(view.getUint32(8, true)).toBe(4);
    expect(stream.position).toBe(5);
    expect(active).toBe(0);
    cleanup();
    expect(module.retromDaphneFdRead).toBeUndefined();
  });

  it("serves eager bytes through the FS without Asyncify and restores the original node", () => {
    const originalRead = (_stream: unknown, _buffer: Uint8Array, _offset: number, _length: number, _position: number) => 0;
    const node: {usedBytes: number; contents: Uint8Array; stream_ops: {read: typeof originalRead}} =
      {usedBytes: 0, contents: new Uint8Array(0), stream_ops: {read: originalRead}};
    const fs = {
      writeFile(_path: string, data: Uint8Array) {node.usedBytes = data.byteLength; node.contents = data;},
      lookupPath() {return {node};},
    };
    const originalWrite = fs.writeFile;
    const file = {
      filename: "disc.chd", sizeBytes: 4, canSuspend: false as const, contents: new Uint8Array([1, 2, 3, 4]),
      read(position: number, length: number) {return new Uint8Array([1, 2, 3, 4]).slice(position, position + length);},
      begin() {}, end() {}, fail() {}, idle: async () => {}, dispose: async () => {},
    };
    const cleanup = installSeekableContentFS({Module: {FS: fs}}, file);
    fs.writeFile("/game/disc.chd", new Uint8Array([0]));
    expect(node.usedBytes).toBe(4);
    expect(node.contents).toBe(file.contents);
    const output = new Uint8Array(5);
    expect(node.stream_ops.read?.({}, output, 1, 5, 1)).toBe(3);
    expect([...output]).toEqual([0, 2, 3, 4, 0]);
    cleanup();
    expect(fs.writeFile).toBe(originalWrite);
    expect(node.stream_ops.read).toBe(originalRead);
    expect(node.usedBytes).toBe(1);
    expect([...node.contents]).toEqual([0]);
  });

  it("mounts game, parent and BIOS virtual Range files under one coordinated lifecycle", async () => {
    type Node = {usedBytes: number; stream_ops: {read?: (stream: unknown, buffer: Uint8Array, offset: number, length: number, position: number) => number}};
    const nodes = new Map<string, Node>();
    const normalize = (path: string) => path.startsWith("/") ? path : `/${path}`;
    const fs = {
      analyzePath: (path: string) => ({exists: nodes.has(normalize(path))}),
      writeFile(path: string, data: Uint8Array) {nodes.set(normalize(path), {usedBytes: data.byteLength, stream_ops: {}});},
      lookupPath(path: string) {return {node: nodes.get(normalize(path))!};},
    };
    const makeAsyncFile = (filename: string, bytes: Uint8Array) => {
      let release: (() => void) | null = null;
      const disposed = vi.fn(async () => {});
      let active = 0;
      const file: VirtualContentFile = {
        filename, sizeBytes: bytes.length, canSuspend: true,
        read(position: number, length: number) {
          return new Promise<Uint8Array>(resolve => {release = () => resolve(bytes.slice(position, position + length));});
        },
        begin() {active++;}, end() {active--;}, fail() {},
        idle: async () => {}, dispose: disposed,
      };
      return {file, release: () => release?.(), disposed, active: () => active};
    };
    const game = makeAsyncFile("wofj.zip", new Uint8Array([1, 2, 3, 4]));
    const parent = makeAsyncFile("wof.zip", new Uint8Array([10, 20, 30, 40, 50]));
    const bios = makeAsyncFile("neogeo.zip", new Uint8Array([90, 91, 92]));
    const onSuspendStart = vi.fn(), onSuspendEnd = vi.fn(), onError = vi.fn();
    const files = new VirtualContentFiles([
      {path: "wofj.zip", file: game.file},
      {path: "/wof.zip", file: parent.file, allowPreExisting: true},
      {path: "/neogeo.zip", file: bios.file, allowPreExisting: true},
    ], onError, {onSuspendStart, onSuspendEnd});

    // External/parent placeholders exist before saveDatabaseLoaded runs installSeekableContentFS.
    fs.writeFile("/wof.zip", new Uint8Array(0));
    fs.writeFile("/neogeo.zip", new Uint8Array(0));

    const State = {Normal: 0, Unwinding: 1, Rewinding: 2};
    const wakes: Array<(value: number) => void> = [];
    const asyncify = {
      state: State.Normal, State,
      handleSleep(start: (wake: (value: number) => void) => void) {
        start(value => {wakes.push(() => value);});
        this.state = State.Unwinding;
        return 999; // Stale previous return value must not leak during Unwinding.
      },
    };
    const cleanup = installSeekableContentFS({Module: {FS: fs, retromContentIOAsyncify: () => asyncify}}, files);

    // Pre-existing parent and BIOS nodes are patched immediately with exact sizeBytes.
    expect(nodes.get("/wof.zip")!.usedBytes).toBe(5);
    expect(nodes.get("/neogeo.zip")!.usedBytes).toBe(3);

    // downloadRom writes the game placeholder afterwards without a leading slash.
    fs.writeFile("wofj.zip", new Uint8Array([0, 1, 2]));
    expect(nodes.get("/wofj.zip")!.usedBytes).toBe(4);

    // A suspended read on parent.zip holds coordinated idle() and triggers activity callbacks.
    const parentOut = new Uint8Array(3);
    const parentRet = nodes.get("/wof.zip")!.stream_ops.read!({position: 1}, parentOut, 0, 3, 1);
    expect(parentRet).toBe(0); // Unwinding returns 0 so FS.read does not advance stream.position.
    expect(onSuspendStart).toHaveBeenCalledTimes(1);
    expect(onSuspendEnd).not.toHaveBeenCalled();

    let idleDone = false;
    const waiting = files.idle().then(() => {idleDone = true;});
    await Promise.resolve();
    expect(idleDone).toBe(false);

    parent.release();
    await vi.waitFor(() => expect(onSuspendEnd).toHaveBeenCalledTimes(1));
    await waiting;
    expect(idleDone).toBe(true);
    expect([...parentOut]).toEqual([20, 30, 40]);

    // Cleanup restores original sizes and disposes all readers.
    cleanup();
    expect(nodes.get("/wofj.zip")!.usedBytes).toBe(3);
    expect(nodes.get("/wof.zip")!.usedBytes).toBe(0);
    expect(nodes.get("/neogeo.zip")!.usedBytes).toBe(0);
    await files.dispose();
    expect(game.disposed).toHaveBeenCalledOnce();
    expect(parent.disposed).toHaveBeenCalledOnce();
    expect(bios.disposed).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
  });

  it("preserves stream.position across stale Unwinding return values and multi-iovec rewinds", async () => {
    const data = Uint8Array.from({length: 12}, (_, index) => index + 1);
    const node: {usedBytes: number; stream_ops: {read?: (stream: unknown, buffer: Uint8Array, offset: number, length: number, position: number) => number}} =
      {usedBytes: 0, stream_ops: {}};
    const fs = {
      writeFile(_path: string, bytes: Uint8Array) {node.usedBytes = bytes.byteLength;},
      lookupPath() {return {node};},
    };
    const releases: Array<() => void> = [];
    // Bytes 0..3 hit cache synchronously; bytes 4..11 suspend asynchronously (like a 256 KiB block boundary).
    const file: VirtualContentFile = {
      filename: "rom.zip", sizeBytes: data.length, canSuspend: true,
      read(position: number, length: number) {
        const slice = data.slice(position, position + length);
        if (position + length <= 4) {return slice;}
        return new Promise<Uint8Array>(resolve => {releases.push(() => resolve(slice));});
      },
      begin() {}, end() {}, fail(error: Error) {throw error;},
      idle: async () => {}, dispose: async () => {},
    };
    const State = {Normal: 0, Unwinding: 1, Rewinding: 2};
    let savedReturnValue = 77; // Non-zero stale handleSleepReturnValue from an earlier sleep.
    let pendingRewindCallback: (() => void) | null = null;
    const asyncify = {
      state: State.Normal, State,
      handleSleep(start: (wake: (value: number) => void) => void) {
        if (this.state === State.Normal) {
          start(value => {
            savedReturnValue = value;
            this.state = State.Rewinding;
            pendingRewindCallback?.();
          });
          this.state = State.Unwinding;
          return savedReturnValue;
        }
        if (this.state === State.Rewinding) {
          this.state = State.Normal;
          return savedReturnValue;
        }
        throw new Error(`unexpected state ${this.state}`);
      },
    };
    const heap = new Uint8Array(64);
    const cleanup = installSeekableContentFS({Module: {FS: fs, HEAPU8: heap, retromContentIOAsyncify: () => asyncify}}, file);
    fs.writeFile("/rom.zip", new Uint8Array([0]));

    // Simulate Emscripten FS.read + doReadv with iovcnt = 2: iov[0]=(0, 4) hits cache, iov[1]=(16, 4) suspends.
    const stream = {position: 0};
    const emscriptenRead = (offset: number, length: number) => {
      const bytesRead = node.stream_ops.read!(stream, heap, offset, length, stream.position);
      stream.position += bytesRead;
      return bytesRead;
    };
    const doReadv = () => {
      const iovs: Array<[number, number]> = [[0, 4], [16, 4]];
      let total = 0;
      for (const [ptr, len] of iovs) {
        const curr = emscriptenRead(ptr, len);
        if (asyncify.state === State.Unwinding) {return total;}
        if (curr < 0) {return -1;}
        total += curr;
        if (curr < len) {break;}
      }
      return total;
    };

    let finalRet = -1;
    pendingRewindCallback = () => {finalRet = doReadv();};
    doReadv();
    expect(asyncify.state).toBe(State.Unwinding);
    expect(stream.position).toBe(4); // iov[0] advanced to 4; iov[1] unwinding did NOT add stale 77!
    releases.shift()!();
    await vi.waitFor(() => expect(finalRet).toBe(8));
    expect(stream.position).toBe(8);
    expect([...heap.slice(0, 4)]).toEqual([1, 2, 3, 4]);
    expect([...heap.slice(16, 20)]).toEqual([5, 6, 7, 8]);
    expect(asyncify.state).toBe(State.Normal);

    // Second sequential read (bytes 8..11) also suspends with stale savedReturnValue=4; must not double-advance.
    let secondRet = -1;
    pendingRewindCallback = () => {secondRet = emscriptenRead(32, 4);};
    emscriptenRead(32, 4);
    expect(stream.position).toBe(8);
    releases.shift()!();
    await vi.waitFor(() => expect(secondRet).toBe(4));
    expect(stream.position).toBe(12);
    expect([...heap.slice(32, 36)]).toEqual([9, 10, 11, 12]);
    cleanup();
  });

  it("writes async read bytes into refreshed Module.HEAPU8 if WASM memory grows while unwinding", async () => {
    const node: {usedBytes: number; stream_ops: {read?: (stream: unknown, buffer: Uint8Array, offset: number, length: number, position: number) => number}} =
      {usedBytes: 0, stream_ops: {}};
    const fs = {
      writeFile(_path: string, bytes: Uint8Array) {node.usedBytes = bytes.byteLength;},
      lookupPath() {return {node};},
    };
    let release!: () => void;
    const file: VirtualContentFile = {
      filename: "grow.zip", sizeBytes: 4, canSuspend: true,
      read() {return new Promise<Uint8Array>(resolve => {release = () => resolve(new Uint8Array([41, 42, 43, 44]));});},
      begin() {}, end() {}, fail(error: Error) {throw error;},
      idle: async () => {}, dispose: async () => {},
    };
    const oldBuffer = new ArrayBuffer(32);
    const oldView = new Uint8Array(oldBuffer);
    const module = {
      FS: fs, HEAPU8: oldView,
      retromContentIOAsyncify: () => ({
        state: 0, State: {Normal: 0, Unwinding: 1, Rewinding: 2},
        handleSleep(start: (wake: (value: number) => void) => void) {
          start(() => {});
          // Simulate Asyncify.allocateData() triggering WASM memory.grow() and detaching oldBuffer.
          structuredClone(oldBuffer, {transfer: [oldBuffer]});
          module.HEAPU8 = new Uint8Array(64);
          return 0;
        },
      }),
    };
    const cleanup = installSeekableContentFS({Module: module}, file);
    fs.writeFile("/grow.zip", new Uint8Array([0]));
    node.stream_ops.read!({position: 0}, oldView, 8, 4, 0);
    expect(oldView.buffer.byteLength).toBe(0);
    release();
    await vi.waitFor(() => expect([...module.HEAPU8.slice(8, 12)]).toEqual([41, 42, 43, 44]));
    cleanup();
  });

  it("handles concurrent stateless retromContentFdPread calls for Azahar pthreads without mutating stream.position", async () => {
    const source = Uint8Array.from({length: 32}, (_, idx) => idx + 100);
    const node = {usedBytes: 0, stream_ops: {}};
    const stream = {node, position: 7};
    const fs = {
      streams: [null, stream],
      writeFile(_path: string, data: Uint8Array) {node.usedBytes = data.byteLength;},
      lookupPath() {return {node};},
    };
    const heap = new Uint8Array(new SharedArrayBuffer(128));
    const view = new DataView(heap.buffer);
    // Call 1: iov @ 0 -> ptr=64, len=4; pnum @ 48; offset=20
    view.setUint32(0, 64, true); view.setUint32(4, 4, true);
    // Call 2: iov @ 16 -> ptr=80, len=6; pnum @ 52; offset=2
    view.setUint32(16, 80, true); view.setUint32(20, 6, true);
    const releases: Array<() => void> = [];
    let active = 0;
    const file: VirtualContentFile = {
      filename: "game.cci", sizeBytes: source.length, canSuspend: true,
      read(position: number, length: number) {
        return new Promise<Uint8Array>(resolve => {
          releases.push(() => resolve(source.slice(position, position + length)));
        });
      },
      begin() {active++;}, end() {active--;}, fail(error: Error) {throw error;},
      idle: async () => {}, dispose: async () => {},
    };
    const module = {
      FS: fs, HEAPU8: heap,
      retromContentIOAsyncify: () => ({state: 0, State: {Normal: 0, Rewinding: 2}, handleSleep: () => 0}),
      retromContentFdPread: undefined as ((fd: number, iov: number, iovcnt: number, offset: number, pnum: number) => Promise<number | null>) | undefined,
    };
    const cleanup = installSeekableContentFS({Module: module}, file, true);
    fs.writeFile("/game.cci", new Uint8Array(0));
    expect(await module.retromContentFdPread!(99, 0, 1, 0, 48)).toBeNull();
    const p1 = module.retromContentFdPread!(1, 0, 1, 20, 48);
    const p2 = module.retromContentFdPread!(1, 16, 1, 2, 52);
    expect(active).toBe(2);
    expect(releases).toHaveLength(2);
    // Release out-of-order (p2 before p1) to prove full stateless concurrency
    releases[1]!();
    releases[0]!();
    expect(await p1).toBe(0);
    expect(await p2).toBe(0);
    expect([...heap.slice(64, 68)]).toEqual([120, 121, 122, 123]);
    expect([...heap.slice(80, 86)]).toEqual([102, 103, 104, 105, 106, 107]);
    expect(view.getUint32(48, true)).toBe(4);
    expect(view.getUint32(52, true)).toBe(6);
    expect(stream.position).toBe(7);
    expect(active).toBe(0);
    cleanup();
    expect(module.retromContentFdPread).toBeUndefined();
  });
});
