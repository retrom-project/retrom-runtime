import {runVmrpWorker} from "./worker.js";
import type {SaveFile} from "./save.js";

export type VmrpWorkerEvents = {
  onFrame(width: number, height: number, pixels: Uint8Array): void;
  onSaves(files: SaveFile[]): void;
  onSoundPlay(soundType: number, data: Uint8Array, loop: boolean): void;
  onSoundStop(soundType: number): void;
  onDialogOpen(title: string, text: string, keyType: number, editable: boolean, maxSize: number): void;
  onDialogRefresh(title: string, text: string, keyType: number): void;
  onDialogClose(): void;
  onExit(): void;
  onFatal(code: string): void;
};

export type VmrpWorkerInitInput = {
  mjsBytes: Uint8Array;
  wasmBytes: Uint8Array;
  cfunctionBytes: Uint8Array;
  gb12Bytes: Uint8Array;
  gb16Bytes: Uint8Array;
  netpayBytes: Uint8Array;
  flaengineBytes: Uint8Array;
  brwcoreBytes: Uint8Array;
  mrpBytes: Uint8Array;
  restoredFiles: readonly SaveFile[];
  heapKb: number;
};

export class VmrpWorkerClient {
  private readonly worker: Worker;
  private closed = false;
  private readyResolve: (() => void) | null = null;
  private readyReject: ((err: Error) => void) | null = null;
  private flushSeq = 0;
  private flushWaiters = new Map<number, () => void>();

  constructor(private readonly events: VmrpWorkerEvents) {
    const source = `(${runVmrpWorker.toString()})();`;
    const url = URL.createObjectURL(new Blob([source], {type: "text/javascript"}));
    try {this.worker = new Worker(url, {type: "module", name: "retrom-vmrp"});}
    finally {URL.revokeObjectURL(url);}
    this.worker.onmessage = (event: MessageEvent) => this.handleMessage(event.data as Record<string, unknown>);
    this.worker.onerror = (event) => {
      event.preventDefault();
      const err = new Error(event.message || "VMRP_WORKER_FAILED");
      this.failPending(err);
      this.events.onFatal(err.message);
    };
  }

  init(input: VmrpWorkerInitInput, signal?: AbortSignal): Promise<void> {
    if (this.closed) {return Promise.reject(new Error("VMRP_RUNTIME_STOPPED"));}
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {this.terminate(); reject(signal?.reason instanceof Error ? signal.reason : new Error("ABORTED"));};
      if (signal?.aborted) {onAbort(); return;}
      signal?.addEventListener("abort", onAbort, {once: true});
      this.readyResolve = () => {signal?.removeEventListener("abort", onAbort); resolve();};
      this.readyReject = (err) => {signal?.removeEventListener("abort", onAbort); reject(err);};
      const transfer: Transferable[] = [
        input.mjsBytes.buffer, input.wasmBytes.buffer, input.cfunctionBytes.buffer,
        input.gb12Bytes.buffer, input.gb16Bytes.buffer, input.netpayBytes.buffer,
        input.flaengineBytes.buffer, input.brwcoreBytes.buffer, input.mrpBytes.buffer,
        ...input.restoredFiles.map(([, b]) => b.buffer),
      ];
      this.worker.postMessage({cmd: "init", payload: input}, transfer);
    });
  }

  sendEvent(code: number, p0: number, p1: number): void {
    if (!this.closed) {this.worker.postMessage({cmd: "event", code, p0, p1});}
  }

  setEditText(encoded: Uint8Array): void {
    if (this.closed) {return;}
    const copy = encoded.slice();
    this.worker.postMessage({cmd: "editText", bytes: copy.buffer}, [copy.buffer]);
  }

  pause(): void {if (!this.closed) {this.worker.postMessage({cmd: "pause"});}}
  resume(): void {if (!this.closed) {this.worker.postMessage({cmd: "resume"});}}

  flushSaves(): Promise<void> {
    if (this.closed) {return Promise.resolve();}
    const id = ++this.flushSeq;
    return new Promise<void>(resolve => {
      this.flushWaiters.set(id, resolve);
      this.worker.postMessage({cmd: "flushSaves", id});
    });
  }

  terminate(): void {
    if (this.closed) {return;}
    this.closed = true;
    this.worker.terminate();
    this.failPending(new Error("VMRP_RUNTIME_STOPPED"));
  }

  private failPending(err: Error): void {
    this.readyReject?.(err);
    this.readyResolve = null;
    this.readyReject = null;
    for (const resolve of this.flushWaiters.values()) {resolve();}
    this.flushWaiters.clear();
  }

  private handleMessage(msg: Record<string, unknown>): void {
    const type = msg.type as string;
    if (type === "ready") {this.readyResolve?.(); this.readyResolve = null; this.readyReject = null; return;}
    if (type === "initError") {
      const err = new Error((msg.message as string) || "VMRP_START_FAILED");
      this.readyReject?.(err); this.readyResolve = null; this.readyReject = null; return;
    }
    if (type === "frame") {this.events.onFrame(msg.width as number, msg.height as number, new Uint8Array(msg.pixels as ArrayBuffer)); return;}
    if (type === "saves") {this.events.onSaves(msg.files as SaveFile[]); return;}
    if (type === "savesFlushed") {const r = this.flushWaiters.get(msg.id as number); this.flushWaiters.delete(msg.id as number); r?.(); return;}
    if (type === "soundPlay") {this.events.onSoundPlay(msg.soundType as number, new Uint8Array(msg.data as ArrayBuffer), Boolean(msg.loop)); return;}
    if (type === "soundStop") {this.events.onSoundStop(msg.soundType as number); return;}
    if (type === "dialogOpen") {
      this.events.onDialogOpen(msg.title as string, msg.text as string, msg.keyType as number, Boolean(msg.editable), msg.maxSize as number); return;
    }
    if (type === "dialogRefresh") {this.events.onDialogRefresh(msg.title as string, msg.text as string, msg.keyType as number); return;}
    if (type === "dialogClose") {this.events.onDialogClose(); return;}
    if (type === "exit") {this.events.onExit(); return;}
    if (type === "fatal") {this.events.onFatal((msg.code as string) || "VMRP_EXECUTION_FAILED");}
  }
}
