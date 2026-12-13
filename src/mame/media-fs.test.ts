import {expect, it, vi} from "vitest";
import {mountMameMedia} from "./media-fs.js";

function createFS() {
  const nodes = new Map<string, {node_ops: {getattr: () => {size: number}}; stream_ops: Record<string, unknown>}>();
  const fs = {
    mkdirTree: vi.fn(),
    writeFile: vi.fn((path: string) => {nodes.set(path, {node_ops: {getattr: () => ({size: 0})}, stream_ops: {}});}),
    chmod: vi.fn(),
    lookupPath: (path: string) => ({node: nodes.get(path)!}),
    ErrnoError: class extends Error {constructor(public readonly errno: number) {super(String(errno));}},
    ignorePermissions: true,
  };
  return {fs, nodes};
}

it("presents large read-only CHD and ZIP archives through bounded synchronous reads and independent seek positions", () => {
  const readInto = vi.fn((offset: number, bytes: Uint8Array) => {
    for (let i = 0; i < bytes.length; i++) {bytes[i] = (offset + i) & 0xff;}
    return bytes.length;
  });
  const {fs, nodes} = createFS();
  mountMameMedia(fs, "set/disk.chd", 4 * 1024 ** 3, {readInto});
  mountMameMedia(fs, "sfiii3.zip", 180 * 1024 * 1024, {readInto});
  const chd = nodes.get("/content/roms/set/disk.chd")!;
  const zip = nodes.get("/content/roms/sfiii3.zip")!;
  const ops = chd.stream_ops as {read(stream: unknown, buffer: Uint8Array | Int8Array, offset: number, length: number, position: number): number;
    write(): void; llseek(stream: {position: number}, offset: number, whence: number): number; mmap(): void};
  const zipOps = zip.stream_ops as typeof ops;
  expect(chd.node_ops.getattr().size).toBe(4 * 1024 ** 3);
  expect(zip.node_ops.getattr().size).toBe(180 * 1024 * 1024);
  expect(fs.chmod).toHaveBeenCalledWith("/content/roms/set/disk.chd", 0o444);
  expect(fs.chmod).toHaveBeenCalledWith("/content/roms/sfiii3.zip", 0o444);
  expect(fs.ignorePermissions).toBe(false);

  const bytes = new Uint8Array(700000);
  expect(ops.read({}, bytes, 0, bytes.length, 3 * 1024 ** 3)).toBe(bytes.length);
  expect(readInto.mock.calls.every(([, buffer]) => buffer.length <= 256 * 1024)).toBe(true);

  // Emscripten passes HEAP8 (Int8Array) to stream_ops.read.
  const heap8 = new Int8Array(64);
  expect(zipOps.read({}, heap8, 8, 16, 0x80)).toBe(16);
  expect(new Uint8Array(heap8.buffer, 8, 16)).toEqual(Uint8Array.from({length: 16}, (_, i) => (0x80 + i) & 0xff));

  expect(ops.llseek({position: 5}, 7, 1)).toBe(12);
  expect(zipOps.llseek({position: 5}, -22, 2)).toBe(180 * 1024 * 1024 - 22);
  expect(zipOps.llseek({position: 5}, 10, 0)).toBe(10);
  expect(() => zipOps.llseek({position: 5}, -1, 0)).toThrow("28");
  expect(() => zipOps.llseek({position: 5}, 0, 99)).toThrow("28");

  expect(ops.read({}, bytes, 0, 2, 4 * 1024 ** 3 - 1)).toBe(1);
  expect(zipOps.read({}, bytes, 0, 16, 180 * 1024 * 1024)).toBe(0);
  expect(zipOps.read({}, bytes, 0, 16, 180 * 1024 * 1024 + 100)).toBe(0);
  expect(() => ops.read({}, bytes, -1, 4, 0)).toThrow("28");
  expect(() => ops.read({}, bytes, bytes.length - 1, 4, 0)).toThrow("28");
  expect(() => ops.write()).toThrow("63");
  expect(() => ops.mmap()).toThrow("43");
});

it("propagates short reads as EIO and rejects unsafe paths or invalid sizes", () => {
  const {fs, nodes} = createFS();
  mountMameMedia(fs, "neogeo.zip", 1024, {readInto: () => 4});
  const ops = nodes.get("/content/roms/neogeo.zip")!.stream_ops as {read(stream: unknown, buffer: Uint8Array, offset: number, length: number, position: number): number};
  expect(() => ops.read({}, new Uint8Array(16), 0, 16, 0)).toThrow("29");
  for (const bad of ["../outside.chd", "../escape.zip", "nested/game.zip", "UPPER.zip", "a/b/c.chd", "set/..chd"]) {
    expect(() => mountMameMedia(fs, bad, 100, {readInto: () => 0})).toThrow("MAME_CONTENT_INVALID");
  }
  for (const size of [0, -1, NaN, 1.5]) {
    expect(() => mountMameMedia(fs, "valid.zip", size, {readInto: () => 0})).toThrow("MAME_CONTENT_INVALID");
  }
});
