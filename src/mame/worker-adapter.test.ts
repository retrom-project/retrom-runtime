import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {mountMameWorker} from "./worker-adapter.js";
import type {MameWorkerBoot} from "./worker.js";
import {rangePolicy} from "../provider/content-policies.js";
import {decodeWorkerState} from "./worker-state.js";
import {decodeState, encodeState} from "./state.js";
import {planArcadeContent} from "./files.js";
import type {ContentSourceV1} from "../../contracts/content-io/v1/content-io.js";

const fake = vi.hoisted(() => ({requests: [] as {command: string; payload: unknown; transfer?: Transferable[]}[], created: vi.fn(), close: vi.fn(), asset: vi.fn(),
  boot: null as MameWorkerBoot | null, saveResult: {native: Uint8Array.of(1, 2, 3), files: [] as {path: string; bytes: Uint8Array}[]},
  stepHandler: null as null | ((payload: unknown) => Promise<{audio: Int16Array[]; fps: number; rate: number; aspect: number; checkpointSize: number}>)}));
vi.mock("./worker-client.js", () => ({MameWorkerClient: class {
  constructor() {fake.created();}
  close = fake.close;
  async request(command: string, payload: unknown, transfer?: Transferable[]) {
    fake.requests.push({command, payload, transfer});
    if (command === "BOOT") {fake.boot = payload as MameWorkerBoot;}
    if (command === "SAVE") {return fake.saveResult;}
    if (command === "STEP" && fake.stepHandler) {return fake.stepHandler(payload);}
    return {audio: [], fps: 60, rate: 48000, aspect: 3 / 4, checkpointSize: 3};
  }
}}));
vi.mock("./core.js", () => ({prepareMameCore: async () => ({manifest: {build: "b".repeat(64)}, base: new URL("https://provider.test/assets/mame/"),
  loaded: [Uint8Array.of(1), Uint8Array.of(2), Uint8Array.of(3)]})}));
vi.mock("../content-io/bootstrap.js", () => ({verifiedContentAsset: fake.asset}));
vi.mock("./audio.js", () => ({MameAudio: class {resume = async () => {}; pause = async () => {}; stop = async () => {}; pushSamples = () => {};}}));

const baseConfig = {
  arcade: true as const, machine: "sample",
  game: {url: "/game.zip", sizeBytes: 256 * 1024 * 1024, sha256: "a".repeat(64)},
  parents: [{url: "/parent.zip", sizeBytes: 40 * 1024 * 1024, sha256: "c".repeat(64), logicalName: "stored/parent.zip", virtualPath: "parent.zip"}],
  deviceBios: [{url: "/bios.zip", sizeBytes: 512 * 1024, sha256: "d".repeat(64), logicalName: "neogeo.zip", virtualPath: "content/roms/neogeo.zip"}],
  runtimeBaseUrl: "/provider/",
};
const chdConfig = {
  ...baseConfig,
  media: [{url: "/disk.chd", sizeBytes: 4 * 1024 ** 3, sha256: "e".repeat(64), logicalName: "renamed.chd", virtualPath: "sample/disk.chd"}],
};
let frame: HTMLIFrameElement;
let tick: FrameRequestCallback;
beforeEach(() => {
  fake.requests = []; fake.boot = null; fake.created.mockClear(); fake.close.mockClear(); fake.asset.mockResolvedValue(new Blob());
  fake.saveResult = {native: Uint8Array.of(1, 2, 3), files: []}; fake.stepHandler = null;
  vi.stubGlobal("URL", Object.assign(URL, {createObjectURL: vi.fn(() => "blob:test"), revokeObjectURL: vi.fn()}));
  frame = document.createElement("iframe"); document.body.append(frame);
  const win = frame.contentWindow!;
  Object.defineProperty(win.document.createElement("canvas").constructor.prototype, "transferControlToOffscreen", {
    configurable: true, value: () => ({}),
  });
  vi.spyOn(win, "requestAnimationFrame").mockImplementation(callback => {tick = callback; return 1;});
  vi.spyOn(win, "cancelAnimationFrame").mockImplementation(() => {});
});
afterEach(() => {frame.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();});

function content(signal?: AbortSignal) {
  let seq = 0;
  const closedReaders: string[] = [];
  const portClose = vi.fn();
  const openedSources: ContentSourceV1[] = [];
  const createSyncChannelGroup = vi.fn(async (fileIds: readonly string[]) => ({
    files: fileIds.map(fileId => ({fileId, objectKey: "0".repeat(64), sizeBytes: 1})),
    port: {close: portClose} as unknown as MessagePort,
    buffer: {} as SharedArrayBuffer,
    sessionId: "00000000-0000-4000-8000-000000000001" as const,
    channelId: "00000000-0000-4000-8000-000000000002" as const,
    epoch: 1 as const,
    l1BudgetBytes: 2097152,
  }));
  const open = vi.fn(async (source: ContentSourceV1) => {
    const id = `file-${++seq}`;
    openedSources.push(source);
    return {
      id,
      close: vi.fn(async () => {closedReaders.push(id);}),
      abi: "content-io-v1" as const,
      sizeBytes: source.sizeBytes,
      readInto: vi.fn(async () => 0),
      tryReadInto: vi.fn(() => 0),
      stream: vi.fn(async function* () {yield new Uint8Array();}),
    };
  });
  const inputPolicy = vi.fn((_role: string) => rangePolicy("SYNC_WORKER", Number.MAX_SAFE_INTEGER));
  return {
    assetIndex: {}, signal, openedSources, closedReaders, portClose, createSyncChannelGroup,
    contentSession: {inputPolicy, open, materialize: vi.fn(), closeFile: vi.fn(), createSyncChannelGroup},
  };
}

it("mounts game, parent and device BIOS over one sync group, preserves non-CHD v1 checkpoints and forwards input", async () => {
  const first = content();
  const expectedIdentity = planArcadeContent(baseConfig).identity;
  const adapter = await mountMameWorker(baseConfig, frame.contentDocument!.body, frame.contentWindow!, null, first);
  expect(adapter.touchGamepad).toMatchObject({auxiliary: expect.arrayContaining([
    {index: 8, label: "投币", side: "center-left"}, {index: 9, label: "开始", side: "center-right"},
  ])});
  expect(first.contentSession.materialize).not.toHaveBeenCalled();
  expect(first.contentSession.inputPolicy.mock.calls.map(([role]) => role)).toEqual(["game", "parent", "external"]);
  expect(first.openedSources.map(s => s.purpose)).toEqual(["GAME", "GAME", "FIRMWARE"]);
  expect(first.createSyncChannelGroup).toHaveBeenCalledOnce();
  expect(first.createSyncChannelGroup).toHaveBeenCalledWith(["file-1", "file-2", "file-3"]);
  expect(fake.boot?.sessionState).toBe(false);
  expect(fake.boot?.files.map(file => file.path)).toEqual(["/content/boot.cmd"]);
  expect(new TextDecoder().decode(fake.boot?.files[0].bytes)).toBe("sample -rompath /content/roms -skip_gameinfo -nothrottle");
  expect(fake.boot?.content.files).toEqual([
    {fileId: "file-1", path: "sample.zip", size: 256 * 1024 * 1024},
    {fileId: "file-2", path: "parent.zip", size: 40 * 1024 * 1024},
    {fileId: "file-3", path: "neogeo.zip", size: 512 * 1024},
  ]);
  expect(fake.boot?.assetBaseURL).toBe("https://provider.test/assets/mame/");

  frame.contentWindow!.dispatchEvent(new KeyboardEvent("keydown", {code: "KeyA", key: "a", bubbles: true, cancelable: true}));
  frame.contentWindow!.dispatchEvent(new KeyboardEvent("keydown", {code: "KeyJ", key: "j", bubbles: true, cancelable: true}));
  frame.contentWindow!.dispatchEvent(new KeyboardEvent("keydown", {code: "Digit5", key: "5", bubbles: true, cancelable: true}));
  frame.contentWindow!.dispatchEvent(new KeyboardEvent("keydown", {code: "Digit1", key: "1", bubbles: true, cancelable: true}));
  frame.contentWindow!.dispatchEvent(new KeyboardEvent("keydown", {code: "Escape", key: "Escape", bubbles: true, cancelable: true}));
  tick(17); await vi.waitFor(() => expect(fake.requests.some(item => item.command === "STEP")).toBe(true));
  const step = fake.requests.find(item => item.command === "STEP")!.payload as {events: unknown[]};
  expect(step.events).toEqual([
    ["_retrom_mame_button", 6, 1],
    ["_retrom_mame_button", 0, 1],
    ["_retrom_mame_button", 2, 1],
    ["_retrom_mame_button", 3, 1],
    ["_retrom_mame_axis", 0, 0],
    ["_retrom_mame_axis", 1, 0],
  ]);

  // Non-CHD arcade checkpoints write raw native bytes for v1 backwards compatibility.
  const checkpoint = await adapter.checkpoint!();
  expect(await decodeState(expectedIdentity, "b".repeat(64), checkpoint.bytes)).toEqual(Uint8Array.of(1, 2, 3));
  await adapter.exit();
  expect(first.closedReaders).toEqual(["file-1", "file-2", "file-3"]);

  // Restoring a published non-CHD v1 checkpoint passes native bytes directly without ZIP unwrapping.
  const published = await encodeState(expectedIdentity, "b".repeat(64), Uint8Array.of(7, 8, 9));
  const second = content();
  const restored = await mountMameWorker(baseConfig, frame.contentDocument!.body, frame.contentWindow!, published, second);
  expect(fake.boot?.restore).toEqual({native: Uint8Array.of(7, 8, 9), files: []});
  await restored.pause(); await restored.resume(); await restored.exit();
  expect(second.closedReaders).toEqual(["file-1", "file-2", "file-3"]);
  expect(fake.close).toHaveBeenCalledTimes(2);
});

it("mounts ZIPs and CHDs together on one sync channel group and preserves CHD session state checkpoints", async () => {
  fake.saveResult = {native: Uint8Array.of(1, 2, 3), files: [{path: "diff/disk.dif", bytes: Uint8Array.of(9)}]};
  const first = content();
  const expectedIdentity = planArcadeContent(chdConfig).identity;
  const adapter = await mountMameWorker(chdConfig, frame.contentDocument!.body, frame.contentWindow!, null, first);
  expect(first.createSyncChannelGroup).toHaveBeenCalledOnce();
  expect(first.createSyncChannelGroup).toHaveBeenCalledWith(["file-1", "file-2", "file-3", "file-4"]);
  expect(fake.boot?.sessionState).toBe(true);
  expect(fake.boot?.content.files[3]).toEqual({fileId: "file-4", path: "sample/disk.chd", size: 4 * 1024 ** 3});
  const checkpoint = await adapter.checkpoint!();
  expect(decodeWorkerState(await decodeState(expectedIdentity, "b".repeat(64), checkpoint.bytes)))
    .toEqual({native: Uint8Array.of(1, 2, 3), files: [{path: "diff/disk.dif", bytes: Uint8Array.of(9)}]});
  await adapter.exit();

  const second = content();
  const restored = await mountMameWorker(chdConfig, frame.contentDocument!.body, frame.contentWindow!, checkpoint.bytes, second);
  expect(fake.boot?.restore).toEqual({native: Uint8Array.of(1, 2, 3), files: [{path: "diff/disk.dif", bytes: Uint8Array.of(9)}]});
  await restored.exit();
  expect(second.closedReaders).toHaveLength(4);
});

it("multiplexes more than 8 archives (game + parents + many device BIOS + CHDs) over one sync channel group", async () => {
  const manyBios = Array.from({length: 12}, (_, index) => ({
    url: `/bios-${index}.zip`, sizeBytes: 1024, sha256: "f".repeat(64),
    logicalName: `bios_${index}.zip`, virtualPath: `content/roms/bios_${index}.zip`,
  }));
  const input = content();
  const adapter = await mountMameWorker({...chdConfig, deviceBios: manyBios}, frame.contentDocument!.body, frame.contentWindow!, null, input);
  expect(input.createSyncChannelGroup).toHaveBeenCalledOnce();
  expect(fake.boot?.content.files).toHaveLength(1 + 1 + 12 + 1);
  await adapter.exit();
  expect(input.closedReaders).toHaveLength(15);
});

it("closes all opened readers and untransferred port if startup is cancelled before worker boot", async () => {
  const controller = new AbortController(), input = content(controller.signal);
  fake.asset.mockImplementation(async () => {controller.abort(); throw new DOMException("cancelled", "AbortError");});
  await expect(mountMameWorker(chdConfig, frame.contentDocument!.body, frame.contentWindow!, null, input)).rejects.toThrow();
  expect(input.closedReaders).toEqual(["file-1", "file-2", "file-3", "file-4"]);
  expect(input.portClose).toHaveBeenCalledOnce();
  expect(fake.close).toHaveBeenCalledOnce();
  expect(fake.requests.some(item => item.command === "BOOT")).toBe(false);
});

it("does not allocate a worker for an already cancelled or invalid launch", async () => {
  const controller = new AbortController(); controller.abort();
  await expect(mountMameWorker(baseConfig, frame.contentDocument!.body, frame.contentWindow!, null, content(controller.signal))).rejects.toThrow();
  const missingGroup = content();
  delete (missingGroup.contentSession as {createSyncChannelGroup?: unknown}).createSyncChannelGroup;
  await expect(mountMameWorker(baseConfig, frame.contentDocument!.body, frame.contentWindow!, null, missingGroup)).rejects.toThrow("MAME_CONTENT_INVALID");
  await expect(mountMameWorker({...baseConfig, machine: "../bad"}, frame.contentDocument!.body, frame.contentWindow!, null, content())).rejects.toThrow("MAME_CONTENT_INVALID");
  expect(fake.created).not.toHaveBeenCalled();
});

it("decouples rAF from STEP so jitter past 16.67ms never phase-locks into count=2 30Hz rendering", async () => {
  const frameResult = {audio: [] as Int16Array[], fps: 60, rate: 48000, aspect: 3 / 4, checkpointSize: 3};
  const pending: (() => void)[] = [];
  fake.stepHandler = () => new Promise(resolve => {pending.push(() => resolve(frameResult));});

  let scheduled: FrameRequestCallback | null = null;
  const win = frame.contentWindow!;
  vi.spyOn(win, "requestAnimationFrame").mockImplementation(callback => {scheduled = callback; return 1;});
  const adapter = await mountMameWorker(baseConfig, frame.contentDocument!.body, win, null, content());
  try {
    // Frame 1 starts on rAF at t=0 and takes 19ms (overrunning the 16.67ms vsync).
    const firstTick = scheduled!; scheduled = null;
    firstTick(0);
    expect(scheduled).not.toBeNull();
    expect(fake.requests.filter(item => item.command === "STEP")).toHaveLength(1);

    // Next rAF arrives at t=16.67ms while Frame 1 is still in flight; no overlapping STEP is sent yet.
    const secondTick = scheduled!; scheduled = null;
    secondTick(16.67);
    expect(scheduled).not.toBeNull();
    expect(fake.requests.filter(item => item.command === "STEP")).toHaveLength(1);

    // Frame 1 finishes at t=19ms: Frame 2 must launch immediately as count=1 without waiting for t=33.33ms.
    pending.shift()!();
    await vi.waitFor(() => expect(fake.requests.filter(item => item.command === "STEP")).toHaveLength(2));
    expect((fake.requests.filter(item => item.command === "STEP")[1]!.payload as {count: number}).count).toBe(1);

    // Frame 2 finishes at t=32ms (before t=33.33ms), then 10 steady 60Hz ticks with slight rAF jitter stay at count=1.
    pending.shift()!();
    await vi.waitFor(() => expect(adapter.getFrameCount()).toBe(3));
    const jitter = [33.33, 49.8, 66.8, 83.2, 100.1, 116.5, 133.4, 149.9, 166.7, 183.3];
    let expectedFrames = 3;
    for (const timestamp of jitter) {
      const nextTick = scheduled!; scheduled = null;
      nextTick(timestamp);
      await vi.waitFor(() => expect(pending.length).toBe(1));
      pending.shift()!();
      expectedFrames += 1;
      await vi.waitFor(() => expect(adapter.getFrameCount()).toBe(expectedFrames));
    }
    const steps = fake.requests.filter(item => item.command === "STEP").map(item => (item.payload as {count: number}).count);
    expect(steps).toHaveLength(12);
    expect(steps.every(count => count === 1)).toBe(true);
    expect(adapter.getFrameCount()).toBe(13);
  } finally {
    while (pending.length) {pending.shift()!();}
    await adapter.exit();
  }
});

it("waits for an in-flight STEP before pausing and cleanly resumes 60Hz pacing", async () => {
  const frameResult = {audio: [] as Int16Array[], fps: 60, rate: 48000, aspect: 3 / 4, checkpointSize: 3};
  const pending: (() => void)[] = [];
  fake.stepHandler = payload => {
    const {count} = payload as {count: number};
    if (count === 0) {return Promise.resolve(frameResult);}
    return new Promise(resolve => {pending.push(() => resolve(frameResult));});
  };
  let scheduled: FrameRequestCallback | null = null;
  const win = frame.contentWindow!;
  vi.spyOn(win, "requestAnimationFrame").mockImplementation(callback => {scheduled = callback; return 1;});
  const adapter = await mountMameWorker(baseConfig, frame.contentDocument!.body, win, null, content());
  try {
    scheduled!(0);
    expect(pending).toHaveLength(1);
    let pausedResolved = false;
    const pausing = adapter.pause().then(() => {pausedResolved = true;});
    await Promise.resolve();
    expect(pausedResolved).toBe(false);
    // Pause must not flush STEP(0) until the in-flight STEP(1) settles.
    expect(fake.requests.filter(item => item.command === "STEP")).toHaveLength(1);
    // Completing the in-flight STEP unblocks pause() without advancing frameCount or launching another STEP.
    pending.shift()!();
    await pausing;
    expect(adapter.getFrameCount()).toBe(1);
    expect(fake.requests.filter(item => item.command === "STEP").map(item => (item.payload as {count: number}).count)).toEqual([1, 0]);

    await adapter.resume();
    expect(scheduled).not.toBeNull();
    scheduled!(500);
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    pending.shift()!();
    await vi.waitFor(() => expect(adapter.getFrameCount()).toBe(2));
  } finally {
    while (pending.length) {pending.shift()!();}
    await adapter.exit();
  }
});
