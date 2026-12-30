import {MessageChannel} from "node:worker_threads";
import {afterEach, expect, it, vi} from "vitest";
import {adapterFixture} from "../../tests/provider-adapter-fixture.js";
import {rpgMvEnvelope} from "../../tests/provider-fixtures.js";
import {eagerPolicy, rangePolicy} from "../provider/content-policies.js";
import {createVnTranslationDocument, shortOriginalHash} from "../translation/schema.js";
import {encodeRetromTextHookBinary} from "../translation/text-hook.js";
import type {ContentSourceV1} from "../../contracts/content-io/v1/content-io.js";
import {NativeContentFiles} from "./content-files.js";
import {mountWithNativeContent} from "./content-bridge.js";
import type {NativeContentActivity} from "./startup-timeout.js";
import {StartupActivity} from "../provider/startup-watchdog.js";

afterEach(() => {document.body.replaceChildren(); vi.restoreAllMocks();});
async function fixture() {
  const frame = document.createElement("iframe"); document.body.append(frame);
  vi.spyOn(NativeContentFiles.prototype, "load").mockResolvedValue();
  const request = vi.spyOn(NativeContentFiles.prototype, "request").mockResolvedValue({status: 200, bytes: new Uint8Array([1, 2])});
  const close = vi.spyOn(NativeContentFiles.prototype, "close").mockResolvedValue();
  const controller = new AbortController(), adapter = adapterFixture();
  let loading: NativeContentActivity | undefined;
  const mounted = await mountWithNativeContent(rpgMvEnvelope(), frame, {
    open: vi.fn(), materialize: vi.fn(), closeFile: vi.fn(), preloaded: true,
    inputPolicy: () => rangePolicy("ASYNC", 1024),
  }, async activity => {loading = activity; return adapter;}, controller.signal);
  return {frame, request, close, mounted, adapter, controller, loading: loading!};
}
it("accepts only the exact frame and origin, bounds access to the file service, and closes on exit", async () => {
  const {frame, request, close, mounted, adapter} = await fixture();
  const pair = new MessageChannel(), replies: unknown[] = [];
  pair.port2.on("message", reply => replies.push(reply));
  const send = (source: Window | null, origin: string) => window.dispatchEvent(new MessageEvent("message", {
    source, origin, data: {type: "RETROM_WEB_CONTENT_CONNECT", v: 1}, ports: [pair.port1 as unknown as MessagePort],
  }));
  send(window, "https://runtime.test"); send(frame.contentWindow, "https://other.test");
  pair.port2.postMessage({id: 1, type: "READ", path: "index.html", offset: 0, length: 2});
  await new Promise(resolve => setTimeout(resolve, 0)); expect(request).not.toHaveBeenCalled();
  send(frame.contentWindow, "https://runtime.test");
  await vi.waitFor(() => expect(replies).toContainEqual({type: "READY", preloaded: true}));
  await vi.waitFor(() => expect(replies).toContainEqual({id: 1, status: 200, bytes: new Uint8Array([1, 2])}));
  await mounted.exit(); expect(adapter.exit).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalledOnce();
  send(frame.contentWindow, "https://runtime.test");
  pair.port2.postMessage({id: 2, type: "STAT", path: "other-game"});
  await new Promise(resolve => setTimeout(resolve, 0)); expect(request).toHaveBeenCalledOnce();
  pair.port2.close();
});
it("aborting a mounted frame closes file readers and prevents later connections", async () => {
  const {controller, close} = await fixture(); controller.abort();
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
});
it("counts concurrent reads until the final response and does not count metadata requests", async () => {
  const {frame, request, mounted, loading} = await fixture();
  const changes: boolean[] = [], end = loading.subscribe(busy => changes.push(busy));
  const pending: Array<(value: Record<string, unknown>) => void> = [];
  request.mockImplementation(async value => {
    if ((value as {type: string}).type === "STAT") {return {status: 200};}
    return new Promise(resolve => pending.push(resolve));
  });
  const pair = new MessageChannel(); pair.port2.on("message", () => {});
  try {
    window.dispatchEvent(new MessageEvent("message", {source: frame.contentWindow, origin: "https://runtime.test",
      data: {type: "RETROM_WEB_CONTENT_CONNECT", v: 1}, ports: [pair.port1 as unknown as MessagePort]}));
    pair.port2.postMessage({id: 1, type: "STAT", path: "index.html"});
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    expect(changes).toEqual([false]);
    for (const id of [2, 3]) {pair.port2.postMessage({id, type: "READ", path: "index.html", offset: 0, length: 2});}
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    expect(changes).toEqual([false, true]);
    pending[0]({status: 200}); await new Promise(resolve => setTimeout(resolve, 0));
    expect(changes).toEqual([false, true]);
    pending[1]({status: 200});
    await vi.waitFor(() => expect(changes).toEqual([false, true, false]));
  } finally {end(); pair.port2.close(); await mounted.exit();}
});
it("admits at most four reads so queued plugin requests do not spend their Content I/O deadline", async () => {
  const {frame, request, mounted} = await fixture();
  const pending: Array<(value: Record<string, unknown>) => void> = [];
  request.mockImplementation(() => new Promise(resolve => pending.push(resolve)));
  const pair = new MessageChannel(), replies: unknown[] = [];
  pair.port2.on("message", reply => replies.push(reply));
  try {
    window.dispatchEvent(new MessageEvent("message", {source: frame.contentWindow, origin: "https://runtime.test",
      data: {type: "RETROM_WEB_CONTENT_CONNECT", v: 1}, ports: [pair.port1 as unknown as MessagePort]}));
    for (let id = 1; id <= 6; id++) {pair.port2.postMessage({id, type: "READ", admission: true, path: "index.html", offset: 0, length: 2});}
    await vi.waitFor(() => expect(pending.length).toBeGreaterThanOrEqual(4));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(pending).toHaveLength(4);
    expect(replies.filter(reply => (reply as {type?: string}).type === "READ_STARTED")).toHaveLength(4);
    pending[0]({status: 200, bytes: new Uint8Array(2)});
    await vi.waitFor(() => expect(pending).toHaveLength(5));
    await mounted.exit();
    for (const finish of pending) {finish({status: 200, bytes: new Uint8Array(2)});}
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(pending).toHaveLength(5);
  } finally {pair.port2.close(); await mounted.exit();}
});
it("reports cumulative data progress for an admitted read before returning its bytes", async () => {
  const {frame, request, mounted} = await fixture();
  let finish!: (value: Record<string, unknown>) => void;
  request.mockImplementation((_value, progress) => {
    progress?.(8192); progress?.(8192);
    return new Promise(resolve => {finish = resolve;});
  });
  const pair = new MessageChannel(), replies: unknown[] = [];
  pair.port2.on("message", reply => replies.push(reply));
  try {
    window.dispatchEvent(new MessageEvent("message", {source: frame.contentWindow, origin: "https://runtime.test",
      data: {type: "RETROM_WEB_CONTENT_CONNECT", v: 1}, ports: [pair.port1 as unknown as MessagePort]}));
    pair.port2.postMessage({id: 1, type: "READ", admission: true, path: "index.html", offset: 0, length: 2});
    await vi.waitFor(() => expect(replies).toContainEqual({id: 1, type: "READ_PROGRESS", networkBytes: 16384}));
    expect(replies).toContainEqual({id: 1, type: "READ_STARTED"});
    expect(replies).toContainEqual({id: 1, type: "READ_PROGRESS", networkBytes: 8192});
    expect(replies.some(reply => (reply as {status?: number}).status === 200)).toBe(false);
    finish({status: 200, bytes: new Uint8Array([1, 2])});
    await vi.waitFor(() => expect(replies).toContainEqual({id: 1, status: 200, bytes: new Uint8Array([1, 2])}));
  } finally {pair.port2.close(); await mounted.exit();}
});
it("fetches TyranoScript translations as CORE_ASSET so HTTP compression and OPFS cache apply", async () => {
  const frame = document.createElement("iframe"); document.body.append(frame);
  vi.spyOn(NativeContentFiles.prototype, "load").mockResolvedValue();
  const setTyrano = vi.spyOn(NativeContentFiles.prototype, "setTyranoTranslation").mockImplementation(() => {});
  vi.spyOn(NativeContentFiles.prototype, "close").mockResolvedValue();
  const doc = createVnTranslationDocument({
    engine: "tyranoscript",
    sourceDigest: "a".repeat(64),
    extractedAt: "2026-12-25T00:00:00Z",
    speakers: {あかね: "茜"},
    files: [{path: "data/scenario/s1.ks", entries: [{id: "L1:text", kind: "dialogue", original: "はい", translation: "是的", origHash: shortOriginalHash("はい")}]}],
  });
  const payload = new TextEncoder().encode(JSON.stringify(doc));
  const opened: ContentSourceV1[] = [];
  const base = rpgMvEnvelope();
  const envelope = {
    ...base,
    runtime: {...base.runtime, targetId: "tyranoscript"},
    resources: [
      ...base.resources,
      {role: "translation" as const, ordinal: 0, kind: "ROM_BLOB" as const, url: "https://runtime.test/tr.json", sha256: "e".repeat(64), sizeBytes: payload.byteLength, rangeRequired: false},
    ],
  };
  let receivedHook: unknown = null;
  const mounted = await mountWithNativeContent(envelope, frame, {
    open: vi.fn(async (source: ContentSourceV1) => {
      opened.push(source);
      return {id: "tr", abi: "content-io-v1" as const, sizeBytes: payload.byteLength, readInto: vi.fn(), tryReadInto: () => null, stream: async function* () {yield payload;}, close: vi.fn(async () => {})};
    }),
    materialize: vi.fn(async () => ({kind: "BYTES" as const, bytes: payload, receipt: {objectKey: "tr", storageGeneration: "g", sizeBytes: payload.byteLength, localSha256: "e".repeat(64), assurance: "EXPECTED_SHA256" as const, pinnedEtag: null}})),
    closeFile: vi.fn(),
    inputPolicy: role => role === "translation" ? eagerPolicy(64 * 1024 * 1024) : rangePolicy("ASYNC", 1024),
  }, async (_activity, _plugins, _overlay, hook) => {receivedHook = hook; return adapterFixture();});
  try {
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({purpose: "CORE_ASSET", transport: "WHOLE_ALLOWED", etagPolicy: "NONE_FULL_SHA256"});
    expect(setTyrano).toHaveBeenCalledOnce();
    expect(receivedHook).toMatchObject({speakers: {あかね: "茜"}, byText: {はい: "是的"}});
  } finally {await mounted.exit();}
});

it("loads optional RTXTTHK1 translation ROM_BLOB for RPG Maker MV/MZ as a standalone ArrayBuffer and yields to static overlayRoot", async () => {
  const frame = document.createElement("iframe"); document.body.append(frame);
  vi.spyOn(NativeContentFiles.prototype, "load").mockResolvedValue();
  const staticOverlayBytes = new TextEncoder().encode(JSON.stringify({"戦う": "静态战斗"})).buffer;
  const prepareStatic = vi.spyOn(NativeContentFiles.prototype, "prepareRpgTranslationOverlay").mockResolvedValue(staticOverlayBytes);
  vi.spyOn(NativeContentFiles.prototype, "prepareRpgPluginFiles").mockResolvedValue([]);
  vi.spyOn(NativeContentFiles.prototype, "close").mockResolvedValue();

  const rthk = encodeRetromTextHookBinary({
    version: 1,
    fontPriority: true,
    speakers: {"リゼ": "莉泽"},
    byId: {},
    byText: {"戦う": "动态战斗"},
  });
  // Wrap in a larger backing buffer (subarray view) to verify standalone ArrayBuffer slicing
  const backing = new Uint8Array(rthk.byteLength + 12);
  backing.set(rthk, 5);
  const subarrayView = backing.subarray(5, 5 + rthk.byteLength);

  const base = rpgMvEnvelope();
  const envelope = {
    ...base,
    resources: [
      ...base.resources,
      {
        role: "translation" as const,
        ordinal: 0,
        kind: "ROM_BLOB" as const,
        url: "https://runtime.test/tr.rthk",
        sha256: "e".repeat(64),
        sizeBytes: subarrayView.byteLength,
        rangeRequired: false,
      },
    ],
  };

  let receivedOverlay: ArrayBuffer | null = null;
  const openSpy = vi.fn(async () => ({
    id: "tr",
    abi: "content-io-v1" as const,
    sizeBytes: subarrayView.byteLength,
    readInto: vi.fn(),
    tryReadInto: () => null,
    stream: async function* () {yield subarrayView;},
    close: vi.fn(async () => {}),
  }));
  const materializeSpy = vi.fn(async () => ({
    kind: "BYTES" as const,
    bytes: subarrayView,
    receipt: {
      objectKey: "tr",
      storageGeneration: "g",
      sizeBytes: subarrayView.byteLength,
      localSha256: "e".repeat(64),
      assurance: "EXPECTED_SHA256" as const,
      pinnedEtag: null,
    },
  }));
  const session = {
    open: openSpy,
    materialize: materializeSpy,
    closeFile: vi.fn(),
    inputPolicy: (role: string) => role === "translation" ? eagerPolicy(64 * 1024 * 1024) : rangePolicy("ASYNC", 1024),
  };

  const mounted = await mountWithNativeContent(envelope, frame, session, async (_activity, _plugins, overlay) => {
    receivedOverlay = overlay;
    return adapterFixture();
  });
  try {
    expect(prepareStatic).not.toHaveBeenCalled();
    expect(openSpy).toHaveBeenCalledOnce();
    expect(receivedOverlay).toBeInstanceOf(ArrayBuffer);
    expect(receivedOverlay!.byteLength).toBe(rthk.byteLength);
    expect(new Uint8Array(receivedOverlay!)).toEqual(rthk);
  } finally {await mounted.exit();}

  // When overlayRoot is set, static overlay wins and translation ROM_BLOB is not fetched
  openSpy.mockClear();
  let staticReceived: ArrayBuffer | null = null;
  const mountedStatic = await mountWithNativeContent(
    {...envelope, targetOptions: {overlayRoot: ".retrom/patches/chs"}},
    frame,
    session,
    async (_activity, _plugins, overlay) => {
      staticReceived = overlay;
      return adapterFixture();
    },
  );
  try {
    expect(prepareStatic).toHaveBeenCalledOnce();
    expect(openSpy).not.toHaveBeenCalled();
    expect(staticReceived).toBe(staticOverlayBytes);
  } finally {await mountedStatic.exit();}
});

it("forwards CONTENT_NETWORK WAITING/RESTORED over the content port and pauses NativeContentActivity", async () => {
  const frame = document.createElement("iframe"); document.body.append(frame);
  vi.spyOn(NativeContentFiles.prototype, "load").mockResolvedValue();
  vi.spyOn(NativeContentFiles.prototype, "request").mockResolvedValue({status: 200, bytes: new Uint8Array([1, 2])});
  vi.spyOn(NativeContentFiles.prototype, "close").mockResolvedValue();
  const startupActivity = new StartupActivity();
  let loading!: NativeContentActivity;
  const mounted = await mountWithNativeContent(rpgMvEnvelope(), frame, {
    open: vi.fn(), materialize: vi.fn(), closeFile: vi.fn(), preloaded: false,
    inputPolicy: () => rangePolicy("ASYNC", 1024),
  }, async activity => {loading = activity; return adapterFixture();}, undefined, undefined, startupActivity);
  const busyStates: boolean[] = [];
  const unsubBusy = loading.subscribe(busy => busyStates.push(busy));
  const pair1 = new MessageChannel(), replies1: unknown[] = [];
  pair1.port2.on("message", reply => replies1.push(reply));
  const pair2 = new MessageChannel(), replies2: unknown[] = [];
  pair2.port2.on("message", reply => replies2.push(reply));
  try {
    expect(busyStates).toEqual([false]);
    window.dispatchEvent(new MessageEvent("message", {
      source: frame.contentWindow, origin: "https://runtime.test",
      data: {type: "RETROM_WEB_CONTENT_CONNECT", v: 1}, ports: [pair1.port1 as unknown as MessagePort],
    }));
    await vi.waitFor(() => expect(replies1).toEqual([{type: "READY", preloaded: false}]));

    // Enter WAITING before first SW request, then send STAT: port immediately syncs WAITING.
    startupActivity.setNetworkWaiting(true);
    expect(busyStates).toEqual([false, true]);
    pair1.port2.postMessage({id: 1, type: "STAT", path: "index.html"});
    await vi.waitFor(() => expect(replies1).toContainEqual({type: "CONTENT_NETWORK", state: "WAITING"}));

    // Transition to RESTORED broadcasts directly on the active port and unpauses loading.
    startupActivity.setNetworkWaiting(false);
    expect(busyStates).toEqual([false, true, false]);
    await vi.waitFor(() => expect(replies1).toContainEqual({type: "CONTENT_NETWORK", state: "RESTORED"}));

    // Reconnecting port receives current RESTORED state on its first request.
    window.dispatchEvent(new MessageEvent("message", {
      source: frame.contentWindow, origin: "https://runtime.test",
      data: {type: "RETROM_WEB_CONTENT_CONNECT", v: 1}, ports: [pair2.port1 as unknown as MessagePort],
    }));
    await vi.waitFor(() => expect(replies2).toEqual([{type: "READY", preloaded: false}]));
    pair2.port2.postMessage({id: 2, type: "STAT", path: "index.html"});
    await vi.waitFor(() => expect(replies2).toContainEqual({type: "CONTENT_NETWORK", state: "RESTORED"}));
  } finally {
    unsubBusy();
    pair1.port2.close();
    pair2.port2.close();
    await mounted.exit();
  }
});
