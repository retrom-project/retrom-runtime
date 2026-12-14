import {managedAdapterFixture} from "../../tests/managed-adapter-fixture.js";
import {afterEach, expect, it, vi} from "vitest";
import {mountNP2 as mount} from "./adapter.js";
import type {NP2Core} from "./core.js";
import {adapterTouchFixture} from "../../tests/adapter-touch-fixture.js";
afterEach(() => {vi.unstubAllGlobals(); document.body.replaceChildren();});
it("streams HDI via sparse 64 KiB CoW Range overlay, transfers dirty blocks via NP2STATE, and cleans up", async () => {
  const disk = new Uint8Array(4096 + 131072), header = new DataView(disk.buffer);
  [4096, 131072, 512, 16, 4, 4].forEach((value, index) => header.setUint32(8 + index * 4, value, true));
  disk[70000] = 0x55;
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", disk)), v => v.toString(16).padStart(2, "0")).join("");
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    const range = new Headers(init?.headers).get("Range");
    if (range) {
      const m = /^bytes=(\d+)-(\d+)$/u.exec(range);
      if (m) {
        const start = Number(m[1]), end = Math.min(Number(m[2]), disk.length - 1);
        return new Response(disk.slice(start, end + 1), {
          status: 206, headers: {"Content-Range": `bytes ${start}-${end}/${disk.length}`, "Accept-Ranges": "bytes"},
        });
      }
    }
    return new Response(disk);
  }));
  const config = {disk: {url: "https://retrom.test/disk.hdi", sizeBytes: disk.length, sha256}, runtimeBaseUrl: "https://retrom.test/assets/", assetIndex: {}};
  const cores: NP2Core[] = [], stores: Map<string, Uint8Array>[] = [];
  const loader = async () => {
    const files = new Map<string, Uint8Array>(); stores.push(files);
    const core: NP2Core = {
      FS: {
        mkdirTree: vi.fn(),
        writeFile: (path, bytes) => {files.set(path, bytes.slice());},
        readFile: path => files.get(path)?.slice() ?? new Uint8Array(),
        unlink: path => {files.delete(path);},
      },
      callMain: vi.fn(), _retrom_is_ready: () => 1, _retrom_frame_count: () => 23, _retrom_pause: vi.fn(),
      _retrom_key: vi.fn(), _retrom_save: () => {files.set("/emulator/np2kai/state.bin", new Uint8Array([5, 6])); return 0;},
      _retrom_restore: vi.fn(() => 0), _retrom_stop: vi.fn(),
      retromWhenIdle: vi.fn(async () => {}),
    };
    cores.push(core); return core;
  };
  const first = await mountNP2(config, document.body, window, null, vi.fn(), vi.fn(), undefined, loader);
  expect(stores[0].get("/emulator/np2kai/game.hdi")!.byteLength).toBe(4096);
  expect(cores[0].retromHddRange?.path).toBe("/emulator/np2kai/game.hdi");
  expect(cores[0].retromHddRange?.sizeBytes).toBe(disk.length);
  const touch = adapterTouchFixture(first);
  try {
    touch.press('[data-face="bottom"]');
    await vi.waitFor(() => expect(cores[0]._retrom_key).toHaveBeenCalledWith(0x34, 1));
    await touch.touch.setEnabled(false);
    await vi.waitFor(() => expect(cores[0]._retrom_key).toHaveBeenCalledWith(0x34, 0));
    expect(touch.root.hidden).toBe(true);
  } finally {touch.dispose();}
  vi.spyOn(first.getCanvas()!, "toBlob").mockImplementation(callback => callback({
    size: 1, type: "image/png", arrayBuffer: async () => new Uint8Array([1]).buffer,
  } as Blob));
  expect(await first.screenshot()).toBeInstanceOf(Blob);
  // Write through the sparse 64 KiB CoW Range overlay and verify readback + NP2STATE transfer
  await cores[0].retromHddRange!.write(70000, Uint8Array.of(42, 43));
  expect(Array.from(await cores[0].retromHddRange!.read(70000, 2))).toEqual([42, 43]);
  const saved = await first.checkpoint(); expect(saved.format).toBe("np2kai-state-v1");
  expect(cores[0].retromWhenIdle).toHaveBeenCalled();
  await first.exit(); await first.exit(); expect(cores[0]._retrom_stop).toHaveBeenCalledTimes(1);

  const next = await mountNP2(config, document.body, window, saved.bytes, vi.fn(), vi.fn(), undefined, loader);
  expect(Array.from(await cores[1].retromHddRange!.read(70000, 2))).toEqual([42, 43]);
  expect(cores[1]._retrom_restore).toHaveBeenCalledOnce();
  await next.pause(); expect(cores[1]._retrom_pause).toHaveBeenLastCalledWith(1);
  await next.resume(); expect(cores[1]._retrom_pause).toHaveBeenLastCalledWith(0);
  await next.exit(); expect(document.querySelector("canvas")).toBeNull();
  await expect(next.checkpoint()).rejects.toThrow("NP2KAI_RUNTIME_EXITED");
});

const mountNP2: typeof mount = (...args) => {
  args[8] ??= managedAdapterFixture("np2kai-pc98", args[0]); return mount(...args);
};
