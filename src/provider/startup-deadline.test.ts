import {afterEach, expect, it, vi} from "vitest";
import {StartupDeadline} from "./startup-deadline.js";
import {StartupActivity} from "./startup-watchdog.js";
import {observeStartupNetwork} from "./startup-network.js";
import {installCoreAssetFetch} from "./core-asset-fetch.js";
import {StartupTasks} from "./startup.js";
import type {PreparationProgress} from "../content-io/progress.js";
import {contentSessionFixture} from "../../tests/content-session-fixture.js";

afterEach(() => {vi.useRealTimers(); vi.restoreAllMocks();});

it("allows increasing bytes indefinitely but keeps every stalled request bounded", async () => {
  vi.useFakeTimers();
  const fail = vi.fn(), deadline = new StartupDeadline(window, new AbortController().signal, fail, 30_000);
  deadline.initialize(); const active = deadline.transfer(), stalled = deadline.transfer();
  await vi.advanceTimersByTimeAsync(20_000); active.progress(10);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(fail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({code: "PLAYER_RESOURCE_IDLE_TIMEOUT"}));
  stalled.complete(); expect(vi.getTimerCount()).toBe(0);
});

it("does not extend the idle limit for repeated or decreasing counters", async () => {
  vi.useFakeTimers();
  const fail = vi.fn(), deadline = new StartupDeadline(window, new AbortController().signal, fail, 30_000);
  const transfer = deadline.transfer(); transfer.progress(10);
  await vi.advanceTimersByTimeAsync(20_000); transfer.progress(10); transfer.progress(9);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(fail).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
});

it("starts a fresh initialization limit only after all transfers finish", async () => {
  vi.useFakeTimers();
  const fail = vi.fn(), deadline = new StartupDeadline(window, new AbortController().signal, fail, 120_000);
  deadline.initialize(); const transfer = deadline.transfer();
  for (let index = 1; index <= 8; index++) {await vi.advanceTimersByTimeAsync(20_000); transfer.progress(index);}
  expect(fail).not.toHaveBeenCalled(); transfer.complete();
  await vi.advanceTimersByTimeAsync(119_999); expect(fail).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(fail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({code: "PLAYER_CORE_INITIALIZATION_TIMEOUT"}));
});

it("clears both stages and aborts pending requests on cancellation", async () => {
  vi.useFakeTimers();
  const signal = new AbortController(), fail = vi.fn();
  const deadline = new StartupDeadline(window, signal.signal, fail, 30_000);
  vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(() => {});
  const cleanup = observeStartupNetwork(window, deadline);
  const xhr = new XMLHttpRequest(), abort = vi.spyOn(xhr, "abort"); xhr.open("GET", "/core"); xhr.send();
  signal.abort(); cleanup(true); await vi.advanceTimersByTimeAsync(60_000);
  expect(abort).toHaveBeenCalledOnce(); expect(fail).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
});

it("observes unknown-length fetch streams without losing response identity", async () => {
  vi.useFakeTimers();
  const fail = vi.fn(), deadline = new StartupDeadline(window, new AbortController().signal, fail, 30_000);
  let push: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({start(controller) {push = controller;}});
  const response = new Response(body); Object.defineProperty(response, "url", {value: "https://runtime.test/core.wasm"});
  vi.spyOn(window, "fetch").mockResolvedValue(response);
  const cleanup = observeStartupNetwork(window, deadline);
  const observed = await window.fetch("https://runtime.test/core.wasm");
  const bytes = observed.arrayBuffer();
  for (let index = 0; index < 4; index++) {
    await vi.advanceTimersByTimeAsync(20_000); push?.enqueue(new Uint8Array([index])); await vi.advanceTimersByTimeAsync(0);
  }
  expect(fail).not.toHaveBeenCalled(); expect(observed.url).toBe(response.url);
  push?.close(); expect(new Uint8Array(await bytes)).toEqual(new Uint8Array([0, 1, 2, 3]));
  deadline.stop(); cleanup(false); expect(vi.getTimerCount()).toBe(0);
});

it("preserves an optional HTTP failure for the upstream loader's fallback", async () => {
  const fail = vi.fn(), deadline = new StartupDeadline(window, new AbortController().signal, fail, 30_000);
  const response = new Response("missing optional locale", {status: 404});
  vi.spyOn(window, "fetch").mockResolvedValue(response);
  const cleanup = observeStartupNetwork(window, deadline);
  expect(await window.fetch("/locales/optional.json")).toBe(response);
  expect(fail).not.toHaveBeenCalled(); deadline.stop(); cleanup(false);
});

it.each(["br", "gzip"])("reports indeterminate decoded bytes instead of compressed wire Content-Length for %s responses", async encoding => {
  const fail = vi.fn(), emit = vi.fn(), signal = new AbortController().signal;
  const deadline = new StartupDeadline(window, signal, fail, 30_000);
  const tasks = new StartupTasks(emit, signal);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(64));
      controller.enqueue(new Uint8Array(64));
      controller.close();
    },
  });
  const response = new Response(body, {headers: {"Content-Encoding": encoding, "Content-Length": "40"}});
  Object.defineProperty(response, "url", {value: "https://runtime.test/core.wasm"});
  vi.spyOn(window, "fetch").mockResolvedValue(response);
  const cleanup = observeStartupNetwork(window, deadline, tasks);
  const observed = await window.fetch("https://runtime.test/core.wasm");
  expect((await observed.arrayBuffer()).byteLength).toBe(128);
  const progressEvents = emit.mock.calls.map(([event]) => event.task.progress);
  expect(progressEvents).toEqual([
    null,
    {loadedBytes: 64, totalBytes: null},
    {loadedBytes: 128, totalBytes: null},
    {loadedBytes: 128, totalBytes: null},
  ]);
  expect(fail).not.toHaveBeenCalled();
  deadline.stop(); cleanup(false);
});

it("forwards loadCoreAsset byte progress through installCoreAssetFetch to prevent 30s false idle timeouts", async () => {
  vi.useFakeTimers();
  const owner = contentSessionFixture(location.origin);
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const win = frame.contentWindow!;
  const payload = new Uint8Array([0, 97, 115, 109, 1, 2, 3, 4]);
  let resolveMaterialize!: (bytes: Uint8Array) => void;
  let reportProgress: ((progress: PreparationProgress) => void) | undefined;
  const openSpy = vi.spyOn(owner.session, "open").mockResolvedValue({
    id: "core-1", abi: "content-io-v1", sizeBytes: payload.byteLength,
    tryReadInto: () => null, readInto: async () => 0, stream: async function* () {}, close: async () => {},
  });
  const materializeSpy = vi.spyOn(owner.session, "materialize").mockImplementation((_id, _req, _sig, report) => {
    reportProgress = report;
    return new Promise(resolve => {
      resolveMaterialize = bytes => resolve({
        kind: "BYTES",
        bytes,
        receipt: {objectKey: "k", storageGeneration: "g", sizeBytes: bytes.byteLength, localSha256: "a".repeat(64), assurance: "EXPECTED_SHA256", pinnedEtag: null},
      });
    });
  });
  const stopCoreFetch = installCoreAssetFetch(win, {
    contentSession: owner.session,
    assetIndex: {"assets/easyrpg/easyrpg-player.wasm": {sizeBytes: payload.byteLength, sha256: "a".repeat(64)}},
  }, "/provider/");
  const fail = vi.fn(), emit = vi.fn(), signal = new AbortController().signal;
  const deadline = new StartupDeadline(win, signal, fail, 30_000);
  const tasks = new StartupTasks(emit, signal);
  const cleanupNetwork = observeStartupNetwork(win, deadline, tasks);
  try {
    const fetching = win.fetch("/provider/assets/easyrpg/easyrpg-player.wasm");
    await vi.waitFor(() => expect(reportProgress).toBeDefined());
    for (let step = 1; step <= 3; step++) {
      await vi.advanceTimersByTimeAsync(20_000);
      reportProgress!({readyBytes: step * 2, totalBytes: payload.byteLength, networkBytes: step * 2, attempt: 1, committed: false});
    }
    expect(fail).not.toHaveBeenCalled();
    resolveMaterialize(payload);
    const response = await fetching;
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(payload);
    expect(fail).not.toHaveBeenCalled();
    expect(emit.mock.calls.some(([event]) => event.task.progress?.loadedBytes === 6 && event.task.progress?.totalBytes === 8)).toBe(true);
    expect(openSpy).toHaveBeenCalledOnce();
    expect(materializeSpy).toHaveBeenCalledOnce();
  } finally {
    deadline.stop(); cleanupNetwork(false); stopCoreFetch(); frame.remove(); await owner.close();
  }
});

it("pauses both transfer and initialization timers while networkWaiting is active", async () => {
  vi.useFakeTimers();
  const fail = vi.fn(), deadline = new StartupDeadline(window, new AbortController().signal, fail, 30_000);
  const transfer = deadline.transfer();
  await vi.advanceTimersByTimeAsync(20_000);
  deadline.setNetworkWaiting(true);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(fail).not.toHaveBeenCalled();
  deadline.setNetworkWaiting(false);
  await vi.advanceTimersByTimeAsync(29_999);
  expect(fail).not.toHaveBeenCalled();
  transfer.complete();
  deadline.initialize();
  deadline.setNetworkWaiting(true);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(fail).not.toHaveBeenCalled();
  deadline.setNetworkWaiting(false);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(fail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({code: "PLAYER_CORE_INITIALIZATION_TIMEOUT"}));
});

it("resets idle deadline when observed StartupActivity reports byte progress and still fails when stalled", async () => {
  vi.useFakeTimers();
  const fail = vi.fn(), deadline = new StartupDeadline(window, new AbortController().signal, fail, 30_000);
  const activity = new StartupActivity();
  const unsubscribe = deadline.observeActivity(activity);
  try {
    for (let step = 0; step < 3; step++) {
      await vi.advanceTimersByTimeAsync(20_000);
      activity.touch();
    }
    expect(fail).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(fail).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({code: "PLAYER_RESOURCE_IDLE_TIMEOUT"}));
  } finally {
    unsubscribe();
    deadline.stop();
  }
});
