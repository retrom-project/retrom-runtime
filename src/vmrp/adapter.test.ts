// @vitest-environment jsdom
import {describe, expect, it, vi} from "vitest";
import {mountVmrp} from "./adapter.js";
import type {VmrpCore, VmrpHostCallbacks, VmrpParameters} from "./core.js";
import {vmrpCoreAssetFiles} from "./core.js";
import {encodeUcs2Be} from "./dialogs.js";
import {MR_MENU_RETURN, MR_MENU_SELECT} from "./input.js";
import {saveFormat} from "./save.js";
import type {AdapterContentSession} from "../provider/content-inputs.js";

const digest = "a".repeat(64);

function makeMrpBytes(): Uint8Array {
  const bytes = new Uint8Array(256);
  bytes.set([0x4d, 0x52, 0x50, 0x47], 0); // MRPG
  return bytes;
}

function makeFakeCore(): {core: VmrpCore; getHost: () => VmrpHostCallbacks; triggerFrame: () => void} {
  let host!: VmrpHostCallbacks;
  let seq = 1;
  const heap = new Uint8Array(240 * 320 * 4 + 4096);
  const pixelPtr = 1024;
  heap.fill(0xff, pixelPtr, pixelPtr + 240 * 320 * 4);
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>(["/", "/mythroad", "/mythroad/system"]);
  const events: [number, number, number][] = [];
  const core: VmrpCore & {__events: [number, number, number][]} = {
    __events: events,
    HEAPU8: heap,
    FS: {
      mkdirTree(path) {let c = ""; for (const s of path.split("/").filter(Boolean)) {c += `/${s}`; dirs.add(c);}},
      writeFile(path, bytes) {files.set(path, Uint8Array.from(bytes));},
      readFile(path) {const d = files.get(path); if (!d) {throw new Error("ENOENT");} return d;},
      readdir(dir) {
        const pre = dir.endsWith("/") ? dir : `${dir}/`;
        const names = new Set([".", ".."]);
        for (const p of [...dirs, ...files.keys()]) {if (p.startsWith(pre)) {names.add(p.slice(pre.length).split("/")[0]);}}
        return [...names];
      },
      stat(path) {
        if (dirs.has(path)) {return {size: 0, mode: 0o040755};}
        const d = files.get(path);
        if (!d) {throw new Error("ENOENT");}
        return {size: d.byteLength, mode: 0o100644};
      },
      isDir: m => (m & 0o170000) === 0o040000,
      isFile: m => (m & 0o170000) === 0o100000,
    },
    stringToUTF8(str, ptr) {const b = new TextEncoder().encode(str); heap.set(b, ptr); heap[ptr + b.length] = 0;},
    lengthBytesUTF8: str => new TextEncoder().encode(str).length,
    UTF8ToString: () => "VMRP_FATAL",
    _malloc: () => 64,
    _free: () => undefined,
    _retrom_set_heap_kb: vi.fn(),
    _retrom_init: () => 0,
    _retrom_shutdown: vi.fn(),
    _retrom_event: vi.fn((c, p0, p1) => {events.push([c, p0, p1]); return 0;}),
    _retrom_timer_fire: vi.fn(() => 0),
    _retrom_set_edit_text: vi.fn(() => 0),
    _retrom_width: () => 240,
    _retrom_height: () => 320,
    _retrom_pixels: () => pixelPtr,
    _retrom_frame_seq: () => seq,
    _retrom_get_exit_requested: () => 0,
    _retrom_get_fatal_error: () => 0,
  };
  (core as unknown as {__setHost: (h: VmrpHostCallbacks) => void}).__setHost = (h) => {host = h;};
  return {core, getHost: () => host, triggerFrame: () => {seq++;}};
}

function makeContentSession(mrpBytes: Uint8Array): AdapterContentSession {
  const bytesByUrl = new Map<string, Uint8Array>();
  bytesByUrl.set("http://localhost/game.mrp", mrpBytes);
  for (const name of vmrpCoreAssetFiles) {
    bytesByUrl.set(`http://localhost/assets/vmrp/${name}`, new TextEncoder().encode(`asset:${name}`));
  }
  const openMap = new Map<string, Uint8Array>();
  let nextId = 1;
  return {
    inputPolicy: () => ({mode: "EAGER", bridge: "NONE", result: "BYTES", maxFileBytes: 32 * 1024 * 1024, workspace: "NONE", writes: "DENY", contentLengthPolicy: "EXACT_IF_PRESENT"}),
    async open(source) {
      const id = `f${nextId++}`;
      openMap.set(id, bytesByUrl.get(source.url) ?? new Uint8Array(1));
      return {id, close: async () => {openMap.delete(id);}} as never;
    },
    async materialize(id) {
      const bytes = openMap.get(id) ?? new Uint8Array(1);
      return {
        kind: "BYTES",
        bytes,
        receipt: {objectKey: id, storageGeneration: "1", sizeBytes: bytes.byteLength, localSha256: digest, assurance: "EXPECTED_SHA256", pinnedEtag: null},
      };
    },
    async closeFile(id) {openMap.delete(id);},
  };
}

describe("mountVmrp", () => {
  it("mounts, renders frame, captures GAME_SAVE, handles keyboard & EXIT_REQUESTED, and cleans up on exit", async () => {
    const mrp = makeMrpBytes();
    const {core, getHost} = makeFakeCore();
    const assetIndex = Object.fromEntries(vmrpCoreAssetFiles.map(name => [`assets/vmrp/${name}`, {sizeBytes: 64, sha256: digest}]));
    const config: VmrpParameters = {
      game: {url: "http://localhost/game.mrp", sizeBytes: mrp.byteLength, sha256: digest},
      runtimeBaseUrl: "http://localhost/assets/vmrp/",
      assetIndex,
    };
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
      createImageData: (w: number, h: number) => ({data: new Uint8ClampedArray(w * h * 4), width: w, height: h}),
      putImageData: vi.fn(),
    })) as never;
    try {
      const target = document.createElement("div");
      document.body.append(target);
      const onExit = vi.fn(), onFail = vi.fn();
      const loader = async () => ({
        default: async (opts: {retromHost: VmrpHostCallbacks}) => {
          (core as unknown as {__setHost: (h: VmrpHostCallbacks) => void}).__setHost(opts.retromHost);
          return core;
        },
      });
      const adapter = await mountVmrp(config, target, window, null, () => undefined, onExit, onFail, undefined, loader, {
        contentSession: makeContentSession(mrp),
        assetIndex,
      });
      expect(adapter.getFrameCount()).toBeGreaterThanOrEqual(1);
      expect(adapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "NO_SAVE"});

      window.dispatchEvent(new KeyboardEvent("keydown", {code: "Enter"}));
      window.dispatchEvent(new KeyboardEvent("keyup", {code: "Enter"}));
      expect(core._retrom_event).toHaveBeenCalledWith(0, 20, 0);
      expect(core._retrom_event).toHaveBeenCalledWith(1, 20, 0);

      core.FS.writeFile("/mythroad/system/gb12_uc2.adl", Uint8Array.of(1, 2, 3));
      expect(adapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "NO_SAVE"});

      const nowSpy = vi.spyOn(Date, "now").mockReturnValue(10_000);
      try {
        core.FS.writeFile("/mythroad/slot1.sav", Uint8Array.of(7, 8, 9));
        expect(adapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "BUSY"});
        nowSpy.mockReturnValue(12_000);
        expect(adapter.getCheckpointAvailability().available).toBe(true);
      } finally {nowSpy.mockRestore();}
      const cp = await adapter.checkpoint();
      expect(cp.format).toBe(saveFormat);
      await adapter.acknowledgeCheckpoint?.(cp);
      expect(adapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "UNCHANGED"});

      getHost().onExit();
      getHost().onExit();
      expect(onExit).toHaveBeenCalledTimes(1);
      expect(adapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "NOT_READY"});

      await adapter.exit();
      expect(core._retrom_set_heap_kb).toHaveBeenCalledWith(4096);
      expect(core._retrom_shutdown).toHaveBeenCalledTimes(1);
      expect(adapter.getCanvas()).toBeNull();
      expect(onFail).not.toHaveBeenCalled();

      const legacyFake = makeFakeCore();
      const legacyLoader = async () => ({
        default: async (opts: {retromHost: VmrpHostCallbacks}) => {
          (legacyFake.core as unknown as {__setHost: (h: VmrpHostCallbacks) => void}).__setHost(opts.retromHost);
          return legacyFake.core;
        },
      });
      const legacyAdapter = await mountVmrp(
        {...config, memoryProfile: "legacy600k"},
        target,
        window,
        null,
        () => undefined,
        vi.fn(),
        vi.fn(),
        undefined,
        legacyLoader,
        {contentSession: makeContentSession(makeMrpBytes()), assetIndex: config.assetIndex},
      );
      expect(legacyFake.core._retrom_set_heap_kb).toHaveBeenCalledWith(600);

      const writeUcs2 = (heap: Uint8Array, offset: number, text: string) => {
        const enc = encodeUcs2Be(text);
        heap.set(enc, offset);
        heap[offset + enc.byteLength] = 0;
        heap[offset + enc.byteLength + 1] = 0;
        return offset;
      };
      const host = legacyFake.getHost();
      const titlePtr = writeUcs2(legacyFake.core.HEAPU8, 256, "主菜单");
      const item0Ptr = writeUcs2(legacyFake.core.HEAPU8, 320, "开始游戏");
      const item1Ptr = writeUcs2(legacyFake.core.HEAPU8, 384, "继续游戏");
      const menuHandle = host.menuCreate(titlePtr, 2);
      expect(menuHandle).toBeGreaterThan(0);
      expect(host.menuSetItem(menuHandle, item0Ptr, 0)).toBe(0);
      expect(host.menuSetItem(menuHandle, item1Ptr, 1)).toBe(0);
      expect(host.menuShow(menuHandle)).toBe(0);
      expect(host.menuRefresh(menuHandle)).toBe(0);

      window.dispatchEvent(new KeyboardEvent("keydown", {code: "ArrowDown"}));
      window.dispatchEvent(new KeyboardEvent("keyup", {code: "ArrowDown"}));
      window.dispatchEvent(new KeyboardEvent("keydown", {code: "Enter"}));
      window.dispatchEvent(new KeyboardEvent("keyup", {code: "Enter"}));
      expect(legacyFake.core._retrom_event).toHaveBeenCalledWith(MR_MENU_SELECT, 1, 0);

      window.dispatchEvent(new KeyboardEvent("keydown", {code: "Escape"}));
      expect(legacyFake.core._retrom_event).toHaveBeenCalledWith(MR_MENU_RETURN, 0, 0);
      expect(host.menuRelease(menuHandle)).toBe(0);

      await legacyAdapter.exit();
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
    }
  });
});
