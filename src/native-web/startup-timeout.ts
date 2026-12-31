export type NativeReadyOptions = {
  loading?: {subscribe(listener: (busy: boolean, error?: Error) => void): () => void};
  signal?: AbortSignal;
};

/** Content I/O bounds each read; the engine deadline covers only time without reads. */
export function nativeReadyDeadline(options: NativeReadyOptions, fail: (error: Error) => void,
  timeout = {milliseconds: 30_000, code: "RPG_RUNTIME_TIMEOUT"}): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: (() => void) | undefined;
  let closed = false;
  const dispose = () => {
    if (closed) {return;}
    closed = true; clearTimeout(timer); unsubscribe?.();
    options.signal?.removeEventListener("abort", abort);
  };
  const finish = (error: Error) => {dispose(); fail(error);};
  const abort = () => finish(new DOMException("Aborted", "AbortError"));
  const changed = (busy: boolean, error?: Error) => {
    if (closed) {return;}
    if (error) {finish(error); return;}
    clearTimeout(timer);
    if (!busy) {timer = setTimeout(() => finish(new Error(timeout.code)), timeout.milliseconds);}
  };
  if (options.signal?.aborted) {abort(); return dispose;}
  options.signal?.addEventListener("abort", abort, {once: true});
  if (options.loading) {unsubscribe = options.loading.subscribe(changed);} else {changed(false);}
  if (closed) {unsubscribe?.();}
  return dispose;
}

/** Local activity only: no additional messages or capabilities cross the game frame. */
export class NativeContentActivity {
  private active = 0;
  private networkWaiting = false;
  private error?: Error;
  private readonly listeners = new Set<(busy: boolean, error?: Error) => void>();
  private get busy(): boolean {return this.active > 0 || this.networkWaiting;}
  subscribe(listener: (busy: boolean, error?: Error) => void): () => void {
    this.listeners.add(listener); listener(this.busy, this.error);
    return () => {this.listeners.delete(listener);};
  }
  fail(error: Error): void {
    if (this.error) {return;}
    this.error = error;
    for (const listener of this.listeners) {listener(this.busy, error);}
  }
  setNetworkWaiting(waiting: boolean): void {
    if (this.networkWaiting === waiting) {return;}
    const wasBusy = this.busy;
    this.networkWaiting = waiting;
    if (this.busy !== wasBusy) {
      for (const listener of this.listeners) {listener(this.busy, this.error);}
    }
  }
  begin(): () => void {
    const wasBusy = this.busy;
    this.active++;
    if (!wasBusy) {for (const listener of this.listeners) {listener(true, this.error);}}
    let finished = false;
    return () => {
      if (finished) {return;}
      finished = true; this.active--;
      if (!this.busy) {for (const listener of this.listeners) {listener(false, this.error);}}
    };
  }
}
