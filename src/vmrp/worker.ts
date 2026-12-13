/**
 * Self-contained Web Worker entry for VMRP.
 * Serialized via Function.prototype.toString() into a module Blob URL, so it must not reference outer module bindings.
 */
export function runVmrpWorker(): void {
  type Core = {
    HEAPU8: Uint8Array;
    FS: {
      mkdirTree(p: string): void;
      writeFile(p: string, b: Uint8Array): void;
      readFile(p: string): Uint8Array;
      readdir(p: string): string[];
      stat(p: string): {size: number; mode: number};
      isDir(m: number): boolean;
      isFile(m: number): boolean;
    };
    stringToUTF8(s: string, ptr: number, max: number): void;
    lengthBytesUTF8(s: string): number;
    UTF8ToString(ptr: number): string;
    _malloc(n: number): number;
    _free(p: number): void;
    _retrom_set_heap_kb?(kb: number): void;
    _retrom_init(f: number, e: number): number;
    _retrom_shutdown(): void;
    _retrom_event(c: number, p0: number, p1: number): number;
    _retrom_timer_fire(): number;
    _retrom_set_edit_text(p: number, n: number): number;
    _retrom_width(): number;
    _retrom_height(): number;
    _retrom_pixels(): number;
    _retrom_frame_seq(): number;
  };

  type InitPayload = {
    mjsBytes: Uint8Array;
    wasmBytes: Uint8Array;
    cfunctionBytes: Uint8Array;
    gb12Bytes: Uint8Array;
    gb12v2Bytes: Uint8Array;
    gb16Bytes: Uint8Array;
    netpayBytes: Uint8Array;
    flaengineBytes: Uint8Array;
    brwcoreBytes: Uint8Array;
    mrpBytes: Uint8Array;
    restoredFiles: readonly (readonly [string, Uint8Array])[];
    heapKb: number;
  };

  const wself = globalThis as unknown as {
    postMessage(msg: unknown, transfer?: Transferable[]): void;
    onmessage: ((ev: MessageEvent) => void) | null;
  };

  let core: Core | null = null;
  let stopped = false;
  let paused = false;
  let lastSeq = 0;
  let timerId = 0;
  let timerRemaining = 0;
  let timerDeadline = 0;
  let saveScanTimer = 0;
  let lastSaveSig = "";
  let nextMenuHandle = 1;
  const menuHandles = new Set<number>();

  const SYS_PREFIXES = ["system/", "plugins/", "vld/"];
  const SYS_FILES = new Set(["game.mrp", "time.py.sys"]);

  function decodeUcs2Be(heap: Uint8Array, ptr: number): string {
    if (!ptr || ptr < 0 || ptr + 1 >= heap.byteLength) {return "";}
    const chars: string[] = [];
    for (let i = ptr; i + 1 < heap.byteLength && chars.length < 4096; i += 2) {
      const code = (heap[i] << 8) | heap[i + 1];
      if (code === 0) {break;}
      chars.push(String.fromCharCode(code));
    }
    return chars.join("");
  }

  function isIgnored(rel: string): boolean {
    const lower = rel.toLowerCase();
    return SYS_FILES.has(lower) || lower.endsWith(".adl") || SYS_PREFIXES.some(p => lower.startsWith(p));
  }

  function clearVmTimer(): void {
    if (timerId) {clearTimeout(timerId); timerId = 0;}
    timerDeadline = 0;
  }

  function pushFrameIfDirty(): void {
    if (!core || stopped) {return;}
    const seq = core._retrom_frame_seq();
    if (seq === lastSeq) {return;}
    const w = core._retrom_width(), h = core._retrom_height(), ptr = core._retrom_pixels();
    if (w < 1 || w > 640 || h < 1 || h > 640 || ptr < 1 || ptr + w * h * 4 > core.HEAPU8.byteLength) {
      wself.postMessage({type: "fatal", code: "VMRP_FRAME_INVALID"});
      return;
    }
    const copy = core.HEAPU8.slice(ptr, ptr + w * h * 4);
    lastSeq = seq;
    wself.postMessage({type: "frame", width: w, height: h, pixels: copy.buffer}, [copy.buffer]);
  }

  function scanSaves(): void {
    if (!core || stopped) {return;}
    const fs = core.FS;
    const files: [string, Uint8Array][] = [];
    let total = 0;
    const sigParts: string[] = [];
    const queue: [string, string][] = [["/mythroad", ""]];
    while (queue.length > 0 && files.length < 256) {
      const [dir, prefix] = queue.shift()!;
      let names: string[];
      try {names = fs.readdir(dir).filter(n => n !== "." && n !== "..").sort();} catch {continue;}
      for (const name of names) {
        const rel = prefix ? `${prefix}/${name}` : name;
        const full = `${dir}/${name}`;
        const st = fs.stat(full);
        if (fs.isDir(st.mode)) {
          if (!SYS_PREFIXES.includes(`${rel.toLowerCase()}/`)) {queue.push([full, rel]);}
        } else if (fs.isFile(st.mode) && !isIgnored(rel) && total + st.size <= 8 * 1024 * 1024) {
          const data = Uint8Array.from(fs.readFile(full));
          total += data.byteLength;
          let h = 2166136261;
          for (let i = 0; i < data.byteLength; i++) {h ^= data[i]; h = Math.imul(h, 16777619);}
          sigParts.push(`${rel}:${data.byteLength}:${h >>> 0}`);
          files.push([rel, data]);
          if (files.length >= 256) {break;}
        }
      }
    }
    const sig = sigParts.join("|");
    if (sig === lastSaveSig) {return;}
    lastSaveSig = sig;
    const transfer = files.map(([, b]) => b.buffer);
    wself.postMessage({type: "saves", files}, transfer);
  }

  function scheduleVmTimer(ms: number): void {
    clearVmTimer();
    const delay = Math.max(0, ms | 0);
    if (paused) {timerRemaining = delay; return;}
    timerRemaining = 0;
    timerDeadline = performance.now() + delay;
    timerId = setTimeout(() => {
      timerId = 0; timerDeadline = 0;
      if (!stopped && !paused && core) {
        core._retrom_timer_fire();
        pushFrameIfDirty();
      }
    }, delay) as unknown as number;
  }

  function allocCString(c: Core, text: string): number {
    const n = c.lengthBytesUTF8(text) + 1;
    const p = c._malloc(n);
    if (!p) {throw new Error("VMRP_ALLOCATION_FAILED");}
    c.stringToUTF8(text, p, n);
    return p;
  }

  async function init(payload: InitPayload): Promise<void> {
    const modUrl = URL.createObjectURL(new Blob([payload.mjsBytes as Uint8Array<ArrayBuffer>], {type: "text/javascript"}));
    let mod: {default?: (opts: unknown) => Promise<Core>};
    try {
      mod = await import(/* @vite-ignore */ modUrl);
    } finally {URL.revokeObjectURL(modUrl);}
    if (typeof mod?.default !== "function") {throw new Error("VMRP_CORE_ABI_MISMATCH");}
    const retromHost = {
      timerStart: (ms: number) => {if (!stopped) {scheduleVmTimer(ms);}},
      timerStop: () => {clearVmTimer(); timerRemaining = 0;},
      onExit: () => {
        if (!stopped) {
          clearVmTimer();
          scanSaves();
          wself.postMessage({type: "exit"});
        }
      },
      onFatal: (ptr: number) => {
        if (!stopped) {
          clearVmTimer();
          wself.postMessage({type: "fatal", code: core ? core.UTF8ToString(ptr) : "VMRP_EXECUTION_FAILED"});
        }
      },
      playSound: (soundType: number, ptr: number, len: number, loop: number) => {
        if (!core || stopped || len <= 0 || ptr < 1 || ptr + len > core.HEAPU8.byteLength) {return 0;}
        const copy = core.HEAPU8.slice(ptr, ptr + len);
        wself.postMessage({type: "soundPlay", soundType, data: copy.buffer, loop: loop !== 0}, [copy.buffer]);
        return 0;
      },
      stopSound: (soundType: number) => {wself.postMessage({type: "soundStop", soundType}); return 0;},
      startShake: () => 0,
      stopShake: () => 0,
      dialogCreate: (t: number, b: number, k: number) => {
        if (core) {wself.postMessage({type: "dialogOpen", title: decodeUcs2Be(core.HEAPU8, t), text: decodeUcs2Be(core.HEAPU8, b), keyType: k, editable: false, maxSize: 0});}
        return 1234;
      },
      dialogRelease: () => {wself.postMessage({type: "dialogClose"}); return 0;},
      dialogRefresh: (_h: number, t: number, b: number, k: number) => {
        if (core) {wself.postMessage({type: "dialogRefresh", title: decodeUcs2Be(core.HEAPU8, t), text: decodeUcs2Be(core.HEAPU8, b), keyType: k});}
        return 0;
      },
      textCreate: (t: number, b: number, k: number) => {
        if (core) {wself.postMessage({type: "dialogOpen", title: decodeUcs2Be(core.HEAPU8, t), text: decodeUcs2Be(core.HEAPU8, b), keyType: k, editable: false, maxSize: 0});}
        return 1234;
      },
      textRelease: () => {wself.postMessage({type: "dialogClose"}); return 0;},
      textRefresh: (_h: number, t: number, b: number) => {
        if (core) {wself.postMessage({type: "dialogRefresh", title: decodeUcs2Be(core.HEAPU8, t), text: decodeUcs2Be(core.HEAPU8, b), keyType: -1});}
        return 0;
      },
      editCreate: (t: number, b: number, _et: number, max: number) => {
        if (core) {wself.postMessage({type: "dialogOpen", title: decodeUcs2Be(core.HEAPU8, t), text: decodeUcs2Be(core.HEAPU8, b), keyType: 1, editable: true, maxSize: max});}
        return 1234;
      },
      editRelease: () => {wself.postMessage({type: "dialogClose"}); return 0;},
      menuCreate: (t: number, count: number) => {
        if (!core || count < 0 || count > 256) {return -1;}
        const handle = nextMenuHandle++;
        menuHandles.add(handle);
        wself.postMessage({type: "menuCreate", handle, title: decodeUcs2Be(core.HEAPU8, t), count});
        return handle;
      },
      menuSetItem: (handle: number, textPtr: number, index: number) => {
        if (!core || !menuHandles.has(handle) || index < 0 || index >= 256) {return -1;}
        wself.postMessage({type: "menuSetItem", handle, text: decodeUcs2Be(core.HEAPU8, textPtr), index});
        return 0;
      },
      menuShow: (handle: number) => {
        if (!menuHandles.has(handle)) {return -1;}
        wself.postMessage({type: "menuShow", handle});
        return 0;
      },
      menuRelease: (handle: number) => {
        menuHandles.delete(handle);
        wself.postMessage({type: "menuRelease", handle});
        return 0;
      },
      menuRefresh: (handle: number) => {
        if (!menuHandles.has(handle)) {return -1;}
        wself.postMessage({type: "menuRefresh", handle});
        return 0;
      },
    };
    core = await mod.default({
      noInitialRun: true,
      wasmBinary: payload.wasmBytes,
      locateFile: (path: string) => path,
      retromHost,
      print: () => {},
      printErr: (line: string) => console.warn("VMRP", line),
    });
    core.FS.mkdirTree("/mythroad/system");
    core.FS.mkdirTree("/mythroad/plugins/ose");
    core.FS.writeFile("/cfunction.ext", payload.cfunctionBytes);
    core.FS.writeFile("/mythroad/system/gb12.uc2", payload.gb12Bytes);
    if (payload.gb12Bytes.byteLength === 1179630) {
      core.FS.writeFile("/mythroad/system/gb12_uc2.adl", new Uint8Array([0x01, 0x00, 0x00, 0x00, 0xa0, 0xd9, 0x08, 0x00]));
    }
    core.FS.writeFile("/mythroad/system/gb12v2.uc2", payload.gb12v2Bytes);
    if (payload.gb12v2Bytes.byteLength === 1179630) {
      core.FS.writeFile("/mythroad/system/gb12v2.adl", new Uint8Array([0x02, 0x00, 0x00, 0x00, 0xe4, 0x7a, 0x07, 0x00]));
    }
    core.FS.writeFile("/mythroad/system/gb16.uc2", payload.gb16Bytes);
    core.FS.writeFile("/mythroad/plugins/netpay.mrp", payload.netpayBytes);
    core.FS.writeFile("/mythroad/plugins/flaengine.mrp", payload.flaengineBytes);
    core.FS.writeFile("/mythroad/plugins/ose/brwcore.mrp", payload.brwcoreBytes);
    core.FS.writeFile("/mythroad/game.mrp", payload.mrpBytes);
    for (const [rel, data] of payload.restoredFiles) {
      if (isIgnored(rel)) {continue;}
      const target = `/mythroad/${rel}`;
      const slash = target.lastIndexOf("/");
      if (slash > 0) {core.FS.mkdirTree(target.slice(0, slash));}
      core.FS.writeFile(target, data);
    }
    core._retrom_set_heap_kb?.(payload.heapKb);
    const p1 = allocCString(core, "game.mrp");
    const p2 = allocCString(core, "start.mr");
    let rc = -1;
    try {rc = core._retrom_init(p1, p2);} finally {core._free(p1); core._free(p2);}
    if (rc !== 0) {throw new Error("VMRP_START_FAILED");}
    pushFrameIfDirty();
    scanSaves();
    saveScanTimer = setInterval(scanSaves, 400) as unknown as number;
  }

  const commandHandlers: Readonly<Record<string, (msg: Record<string, unknown>) => void>> = {
    event(msg) {
      if (core && !stopped && !paused) {
        core._retrom_event(msg.code as number, msg.p0 as number, msg.p1 as number);
        pushFrameIfDirty();
      }
    },
    editText(msg) {
      if (!core || stopped) {return;}
      const bytes = new Uint8Array(msg.bytes as ArrayBuffer);
      const ptr = core._malloc(Math.max(2, bytes.byteLength));
      if (ptr) {core.HEAPU8.set(bytes, ptr); core._retrom_set_edit_text(ptr, bytes.byteLength); core._free(ptr);}
    },
    pause() {
      if (paused) {return;}
      paused = true;
      if (timerId && timerDeadline > 0) {timerRemaining = Math.max(0, Math.round(timerDeadline - performance.now())); clearVmTimer();}
    },
    resume() {
      if (!paused) {return;}
      paused = false;
      if (timerRemaining > 0 && !stopped) {scheduleVmTimer(timerRemaining);}
    },
    flushSaves(msg) {
      scanSaves();
      wself.postMessage({type: "savesFlushed", id: msg.id});
    },
    shutdown(msg) {
      stopped = true;
      clearVmTimer();
      if (saveScanTimer) {clearInterval(saveScanTimer); saveScanTimer = 0;}
      try {core?._retrom_shutdown();} finally {core = null;}
      wself.postMessage({type: "shutdownDone", id: msg.id});
    },
  };

  wself.onmessage = (event: MessageEvent) => {
    const msg = event.data as Record<string, unknown>;
    if (msg.cmd === "init") {
      void init(msg.payload as InitPayload)
        .then(() => wself.postMessage({type: "ready"}))
        .catch(err => wself.postMessage({type: "initError", message: err instanceof Error ? err.message : "VMRP_START_FAILED"}));
      return;
    }
    commandHandlers[msg.cmd as string]?.(msg);
  };
}
