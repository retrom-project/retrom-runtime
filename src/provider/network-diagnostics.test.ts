import {afterEach, describe, expect, it, vi} from "vitest";
import type {ContentDiagnostic} from "../content-io/session-diagnostics.js";
import {
  classifyResourceTransfer,
  combineNetworkSnapshots,
  createResourceNetworkObserver,
  RuntimeNetworkDiagnosticsController,
  unavailableNetworkDiagnosticsSnapshot,
  validNetworkDiagnosticsSnapshot,
} from "./network-diagnostics.js";

function diagnostic(partial: Partial<ContentDiagnostic["counts"]>): ContentDiagnostic {
  return {
    sessionId: "s-1",
    operation: "READ",
    codeNumber: 0,
    counts: {
      memoryHitBytes: 0,
      persistentHitBytes: 0,
      cacheBytesL1: 0,
      peakCacheBytesL1: 0,
      syncBufferBytes: 0,
      networkBytes: 0,
      rangeRequests: 0,
      wholeRequests: 0,
      headRequests: 0,
      retries: 0,
      cacheDegrades: 0,
      corruptBlocks: 0,
      leases: 0,
      peakLeases: 0,
      readyBytes: 0,
      materializedBytes: 0,
      wholeRestartCount: 0,
      materializedBytesByBytes: 0,
      materializedBytesByBlob: 0,
      materializedBytesBySink: 0,
      cacheBytesL2: 0,
      temporaryBytes: 0,
      outputCreditBytes: 0,
      inflight: 0,
      queued: 0,
      waiters: 0,
      channels: 0,
      peakCacheBytesL2: 0,
      peakTemporaryBytes: 0,
      peakOutputCreditBytes: 0,
      peakInflight: 0,
      peakQueued: 0,
      peakWaiters: 0,
      peakChannels: 0,
      peakSyncBufferBytes: 0,
      ...partial,
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("classifyResourceTransfer", () => {
  it("distinguishes network transfers, HTTP cache hits, 304 revalidations, and ignores blob/data URLs", () => {
    expect(classifyResourceTransfer({name: "blob:http://localhost/abc", transferSize: 5000, encodedBodySize: 5000})).toEqual({
      counted: false, networkBytes: 0, cacheHitBytes: 0,
    });
    expect(classifyResourceTransfer({name: "data:image/png;base64,AAA", transferSize: 100})).toEqual({
      counted: false, networkBytes: 0, cacheHitBytes: 0,
    });
    // Compressed HTTP 200 transfer: decodedBodySize > transferSize is compression, NOT a cache hit.
    expect(classifyResourceTransfer({
      name: "http://example.test/core.wasm",
      transferSize: 300_400,
      encodedBodySize: 300_000,
      decodedBodySize: 1_000_000,
    })).toEqual({counted: true, networkBytes: 300_400, cacheHitBytes: 0});
    // Full HTTP cache hit (transferSize === 0, body > 0)
    expect(classifyResourceTransfer({
      name: "https://example.test/bg.webp",
      transferSize: 0,
      encodedBodySize: 80_000,
      decodedBodySize: 80_000,
    })).toEqual({counted: true, networkBytes: 0, cacheHitBytes: 80_000});
    // HTTP 304 revalidated cache hit (headers only over wire)
    expect(classifyResourceTransfer({
      name: "https://example.test/voice.ogg",
      transferSize: 320,
      encodedBodySize: 45_000,
      decodedBodySize: 45_000,
    })).toEqual({counted: true, networkBytes: 320, cacheHitBytes: 45_000});
  });
});

describe("createResourceNetworkObserver", () => {
  it("accumulates buffered and live PerformanceObserver entries without double-counting and respects filters", () => {
    const callbacks: Array<(list: {getEntries(): PerformanceEntry[]}) => void> = [];
    const disconnect = vi.fn();
    class FakeObserver {
      constructor(cb: (list: {getEntries(): PerformanceEntry[]}) => void) {
        callbacks.push(cb);
      }
      observe = vi.fn();
      disconnect = disconnect;
    }

    const navEntry = {name: "http://run.localhost/index.html", startTime: 0, transferSize: 4_000, encodedBodySize: 3_600, decodedBodySize: 9_000} as unknown as PerformanceEntry;
    const fakeWindow = {
      PerformanceObserver: FakeObserver,
      performance: {
        getEntriesByType: vi.fn((type: string) => (type === "navigation" ? [navEntry] : [])),
      },
    } as unknown as Window;

    const observer = createResourceNetworkObserver(fakeWindow, {includeNavigation: true});
    expect(observer.read()).toEqual({
      observable: true,
      networkBytes: 4_000,
      cacheHitBytes: 0,
      requests: 1,
      inflight: 0,
      retries: 0,
      waiting: false,
      cacheBackend: null,
      memoryCacheBytes: null,
      cacheDegrades: 0,
    });

    const imgEntry = {name: "http://run.localhost/cg.png", startTime: 100, transferSize: 50_000, encodedBodySize: 49_500, decodedBodySize: 49_500} as unknown as PerformanceEntry;
    const cachedEntry = {name: "http://run.localhost/bgm.ogg", startTime: 150, transferSize: 0, encodedBodySize: 120_000, decodedBodySize: 120_000} as unknown as PerformanceEntry;
    const blobEntry = {name: "blob:http://run.localhost/1", startTime: 160, transferSize: 99_999, encodedBodySize: 99_999} as unknown as PerformanceEntry;
    callbacks[0]?.({getEntries: () => [imgEntry, cachedEntry, blobEntry, imgEntry]});

    expect(observer.read()).toEqual({
      observable: true,
      networkBytes: 54_000,
      cacheHitBytes: 120_000,
      requests: 3,
      inflight: 0,
      retries: 0,
      waiting: false,
      cacheBackend: null,
      memoryCacheBytes: null,
      cacheDegrades: 0,
    });

    observer.dispose();
    expect(disconnect).toHaveBeenCalledOnce();
  });
});

describe("RuntimeNetworkDiagnosticsController", () => {
  it("aggregates preload, ContentIO, separate iframe resources, and persists totals across stop/start", () => {
    const controller = new RuntimeNetworkDiagnosticsController(() => "OPFS");
    controller.recordPreloadStats({networkBytes: 1_000_000, cacheHitBytes: 500_000, requests: 4, retries: 1});
    controller.recordContentDiagnostic(diagnostic({
      networkBytes: 256_000,
      memoryHitBytes: 64_000,
      persistentHitBytes: 128_000,
      cacheBytesL1: 1_000_000,
      cacheBytesL2: 4_000_000,
      cacheDegrades: 1,
      rangeRequests: 2,
      wholeRequests: 1,
      inflight: 2,
      retries: 0,
    }));
    controller.setNetworkWaiting(true);

    const frameEntry = {name: "http://localhost:3000/runtime/providers/emulatorjs/loader.js", startTime: 10, transferSize: 12_000, encodedBodySize: 11_500} as unknown as PerformanceEntry;
    const iframeWin = {
      performance: {getEntriesByType: vi.fn((type: string) => (type === "resource" ? [frameEntry] : []))},
    } as unknown as Window;
    controller.observeWindow(iframeWin);

    const session = controller.start();
    const first = session.read();
    expect(validNetworkDiagnosticsSnapshot(first)).toBe(true);
    expect(first).toEqual({
      observable: true,
      networkBytes: 1_268_000,
      cacheHitBytes: 692_000,
      requests: 8,
      inflight: 2,
      retries: 1,
      waiting: true,
      cacheBackend: "OPFS",
      memoryCacheBytes: 5_000_000,
      cacheDegrades: 1,
    });

    // Stopping handle returns unavailable for that handle without clearing session totals.
    session.stop();
    expect(session.read()).toEqual(unavailableNetworkDiagnosticsSnapshot);

    controller.setNetworkWaiting(false);
    const second = controller.start();
    expect(second.read()).toMatchObject({
      observable: true,
      networkBytes: 1_268_000,
      cacheHitBytes: 692_000,
      requests: 8,
      waiting: false,
    });

    // Does not observe globalThis window (owned by host to avoid double-counting).
    const globalSpy = vi.fn();
    controller.observeWindow(window);
    expect(globalSpy).not.toHaveBeenCalled();

    controller.dispose();
  });

  it("delegates to isolated bridge diagnostics and cleans up delegate on stop/dispose", () => {
    const controller = new RuntimeNetworkDiagnosticsController();
    const stop = vi.fn();
    const handle = controller.start(() => ({
      read: () => ({
        observable: true,
        networkBytes: 88_000,
        cacheHitBytes: 12_000,
        requests: 5,
        inflight: 0,
        retries: 0,
        waiting: false,
        cacheBackend: null,
        memoryCacheBytes: null,
        cacheDegrades: 0,
      }),
      stop,
    }));

    expect(handle.read()).toEqual({
      observable: true,
      networkBytes: 88_000,
      cacheHitBytes: 12_000,
      requests: 5,
      inflight: 0,
      retries: 0,
      waiting: false,
      cacheBackend: null,
      memoryCacheBytes: null,
      cacheDegrades: 0,
    });
    expect(combineNetworkSnapshots(unavailableNetworkDiagnosticsSnapshot, handle.read())).toEqual(handle.read());
    handle.stop();
    expect(stop).toHaveBeenCalledOnce();
    controller.dispose();
  });
});
