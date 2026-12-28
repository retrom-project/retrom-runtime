import {afterEach, describe, expect, it, vi} from "vitest";
import {createRenpyStartupWatchdog} from "./startup-watchdog.js";

afterEach(() => {vi.useRealTimers();});

describe("createRenpyStartupWatchdog", () => {
  it("fires timeout after idleTimeoutMs when no transfers are active", async () => {
    vi.useFakeTimers();
    const onTimeout = vi.fn();
    createRenpyStartupWatchdog(globalThis as unknown as Window, 90_000, onTimeout);

    await vi.advanceTimersByTimeAsync(89_999);
    expect(onTimeout).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(onTimeout).toHaveBeenCalledOnce();
  });

  it("pauses during slow-network transfers and renews idle budget after each transfer finishes", async () => {
    vi.useFakeTimers();
    const onTimeout = vi.fn();
    const watchdog = createRenpyStartupWatchdog(globalThis as unknown as Window, 90_000, onTimeout);

    // 40s of init CPU before first slow fetch
    await vi.advanceTimersByTimeAsync(40_000);
    watchdog.enterTransfer();
    // 180s downloading game assets over a slow network must not trigger startup timeout
    await vi.advanceTimersByTimeAsync(180_000);
    expect(onTimeout).not.toHaveBeenCalled();

    // Transfer finishes -> fresh 90s idle init budget starts
    watchdog.leaveTransfer();
    await vi.advanceTimersByTimeAsync(89_999);
    expect(onTimeout).not.toHaveBeenCalled();

    // Overlapping transfers keep timer paused until the last one completes
    watchdog.enterTransfer();
    watchdog.enterTransfer();
    await vi.advanceTimersByTimeAsync(60_000);
    watchdog.leaveTransfer();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(onTimeout).not.toHaveBeenCalled();

    watchdog.leaveTransfer();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(onTimeout).toHaveBeenCalledOnce();
  });

  it("cancels cleanly when stopped before timeout", async () => {
    vi.useFakeTimers();
    const onTimeout = vi.fn();
    const watchdog = createRenpyStartupWatchdog(globalThis as unknown as Window, 90_000, onTimeout);

    await vi.advanceTimersByTimeAsync(50_000);
    watchdog.stop();
    await vi.advanceTimersByTimeAsync(200_000);
    expect(onTimeout).not.toHaveBeenCalled();
  });
});
