import type {AdapterContentOptions} from "../provider/content-inputs.js";
import type {MountedRuntimeAdapter, RuntimeProgressReporter} from "../internal-adapter.js";
import {loadCore, type CoreLoader, type CoreParameters, type NP2Core} from "./core.js";
import {openDiskReader, type DiskSource} from "./content.js";
import {configuration, diskName, hdiHeaderSize} from "./disk.js";
import {NP2HddOverlay} from "./hdd-overlay.js";
import {installGamepad} from "./input.js";
import {decodeOverlayState, decodeState, encodeOverlayState, encodeState} from "./state.js";
export type NP2Parameters = CoreParameters & {disk: DiskSource};
const root = "/emulator/np2kai/";
const probeBytes = 4096;

type PreparedDisk =
  | {kind: "hdi"; name: "game.hdi"; stub: Uint8Array; overlay: NP2HddOverlay; restoredState: Uint8Array | null}
  | {kind: "d88"; name: "game.d88"; base: Uint8Array; initial: Uint8Array; restoredState: Uint8Array | null};

async function prepareDisk(source: DiskSource, restore: Uint8Array | null,
  content: AdapterContentOptions | undefined, signal?: AbortSignal): Promise<PreparedDisk> {
  const reader = await openDiskReader(source, content?.contentSession, signal);
  try {
    const probe = new Uint8Array(Math.min(probeBytes, source.sizeBytes));
    await reader.readInto(0, probe, signal);
    const name = diskName(probe, source.sizeBytes);
    if (name === "game.hdi") {
      const stubSize = Math.min(source.sizeBytes, Math.max(probeBytes, hdiHeaderSize(probe)));
      let stub: Uint8Array;
      if (stubSize <= probe.byteLength) {
        stub = probe.slice(0, stubSize);
      } else {
        stub = new Uint8Array(stubSize);
        stub.set(probe, 0);
        await reader.readInto(probe.byteLength, stub.subarray(probe.byteLength), signal);
      }
      const restored = restore ? decodeOverlayState(restore, source.sha256, source.sizeBytes) : null;
      const overlay = new NP2HddOverlay(reader, source.sizeBytes, restored?.dirtyBlocks);
      overlay.patchHeaderStub(stub);
      return {kind: "hdi", name: "game.hdi", stub, overlay, restoredState: restored?.state ?? null};
    }
    const base = new Uint8Array(source.sizeBytes);
    base.set(probe, 0);
    if (source.sizeBytes > probe.byteLength) {
      await reader.readInto(probe.byteLength, base.subarray(probe.byteLength), signal);
    }
    await reader.close();
    const restored = restore ? decodeState(restore, source.sha256, base) : null;
    return {kind: "d88", name: "game.d88", base, initial: restored?.disk ?? base, restoredState: restored?.state ?? null};
  } catch (error) {
    await reader.close();
    throw error;
  }
}

export async function mountNP2(config: NP2Parameters, target: HTMLElement, win: Window,
  restore: Uint8Array | null, _progress: RuntimeProgressReporter, reportFailure: (error: Error) => void,
  signal?: AbortSignal, loader: CoreLoader = loadCore, content?: AdapterContentOptions): Promise<MountedRuntimeAdapter> {
  if (target.ownerDocument !== win.document) {throw new Error("NP2KAI_RUNTIME_CONFIG_INVALID");}
  const prepared = await prepareDisk(config.disk, restore, content, signal);
  const canvas = win.document.createElement("canvas"); canvas.width = 640; canvas.height = 400; canvas.tabIndex = 0; canvas.id = "canvas";
  canvas.setAttribute("aria-label", "PC-98 game"); target.append(canvas);
  let core: NP2Core;
  try {core = await loader(config, win, canvas, signal, content?.contentSession);}
  catch (error) {
    canvas.remove();
    if (prepared.kind === "hdi") {await prepared.overlay.close();}
    throw error;
  }
  let stopped = false, paused = true, started = false, ready = false, mainSettled = false;
  let mainDone: Promise<void> = Promise.resolve();
  const toRealmBytes = realmByteConverter(win);
  const controls = installGamepad(win, (key, value) => core._retrom_key(key, value));
  const exit = async () => {
    if (stopped) {return;}
    stopped = true; controls.stop(); signal?.removeEventListener("abort", abort);
    try {
      core._retrom_stop();
      if (started && ready && !mainSettled && core.retromWhenIdle) {
        await drainExitIdle(core.retromWhenIdle(), mainDone, win);
      }
    } finally {
      if (prepared.kind === "hdi") {await prepared.overlay.close();}
      canvas.remove();
    }
  };
  const abort = () => {void exit();};
  try {
    signal?.throwIfAborted();
    if (prepared.kind === "hdi") {
      if (typeof core.retromWhenIdle !== "function") {throw new Error("NP2KAI_ABI_MISMATCH");}
      core.FS.writeFile(root + prepared.name, toRealmBytes(prepared.stub));
      core.retromHddRange = createHddRangeBridge(root + prepared.name, prepared.overlay, toRealmBytes);
    } else {
      core.FS.writeFile(root + prepared.name, toRealmBytes(prepared.initial));
    }
    core.FS.writeFile(root + "np21kai.cfg", configuration(prepared.name));
    started = true;
    const main = core.callMain(["-c", root + "np21kai.cfg", ...(prepared.name.endsWith(".d88") ? [root + prepared.name] : [])]);
    mainDone = Promise.resolve(main).then(() => {mainSettled = true;}, error => {
      mainSettled = true;
      if (!stopped) {void exit(); reportFailure(asError(error));}
    });
    await waitReady(core, win, signal);
    ready = true;
    if (prepared.restoredState) {
      await core.retromWhenIdle?.();
      core.FS.writeFile(root + "state.bin", toRealmBytes(prepared.restoredState));
      if (core._retrom_restore() !== 0) {throw new Error("NP2KAI_CHECKPOINT_RESTORE_FAILED");}
      core.FS.unlink(root + "state.bin");
    }
    signal?.throwIfAborted(); signal?.addEventListener("abort", abort, {once: true});
    paused = false; core._retrom_pause(0); canvas.focus();
  } catch (error) {await exit(); throw error;}
  const active = () => {if (stopped) {throw new Error("NP2KAI_RUNTIME_EXITED");}};
  return {
    touchGamepad: {faces: [
      {index: 0, label: "空格", slot: "bottom"}, {index: 1, label: "Esc", slot: "right"},
      {index: 2, label: "Z", slot: "left"}, {index: 3, label: "X", slot: "top"},
    ], auxiliary: [{index: 9, label: "Enter", side: "center-right"}]},
    async checkpoint() {
      active(); const wasPaused = paused; core._retrom_pause(1); controls.pause(true);
      try {
        await core.retromWhenIdle?.();
        if (core._retrom_save() !== 0) {throw new Error("NP2KAI_CHECKPOINT_FAILED");}
        const state = core.FS.readFile(root + "state.bin");
        const bytes = prepared.kind === "hdi"
          ? encodeOverlayState(config.disk.sha256, prepared.overlay.sizeBytes, prepared.overlay.dirtyBlocks, state)
          : encodeState(config.disk.sha256, prepared.base, core.FS.readFile(root + prepared.name), state);
        core.FS.unlink(root + "state.bin"); return {bytes, format: "np2kai-state-v1"};
      } finally {if (!stopped) {core._retrom_pause(wasPaused ? 1 : 0); controls.pause(wasPaused);}}
    },
    exit,
    getCanvas: () => stopped ? null : canvas,
    getFrameCount: () => stopped ? null : core._retrom_frame_count(),
    getCheckpointAvailability: () => stopped ? {available: false, blocker: "NOT_READY"} : {available: true, blocker: null},
    async pause() {
      active(); paused = true; controls.pause(true); core._retrom_pause(1);
      await core.retromWhenIdle?.();
    },
    async resume() {active(); paused = false; controls.pause(false); core._retrom_pause(0);},
    async screenshot() {
      active();
      const image = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("NP2KAI_SCREENSHOT_FAILED")), "image/png"));
      return new Blob([await image.arrayBuffer()], {type: image.type});
    },
    setVolume: null,
  };
}
function realmByteConverter(win: Window): (bytes: Uint8Array) => Uint8Array {
  const ByteArray = (win as Window & {Uint8Array: Uint8ArrayConstructor}).Uint8Array;
  return (bytes) => (bytes instanceof ByteArray ? bytes : new ByteArray(bytes));
}
function createHddRangeBridge(path: string, overlay: NP2HddOverlay, toRealmBytes: (bytes: Uint8Array) => Uint8Array) {
  return {
    path,
    sizeBytes: overlay.sizeBytes,
    read: (offset: number, length: number) => {
      const result = overlay.read(offset, length);
      return result instanceof Promise ? result.then(toRealmBytes) : toRealmBytes(result);
    },
    write: (offset: number, payload: Uint8Array) => overlay.write(offset, payload),
  };
}
async function drainExitIdle(idle: Promise<void>, mainDone: Promise<void>, win: Window) {
  let timer: number | undefined;
  const timeout = new Promise<void>(resolve => {timer = win.setTimeout(resolve, 5000);});
  try {
    await Promise.race([idle.catch(() => {}), mainDone, timeout]);
  } finally {
    if (timer !== undefined) {win.clearTimeout(timer);}
  }
}
async function waitReady(core: NP2Core, win: Window, signal?: AbortSignal) {
  const deadline = performance.now() + 30000;
  while (!core._retrom_is_ready()) {
    signal?.throwIfAborted();
    if (performance.now() >= deadline) {throw new Error("NP2KAI_START_TIMEOUT");}
    await new Promise(resolve => win.setTimeout(resolve, 10));
  }
}
function asError(value: unknown) {return value instanceof Error ? value : new Error("NP2KAI_RUNTIME_FAILED");}
