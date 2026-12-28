export type StartupTimerHost = Pick<Window, "setTimeout" | "clearTimeout">;

export type RenpyStartupWatchdog = {
  enterTransfer(): void;
  leaveTransfer(): void;
  stop(): void;
};

/**
 * Guards Ren'Py startup against hung initialization while pausing the countdown
 * whenever asynchronous game-content range transfers are actively in flight.
 * This keeps slow-network downloads from falsely tripping RENPY_STARTUP_TIMEOUT
 * while preserving the exact idle bound when Python hangs without network I/O.
 */
export function createRenpyStartupWatchdog(
  host: StartupTimerHost,
  idleTimeoutMs: number,
  onTimeout: () => void,
): RenpyStartupWatchdog {
  let stopped = false;
  let activeTransfers = 0;
  let timer: number | null = null;

  const clear = () => {
    if (timer !== null) {
      host.clearTimeout(timer);
      timer = null;
    }
  };

  const arm = () => {
    clear();
    if (stopped || activeTransfers > 0) {return;}
    timer = host.setTimeout(() => {
      timer = null;
      if (!stopped && activeTransfers === 0) {
        stopped = true;
        onTimeout();
      }
    }, idleTimeoutMs);
  };

  arm();

  return {
    enterTransfer() {
      if (stopped) {return;}
      activeTransfers += 1;
      clear();
    },
    leaveTransfer() {
      if (stopped) {return;}
      activeTransfers = Math.max(0, activeTransfers - 1);
      if (activeTransfers === 0) {
        arm();
      }
    },
    stop() {
      stopped = true;
      activeTransfers = 0;
      clear();
    },
  };
}
