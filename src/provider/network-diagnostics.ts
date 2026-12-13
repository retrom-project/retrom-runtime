import type {ContentDiagnostic} from "../content-io/session-diagnostics.js";
import type {RuntimeCacheBackendV1, RuntimeNetworkDiagnosticsSnapshotV1, RuntimeNetworkDiagnosticsV1} from "./module-api.js";

export type PreloadNetworkStats = Readonly<{
  networkBytes: number;
  cacheHitBytes: number;
  requests: number;
  retries: number;
}>;

export type ResourceTransferLike = Readonly<{
  name?: unknown;
  startTime?: unknown;
  transferSize?: unknown;
  encodedBodySize?: unknown;
  decodedBodySize?: unknown;
}>;

export type ResourceNetworkObserverOptions = Readonly<{
  includeNavigation?: boolean;
  minStartTime?: number;
  matchUrl?: (url: string) => boolean;
}>;

export interface ResourceNetworkObserver {
  read(): RuntimeNetworkDiagnosticsSnapshotV1;
  dispose(): void;
}

type WindowWithPerformanceObserver = Window & {
  PerformanceObserver?: typeof PerformanceObserver;
};

export const unavailableNetworkDiagnosticsSnapshot: RuntimeNetworkDiagnosticsSnapshotV1 = Object.freeze({
  observable: false,
  networkBytes: 0,
  cacheHitBytes: 0,
  requests: 0,
  inflight: 0,
  retries: 0,
  waiting: false,
  cacheBackend: null,
  memoryCacheBytes: null,
  cacheDegrades: 0,
});

function nonNegativeInteger(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function validIntegerField(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function validCacheBackend(value: unknown): value is RuntimeCacheBackendV1 | null {
  return value === null || value === "OPFS" || value === "CACHE_BLOCKS" || value === "MEMORY";
}

export function validNetworkDiagnosticsSnapshot(value: unknown): value is RuntimeNetworkDiagnosticsSnapshotV1 {
  if (!value || typeof value !== "object" || Array.isArray(value)) {return false;}
  const record = value as Record<string, unknown>;
  return typeof record.observable === "boolean" &&
    validIntegerField(record.networkBytes) &&
    validIntegerField(record.cacheHitBytes) &&
    validIntegerField(record.requests) &&
    validIntegerField(record.inflight) &&
    validIntegerField(record.retries) &&
    typeof record.waiting === "boolean" &&
    validCacheBackend(record.cacheBackend) &&
    (record.memoryCacheBytes === null || validIntegerField(record.memoryCacheBytes)) &&
    validIntegerField(record.cacheDegrades);
}

export function classifyResourceTransfer(entry: ResourceTransferLike): {
  counted: boolean;
  networkBytes: number;
  cacheHitBytes: number;
} {
  const url = typeof entry.name === "string" ? entry.name : "";
  if (!/^https?:\/\//iu.test(url)) {
    return {counted: false, networkBytes: 0, cacheHitBytes: 0};
  }
  const transferSize = nonNegativeInteger(entry.transferSize);
  const encodedBodySize = nonNegativeInteger(entry.encodedBodySize);
  const decodedBodySize = nonNegativeInteger(entry.decodedBodySize);
  if (transferSize === 0 && (encodedBodySize > 0 || decodedBodySize > 0)) {
    return {counted: true, networkBytes: 0, cacheHitBytes: encodedBodySize || decodedBodySize};
  }
  if (transferSize > 0 && encodedBodySize > 0 && transferSize < encodedBodySize) {
    return {counted: true, networkBytes: transferSize, cacheHitBytes: encodedBodySize};
  }
  return {counted: true, networkBytes: transferSize, cacheHitBytes: 0};
}

export function createResourceNetworkObserver(
  global: Window,
  options: ResourceNetworkObserverOptions = {},
): ResourceNetworkObserver {
  const perf = global.performance;
  const includeNavigation = options.includeNavigation === true;
  const minStartTime = options.minStartTime ?? -Infinity;
  const matchUrl = options.matchUrl;
  const canGetEntries = Boolean(perf && typeof perf.getEntriesByType === "function");
  const winWithObserver = global as WindowWithPerformanceObserver;
  const ObserverCtor = typeof winWithObserver.PerformanceObserver === "function" ? winWithObserver.PerformanceObserver : null;
  const observable = Boolean(canGetEntries || ObserverCtor);

  const seen = new WeakSet<PerformanceEntry>();
  let networkBytes = 0;
  let cacheHitBytes = 0;
  let requests = 0;
  let navigationRecorded = !includeNavigation;
  let resourceObserver: PerformanceObserver | null = null;
  let disposed = false;

  const consume = (entries: readonly PerformanceEntry[], markNavigation = false) => {
    for (const entry of entries) {
      if (seen.has(entry)) {continue;}
      seen.add(entry);
      if (markNavigation) {navigationRecorded = true;}
      if (typeof entry.startTime === "number" && entry.startTime < minStartTime) {continue;}
      if (matchUrl && !matchUrl(entry.name)) {continue;}
      const result = classifyResourceTransfer(entry as unknown as ResourceTransferLike);
      if (!result.counted) {continue;}
      networkBytes += result.networkBytes;
      cacheHitBytes += result.cacheHitBytes;
      requests += 1;
    }
  };

  const scanEntries = (type: "navigation" | "resource") => {
    if (!canGetEntries || !perf) {return;}
    try {
      consume(perf.getEntriesByType(type), type === "navigation");
    } catch { /* Ignore unsupported entry types in restricted environments. */ }
  };

  if (includeNavigation) {scanEntries("navigation");}
  if (ObserverCtor) {
    try {
      const observer = new ObserverCtor((list: PerformanceObserverEntryList) => {
        if (!disposed) {consume(list.getEntries());}
      });
      observer.observe({type: "resource", buffered: true});
      resourceObserver = observer;
    } catch {
      resourceObserver = null;
      scanEntries("resource");
    }
  } else {
    scanEntries("resource");
  }

  return {
    read(): RuntimeNetworkDiagnosticsSnapshotV1 {
      if (!observable) {return {...unavailableNetworkDiagnosticsSnapshot};}
      if (!disposed) {
        if (includeNavigation && !navigationRecorded) {scanEntries("navigation");}
        if (!resourceObserver) {scanEntries("resource");}
      }
      return {
        observable: true,
        networkBytes,
        cacheHitBytes,
        requests,
        inflight: 0,
        retries: 0,
        waiting: false,
        cacheBackend: null,
        memoryCacheBytes: null,
        cacheDegrades: 0,
      };
    },
    dispose() {
      if (disposed) {return;}
      disposed = true;
      try {resourceObserver?.disconnect();} catch { /* Keep teardown resilient. */ }
      resourceObserver = null;
    },
  };
}

export function combineNetworkSnapshots(
  base: RuntimeNetworkDiagnosticsSnapshotV1,
  extra: RuntimeNetworkDiagnosticsSnapshotV1 | null,
): RuntimeNetworkDiagnosticsSnapshotV1 {
  if (!extra || !extra.observable) {return base;}
  if (!base.observable) {return extra;}
  return {
    observable: true,
    networkBytes: base.networkBytes + extra.networkBytes,
    cacheHitBytes: base.cacheHitBytes + extra.cacheHitBytes,
    requests: base.requests + extra.requests,
    inflight: base.inflight + extra.inflight,
    retries: base.retries + extra.retries,
    waiting: base.waiting || extra.waiting,
    cacheBackend: base.cacheBackend ?? extra.cacheBackend,
    memoryCacheBytes: combineNullableBytes(base.memoryCacheBytes, extra.memoryCacheBytes),
    cacheDegrades: base.cacheDegrades + extra.cacheDegrades,
  };
}

function combineNullableBytes(a: number | null, b: number | null): number | null {
  if (a === null) {return b;}
  if (b === null) {return a;}
  return a + b;
}

/**
 * Owns provider-level network accounting across preload, Content I/O, optional same-origin runtime
 * frames, and optional isolated bridge delegates. Session totals persist across debug open/close.
 */
export class RuntimeNetworkDiagnosticsController {
  private preload: PreloadNetworkStats = {networkBytes: 0, cacheHitBytes: 0, requests: 0, retries: 0};
  private content = {networkBytes: 0, cacheHitBytes: 0, requests: 0, inflight: 0, retries: 0, memoryCacheBytes: 0, cacheDegrades: 0};
  private hasPreload = false;
  private hasContent = false;
  private waiting = false;
  private windowObserver: ResourceNetworkObserver | null = null;
  private activeDelegate: RuntimeNetworkDiagnosticsV1 | null = null;
  private disposed = false;

  constructor(private readonly readCacheBackend: () => RuntimeCacheBackendV1 | null = () => null) {}

  observeWindow(win: Window | null | undefined) {
    if (this.disposed || !win || (win as unknown) === globalThis) {return;}
    this.windowObserver?.dispose();
    this.windowObserver = createResourceNetworkObserver(win, {includeNavigation: false});
  }

  recordPreloadStats(stats: PreloadNetworkStats) {
    if (this.disposed) {return;}
    this.hasPreload = true;
    this.preload = {
      networkBytes: Math.max(this.preload.networkBytes, nonNegativeInteger(stats.networkBytes)),
      cacheHitBytes: Math.max(this.preload.cacheHitBytes, nonNegativeInteger(stats.cacheHitBytes)),
      requests: Math.max(this.preload.requests, nonNegativeInteger(stats.requests)),
      retries: Math.max(this.preload.retries, nonNegativeInteger(stats.retries)),
    };
  }

  recordContentDiagnostic(diagnostic: ContentDiagnostic) {
    if (this.disposed) {return;}
    const counts = diagnostic.counts;
    this.hasContent = true;
    this.content = {
      networkBytes: Math.max(this.content.networkBytes, nonNegativeInteger(counts.networkBytes)),
      cacheHitBytes: Math.max(
        this.content.cacheHitBytes,
        nonNegativeInteger(counts.memoryHitBytes) + nonNegativeInteger(counts.persistentHitBytes),
      ),
      requests: Math.max(
        this.content.requests,
        nonNegativeInteger(counts.rangeRequests) + nonNegativeInteger(counts.wholeRequests) + nonNegativeInteger(counts.headRequests),
      ),
      inflight: nonNegativeInteger(counts.inflight),
      retries: Math.max(this.content.retries, nonNegativeInteger(counts.retries)),
      memoryCacheBytes: nonNegativeInteger(counts.cacheBytesL1) + nonNegativeInteger(counts.cacheBytesL2),
      cacheDegrades: Math.max(this.content.cacheDegrades, nonNegativeInteger(counts.cacheDegrades)),
    };
  }

  setNetworkWaiting(waiting: boolean) {
    this.waiting = waiting;
  }

  private readBase(): RuntimeNetworkDiagnosticsSnapshotV1 {
    const windowSnapshot = this.windowObserver?.read() ?? null;
    const cacheBackend = this.readCacheBackend();
    const providerObservable = this.hasPreload || this.hasContent || cacheBackend !== null;
    const providerSnapshot: RuntimeNetworkDiagnosticsSnapshotV1 = providerObservable
      ? {
          observable: true,
          networkBytes: this.preload.networkBytes + this.content.networkBytes,
          cacheHitBytes: this.preload.cacheHitBytes + this.content.cacheHitBytes,
          requests: this.preload.requests + this.content.requests,
          inflight: this.content.inflight,
          retries: this.preload.retries + this.content.retries,
          waiting: this.waiting,
          cacheBackend,
          memoryCacheBytes: this.hasContent ? this.content.memoryCacheBytes : null,
          cacheDegrades: this.content.cacheDegrades,
        }
      : {...unavailableNetworkDiagnosticsSnapshot, waiting: this.waiting};
    return combineNetworkSnapshots(providerSnapshot, windowSnapshot);
  }

  start(delegateFactory?: () => RuntimeNetworkDiagnosticsV1): RuntimeNetworkDiagnosticsV1 {
    this.stopActiveDelegate();
    const delegate = delegateFactory?.() ?? null;
    this.activeDelegate = delegate;
    let stopped = false;
    return {
      read: () => {
        if (this.disposed || stopped) {return {...unavailableNetworkDiagnosticsSnapshot};}
        const base = this.readBase();
        if (!delegate) {return base;}
        try {
          return combineNetworkSnapshots(base, delegate.read());
        } catch {
          return base;
        }
      },
      stop: () => {
        if (stopped) {return;}
        stopped = true;
        if (this.activeDelegate === delegate) {
          this.stopActiveDelegate();
        }
      },
    };
  }

  dispose() {
    if (this.disposed) {return;}
    this.disposed = true;
    this.stopActiveDelegate();
    this.windowObserver?.dispose();
    this.windowObserver = null;
  }

  private stopActiveDelegate() {
    const delegate = this.activeDelegate;
    this.activeDelegate = null;
    try {delegate?.stop();} catch { /* Keep teardown resilient. */ }
  }
}
