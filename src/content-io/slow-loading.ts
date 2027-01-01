export type ContentLoadingState = "LOADING" | "IDLE";

/** Foreground on-demand reads shorter than this stay silent so fast cache/LAN hits never flash UI. */
export const SLOW_LOAD_THRESHOLD_MS = 400;
/** Brief hide debounce avoids flicker across sequential cold reads within the same scene transition. */
export const SLOW_LOAD_HIDE_DELAY_MS = 120;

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
