export type IdleTimerHost = Pick<Window, "setTimeout" | "clearTimeout">;

export type StartupActivitySnapshot = {
  busy: boolean;
  progress: number;
  networkWaiting: boolean;
};

type ActivityListener = (snapshot: StartupActivitySnapshot) => void;

/** Tracks active content transfers, byte progress, and NetworkWait state during startup. */
export class StartupActivity {
  private active = 0;
  private networkWaiting = false;
  private progressCount = 0;
  private readonly listeners = new Set<ActivityListener>();

  get busy(): boolean {
    return this.active > 0 || this.networkWaiting;
  }

  get isNetworkWaiting(): boolean {
    return this.networkWaiting;
  }

  get snapshot(): StartupActivitySnapshot {
    return {busy: this.busy, progress: this.progressCount, networkWaiting: this.networkWaiting};
  }

  begin(): () => void {
    const wasBusy = this.busy;
    this.active += 1;
    if (!wasBusy) {this.notify();}
    let finished = false;
    return () => {
      if (finished) {return;}
      finished = true;
      this.active = Math.max(0, this.active - 1);
      if (!this.busy) {this.notify();}
    };
  }

  setNetworkWaiting(waiting: boolean): void {
    if (this.networkWaiting === waiting) {return;}
    this.networkWaiting = waiting;
    this.notify();
  }

  touch(): void {
    this.progressCount += 1;
    this.notify();
  }

  subscribe(listener: ActivityListener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => {this.listeners.delete(listener);};
  }

  private notify(): void {
    const current = this.snapshot;
    for (const listener of this.listeners) {listener(current);}
  }
}

export type IdleWatchdog = {
  touch(): void;
  stop(): void;
};

/**
 * Bounds startup initialization idle time while pausing whenever transfers or
 * NetworkWait are active, and resetting whenever byte progress advances.
 */
export function createIdleWatchdog(
  host: IdleTimerHost,
  idleTimeoutMs: number,
  onTimeout: () => void,
  activity?: StartupActivity,
  signal?: AbortSignal,
): IdleWatchdog {
  let stopped = false;
  let timer: ReturnType<IdleTimerHost["setTimeout"]> | null = null;
  let busy = activity?.busy ?? false;

  const clear = () => {
    if (timer !== null) {
      host.clearTimeout(timer);
      timer = null;
    }
  };

  const arm = () => {
    clear();
    if (stopped || busy) {return;}
    timer = host.setTimeout(() => {
      timer = null;
      if (!stopped && !busy) {
        stop();
        onTimeout();
      }
    }, idleTimeoutMs);
  };

  const onAbort = () => stop();
  let unsubscribe: (() => void) | undefined;

  const stop = () => {
    if (stopped) {return;}
    stopped = true;
    clear();
    unsubscribe?.();
    unsubscribe = undefined;
    signal?.removeEventListener("abort", onAbort);
  };

  if (signal?.aborted) {
    stopped = true;
  } else {
    signal?.addEventListener("abort", onAbort, {once: true});
    if (activity) {
      unsubscribe = activity.subscribe(snapshot => {
        if (stopped) {return;}
        busy = snapshot.busy;
        if (busy) {clear();} else {arm();}
      });
    } else {
      arm();
    }
  }

  return {
    touch() {
      if (!stopped && !busy) {arm();}
    },
    stop,
  };
}

export type IdleTimeoutOptions = {
  host?: IdleTimerHost;
  activity?: StartupActivity;
  signal?: AbortSignal;
};

/** Await a startup promise with a transfer-aware idle timeout instead of a wall-clock cap. */
export async function awaitWithIdleTimeout<T>(
  promise: Promise<T>,
  idleTimeoutMs: number,
  code: string,
  options: IdleTimeoutOptions = {},
): Promise<T> {
  const host = options.host ?? globalThis;
  const signal = options.signal;
  signal?.throwIfAborted();
  let watchdog: IdleWatchdog | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        onAbort = () => reject(new DOMException("Aborted", "AbortError"));
        signal?.addEventListener("abort", onAbort, {once: true});
        watchdog = createIdleWatchdog(host, idleTimeoutMs, () => reject(new Error(code)), options.activity, signal);
      }),
    ]);
  } finally {
    watchdog?.stop();
    if (onAbort) {signal?.removeEventListener("abort", onAbort);}
  }
}
