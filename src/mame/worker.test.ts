// @vitest-environment node
import {afterEach, expect, it, vi} from "vitest";
import {mountMameMedia} from "./media-fs.js";
import {runMameWorker, type MameSyncChannelGroup, type MameWorkerBoot} from "./worker.js";

const originalOnMessage = Reflect.get(globalThis, "onmessage");
const originalPostMessage = Reflect.get(globalThis, "postMessage");
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;

afterEach(() => {
  Reflect.set(globalThis, "onmessage", originalOnMessage);
  Reflect.set(globalThis, "postMessage", originalPostMessage);
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
  vi.restoreAllMocks();
});

function createWorkerHarness(options: {bootResult?: number; sessionFiles?: Record<string, Uint8Array>; pixelPointer?: number} = {}) {
  const replies: {id: number; result?: unknown; error?: string; messages?: string[]}[] = [];
  Reflect.set(globalThis, "postMessage", (message: {id: number; result?: unknown; error?: string; messages?: string[]}) => {
    replies.push(message);
  });
  const groupClose = vi.fn();
  const groupReadInto = vi.fn((fileId: string, offset: number, bytes: Uint8Array) => {
    bytes.fill(fileId === "f-game" ? 0x11 : fileId === "f-parent" ? 0x22 : 0x33);
    return bytes.length;
  });
  const createSyncGroupContentReader = vi.fn(() => ({readInto: groupReadInto, close: groupClose}));

  const fsFiles = new Map<string, Uint8Array>();
  const fsNodes = new Map<string, {node_ops: {getattr: () => {size: number}}; stream_ops: Record<string, unknown>}>();
  const stop = vi.fn();
  const start = vi.fn(() => {
    // Exercise reads from mounted Range ZIPs during MAME startup.
    for (const [path, node] of fsNodes) {
      if (path.endsWith(".zip")) {
        const read = node.stream_ops.read as (stream: unknown, buf: Uint8Array, off: number, len: number, pos: number) => number;
        const sample = new Uint8Array(4);
        read({}, sample, 0, 4, 0);
      }
    }
    return options.bootResult ?? 1;
  });
  const restore = vi.fn(() => 1);
  const heap = new Uint8Array(65536);
  const heap16 = new Int16Array(heap.buffer);
  const core = {
    HEAPU8: heap,
    HEAP16: heap16,
    FS: {
      mkdirTree: vi.fn(),
      writeFile: vi.fn((path: string, bytes: Uint8Array) => {
        fsFiles.set(path, Uint8Array.from(bytes));
        fsNodes.set(path, {node_ops: {getattr: () => ({size: bytes.length})}, stream_ops: {}});
      }),
      chmod: vi.fn(),
      lookupPath: (path: string) => ({node: fsNodes.get(path)!}),
      ErrnoError: class extends Error {constructor(code: number) {super(String(code));}},
      ignorePermissions: true,
      readdir: (path: string) => {
        const prefix = path.endsWith("/") ? path : `${path}/`;
        return [...fsFiles.keys()]
          .filter(key => key.startsWith(prefix))
          .map(key => key.slice(prefix.length).split("/")[0]!)
          .filter((name, index, list) => list.indexOf(name) === index);
      },
      stat: (path: string) => ({mode: fsFiles.has(path) ? 0o100644 : 0o040755, size: fsFiles.get(path)?.length ?? 0}),
      isDir: (mode: number) => (mode & 0o170000) === 0o040000,
      isFile: (mode: number) => (mode & 0o170000) === 0o100000,
      readFile: (path: string) => fsFiles.get(path)!,
    },
    loadDynamicLibrary: vi.fn(async () => {}),
    UTF8ToString: () => "b".repeat(64),
    _malloc: vi.fn(() => 64),
    _free: vi.fn(),
    _retrom_mame_abi: () => 1,
    _retrom_mame_build_id: () => 1,
    _retrom_mame_attach: () => 0,
    _retrom_mame_start: start,
    _retrom_mame_step: () => 1,
    _retrom_mame_stop: stop,
    _retrom_mame_key: vi.fn(),
    _retrom_mame_button: vi.fn(),
    _retrom_mame_axis: vi.fn(),
    _retrom_mame_width: () => 2,
    _retrom_mame_height: () => 2,
    _retrom_mame_pixels: () => options.pixelPointer ?? 1024,
    _retrom_mame_audio: () => 0,
    _retrom_mame_audio_count: () => 0,
    _retrom_mame_fps: () => 60,
    _retrom_mame_sample_rate: () => 48000,
    _retrom_mame_aspect_ratio: () => 4 / 3,
    _retrom_mame_save_size: () => 4,
    _retrom_mame_save: (pointer: number, size: number) => {heap.set(Uint8Array.of(9, 8, 7, 6).subarray(0, size), pointer); return 1;},
    _retrom_mame_restore: restore,
  };
  for (const [path, bytes] of Object.entries(options.sessionFiles ?? {})) {
    fsFiles.set(`/content/session/${path}`, bytes);
  }
  const blobUrls = new Map<string, string>();
  let urlSeq = 0;
  URL.createObjectURL = vi.fn(() => {
    const id = ++urlSeq;
    const url = id === 1 ? "data:text/javascript,export default async () => globalThis.__testMameCore;" : `blob:family-${id}`;
    blobUrls.set(url, url);
    return url;
  });
  URL.revokeObjectURL = vi.fn();
  Reflect.set(globalThis, "__testMameCore", core);
  Reflect.set(globalThis, "__testSyncClient", {createSyncGroupContentReader});
  const syncClientURL = "data:text/javascript,export const createSyncGroupContentReader = (...a) => globalThis.__testSyncClient.createSyncGroupContentReader(...a);";
  const putImageData = vi.fn();
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({
      createImageData: (w: number, h: number) => ({data: new Uint8ClampedArray(w * h * 4)}),
      putImageData,
    }),
  } as unknown as OffscreenCanvas;

  runMameWorker(mountMameMedia);
  const send = async (id: number, command: string, payload?: unknown) => {
    const handler = Reflect.get(globalThis, "onmessage") as (event: MessageEvent) => void;
    handler({data: {id, command, payload}} as MessageEvent);
    await vi.waitFor(() => expect(replies.some(entry => entry.id === id)).toBe(true));
    return replies.find(entry => entry.id === id)!;
  };
  const bootPayload = (sessionState: boolean): MameWorkerBoot => ({
    code: new Uint8Array([1]), wasm: new Uint8Array([2]), family: new Uint8Array([3]),
    build: "b".repeat(64), assetBaseURL: "https://provider.test/assets/mame/",
    files: [{path: "/content/boot.cmd", bytes: new TextEncoder().encode("mspacman -rompath /content/roms -skip_gameinfo -nothrottle")}],
    canvas, syncClientURL,
    content: {
      channel: {
        files: [], port: {} as MessagePort, buffer: {} as SharedArrayBuffer,
        sessionId: "00000000-0000-4000-8000-000000000001" as const,
        channelId: "00000000-0000-4000-8000-000000000002" as const,
        epoch: 1 as const, l1BudgetBytes: 2097152,
      } satisfies MameSyncChannelGroup,
      files: [
        {fileId: "f-game", path: "mspacman.zip", size: 4096},
        {fileId: "f-parent", path: "puckman.zip", size: 8192},
        {fileId: "f-bios", path: "namco51.zip", size: 512},
      ],
    },
    sessionState, restore: null, maxStateBytes: 1024,
  });
  return {send, bootPayload, createSyncGroupContentReader, groupReadInto, groupClose, core, stop, fsNodes, putImageData};
}

it("mounts all arcade ZIPs on one sync group reader, skips session files when non-CHD and cleans up on STOP", async () => {
  const h = createWorkerHarness();
  const booted = await h.send(1, "BOOT", h.bootPayload(false));
  expect(booted.error).toBeUndefined();
  expect(h.createSyncGroupContentReader).toHaveBeenCalledOnce();
  expect(h.groupReadInto).toHaveBeenCalledTimes(3);
  expect(h.fsNodes.get("/content/roms/mspacman.zip")?.node_ops.getattr().size).toBe(4096);
  expect(h.fsNodes.get("/content/roms/puckman.zip")?.node_ops.getattr().size).toBe(8192);
  expect(h.fsNodes.get("/content/roms/namco51.zip")?.node_ops.getattr().size).toBe(512);

  const saved = await h.send(2, "SAVE");
  expect(saved.result).toEqual({native: Uint8Array.of(9, 8, 7, 6), files: []});

  await h.send(3, "STOP");
  expect(h.stop).toHaveBeenCalledOnce();
  expect(h.groupClose).toHaveBeenCalledOnce();
});

it("captures diff and nvram files when sessionState is enabled for CHD launches", async () => {
  const h = createWorkerHarness({sessionFiles: {"diff/disk.dif": Uint8Array.of(5, 6), "nvram/eeprom": Uint8Array.of(7)}});
  const booted = await h.send(1, "BOOT", h.bootPayload(true));
  expect(booted.error).toBeUndefined();
  const saved = await h.send(2, "SAVE");
  expect(saved.result).toEqual({
    native: Uint8Array.of(9, 8, 7, 6),
    files: [{path: "diff/disk.dif", bytes: Uint8Array.of(5, 6)}, {path: "nvram/eeprom", bytes: Uint8Array.of(7)}],
  });
  await h.send(3, "STOP");
  expect(h.groupClose).toHaveBeenCalledOnce();
});

it("immediately cleans up core and sync group reader if BOOT fails", async () => {
  const h = createWorkerHarness({bootResult: 0});
  await expect(h.send(1, "BOOT", h.bootPayload(false))).resolves.toMatchObject({error: "MAME_BOOT_FAILED"});
  expect(h.stop).toHaveBeenCalledOnce();
  expect(h.groupClose).toHaveBeenCalledOnce();
});

it("swizzles XRGB8888 BGRA pixels to exact RGBA bytes with opaque alpha for both aligned and unaligned pointers and skips draw on STEP(0)", async () => {
  // 4 test pixels in little-endian XRGB8888 memory [B, G, R, X]:
  // pure red (X=0x00), pure green (X=0x7f), pure blue (X=0xff high bit set), mixed (R=0x12, G=0x34, B=0x56, X=0x80)
  const bgra = Uint8Array.of(
    0x00, 0x00, 0xff, 0x00,
    0x00, 0xff, 0x00, 0x7f,
    0xff, 0x00, 0x00, 0xff,
    0x56, 0x34, 0x12, 0x80,
  );
  const expectedRgba = Uint8ClampedArray.of(
    0xff, 0x00, 0x00, 0xff,
    0x00, 0xff, 0x00, 0xff,
    0x00, 0x00, 0xff, 0xff,
    0x12, 0x34, 0x56, 0xff,
  );
  for (const pixelPointer of [1024, 1025]) {
    const h = createWorkerHarness({pixelPointer});
    h.core.HEAPU8.set(bgra, pixelPointer);
    const booted = await h.send(1, "BOOT", h.bootPayload(false));
    expect(booted.error).toBeUndefined();
    expect(h.putImageData).toHaveBeenCalledTimes(1);
    const bootedImage = h.putImageData.mock.calls[0]![0] as {data: Uint8ClampedArray};
    expect(Array.from(bootedImage.data)).toEqual(Array.from(expectedRgba));

    // STEP(count=0) flushes inputs without redundant framebuffer swizzle/blit.
    const flushed = await h.send(2, "STEP", {count: 0, events: []});
    expect(flushed.error).toBeUndefined();
    expect(h.putImageData).toHaveBeenCalledTimes(1);

    // STEP(count=1) redraws updated pixels cleanly.
    const stepped = await h.send(3, "STEP", {count: 1, events: []});
    expect(stepped.error).toBeUndefined();
    expect(h.putImageData).toHaveBeenCalledTimes(2);
    await h.send(4, "STOP");
  }
});
