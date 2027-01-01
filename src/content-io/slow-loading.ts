import {State} from "./bridge/blocking.js";

export type ContentLoadingState = "LOADING" | "IDLE";

/** Foreground on-demand reads shorter than this stay silent so fast cache/LAN/4G hits never flash UI. */
export const SLOW_LOAD_THRESHOLD_MS = 1000;
/** Brief hide debounce avoids flicker across sequential cold reads within the same scene transition. */
export const SLOW_LOAD_HIDE_DELAY_MS = 120;
/** Polling cadence for Worker-side synchronous channel blocking reads (`control[0] === State.REQUESTED`). */
export const SYNC_LOAD_POLL_INTERVAL_MS = 25;
/**
 * Consecutive idle polls required before releasing a sync-channel slow-load hold.
 * Bridges the tiny (<1ms) gap between sequential 256 KiB blocks of a multi-block foreground read
 * without inflating short reads past `SLOW_LOAD_THRESHOLD_MS`.
 */
export const SYNC_LOAD_IDLE_GRACE_POLLS = 2;

/**
 * Tracks active foreground on-demand content reads and reports LOADING only once a read has stayed
 * in flight past `thresholdMs`, returning to IDLE once all foreground reads finish.
 */
export class SlowLoadTracker {
  private active = 0;
  private loading = false;
  private suppressed = false;
  private showTimer: ReturnType<typeof setTimeout> | undefined;
  private hideTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(
    private readonly onChange: (state: ContentLoadingState) => void = () => {},
    private readonly thresholdMs = SLOW_LOAD_THRESHOLD_MS,
    private readonly hideDelayMs = SLOW_LOAD_HIDE_DELAY_MS,
  ) {}

  get state(): ContentLoadingState {
    return this.loading ? "LOADING" : "IDLE";
  }

  /**
   * Suppresses LOADING while a higher-priority network outage notice is active and restarts the
   * slow-load threshold on recovery so completing a recovered read never flashes LOADING.
   */
  setSuppressed(suppressed: boolean): void {
    if (this.disposed || this.suppressed === suppressed) {return;}
    this.suppressed = suppressed;
    if (suppressed) {
      this.clearShowTimer();
      this.clearHideTimer();
      if (this.loading) {
        this.loading = false;
        this.onChange("IDLE");
      }
      return;
    }
    if (this.active > 0) {
      this.scheduleShow();
    }
  }

  enter(): () => void {
    if (this.disposed) {return () => {};}
    this.active += 1;
    if (this.active === 1) {
      this.clearHideTimer();
      if (!this.suppressed) {this.scheduleShow();}
    }
    let released = false;
    return () => {
      if (released) {return;}
      released = true;
      if (this.disposed || this.active === 0) {return;}
      this.active -= 1;
      if (this.active === 0) {
        this.clearShowTimer();
        this.scheduleHide();
      }
    };
  }

  dispose(): void {
    if (this.disposed) {return;}
    this.disposed = true;
    this.active = 0;
    this.clearShowTimer();
    this.clearHideTimer();
    if (this.loading) {
      this.loading = false;
      this.onChange("IDLE");
    }
  }

  private scheduleShow(): void {
    if (this.loading || this.showTimer !== undefined) {return;}
    if (this.thresholdMs <= 0) {
      this.loading = true;
      this.onChange("LOADING");
      return;
    }
    this.showTimer = setTimeout(() => {
      this.showTimer = undefined;
      if (!this.disposed && this.active > 0 && !this.loading) {
        this.loading = true;
        this.onChange("LOADING");
      }
    }, this.thresholdMs);
  }

  private scheduleHide(): void {
    if (!this.loading || this.hideTimer !== undefined) {return;}
    if (this.hideDelayMs <= 0) {
      this.loading = false;
      this.onChange("IDLE");
      return;
    }
    this.hideTimer = setTimeout(() => {
      this.hideTimer = undefined;
      if (!this.disposed && this.active === 0 && this.loading) {
        this.loading = false;
        this.onChange("IDLE");
      }
    }, this.hideDelayMs);
  }

  private clearShowTimer(): void {
    if (this.showTimer !== undefined) {
      clearTimeout(this.showTimer);
      this.showTimer = undefined;
    }
  }

  private clearHideTimer(): void {
    if (this.hideTimer !== undefined) {
      clearTimeout(this.hideTimer);
      this.hideTimer = undefined;
    }
  }
}

/**
 * Observes Worker-side synchronous channel buffers (`control[0] === State.REQUESTED`) and holds a
 * SlowLoadTracker lease while any open synchronous channel is blocked on a foreground read.
 *
 * Asynchronous prefetch channels (`createAsyncChannelGroup`) are intentionally excluded so
 * background speculative reads never trigger the foreground loading notice.
 */
export class SyncChannelLoadMonitor {
  private readonly controls = new Map<string, Int32Array>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private leave: (() => void) | undefined;
  private idlePolls = 0;
  private disposed = false;

  constructor(
    private readonly tracker: SlowLoadTracker,
    private readonly pollIntervalMs = SYNC_LOAD_POLL_INTERVAL_MS,
    private readonly idleGracePolls = SYNC_LOAD_IDLE_GRACE_POLLS,
  ) {}

  get trackedCount(): number {
    return this.controls.size;
  }

  track(channelId: string, buffer: SharedArrayBuffer): void {
    if (this.disposed) {return;}
    this.controls.set(channelId, new Int32Array(buffer, 0, 16));
    if (this.timer === undefined) {
      this.timer = setInterval(() => this.poll(false), this.pollIntervalMs);
      (this.timer as {unref?: () => void}).unref?.();
    }
    this.poll(false);
  }

  poll(immediateRelease = false): void {
    if (this.disposed) {return;}
    let anyRequested = false;
    for (const [id, control] of this.controls) {
      const state = Atomics.load(control, 0);
      if (Atomics.load(control, 6) !== 0 || state === State.CLOSED) {
        this.controls.delete(id);
        continue;
      }
      if (state === State.REQUESTED) {
        anyRequested = true;
      }
    }
    if (anyRequested) {
      this.idlePolls = 0;
      this.leave ??= this.tracker.enter();
    } else if (this.leave) {
      this.idlePolls += 1;
      if (immediateRelease || this.controls.size === 0 || this.idlePolls >= this.idleGracePolls) {
        this.release();
      }
    }
    if (this.controls.size === 0) {
      this.stopTimer();
    }
  }

  dispose(): void {
    if (this.disposed) {return;}
    this.disposed = true;
    this.controls.clear();
    this.stopTimer();
    this.release();
  }

  private release(): void {
    const leave = this.leave;
    this.leave = undefined;
    this.idlePolls = 0;
    leave?.();
  }

  private stopTimer(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
