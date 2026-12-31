// @vitest-environment jsdom
import {afterEach, describe, expect, it, vi} from "vitest";
import {mountPSP} from "./adapter.js";
import {contentSessionFixture} from "../../tests/content-session-fixture.js";
import {abi as contentAbi, contractSha256} from "../content-io/identity.js";
import {verifiedContentAsset} from "../content-io/bootstrap.js";
import type {CheckpointAvailability} from "../contract.js";
vi.mock("../content-io/bootstrap.js", () => ({verifiedContentAsset: vi.fn(async () => new Blob(["verified sync client"]))}));
const owners: ReturnType<typeof contentSessionFixture>[] = [];
const config = {assetIndex: {}, game: {kind: "SEEKABLE_BLOB" as const, rangeRequired: true as const, url: "http://localhost/game", sizeBytes: 3, sha256: "a".repeat(64)}, runtimeBaseUrl: "http://localhost/core/"};

function setup() {
  const core = {canvas: document.createElement("canvas"), checkpoint: vi.fn(async () => new Uint8Array([1, 2])),
    frameCount: () => 10, pause: vi.fn(), resume: vi.fn(), screenshot: vi.fn(), stop: vi.fn(), setVolume: vi.fn(),
    getCheckpointAvailability: vi.fn<() => CheckpointAvailability>(() => ({available: true, blocker: null, revision: "native-save"})),
    acknowledgeCheckpoint: vi.fn(async (_bytes: Uint8Array) => {})};
  const create = vi.fn(async (_options: unknown) => core);
  const release = vi.fn();
  const loader = async () => ({module: {abi: "ppsspp-host-v4", contentAbi, contractSha256, createPPSSPPHost: create}, assets: {}, close: release});
  const owner = contentSessionFixture(location.origin, [location.origin, "http://localhost"], "ppsspp"); owners.push(owner);
  const content = {contentSession: {...owner.session, createSyncChannel: vi.fn(async (fileId: string) => ({
    fileId, objectKey: "a".repeat(64), sizeBytes: config.game.sizeBytes, port: {postMessage() {}, close() {}} as unknown as MessagePort,
    buffer: new SharedArrayBuffer(262208), sessionId: crypto.randomUUID(), channelId: crypto.randomUUID(), epoch: 1 as const, l1BudgetBytes: 2097152,
  }))}, runtimeBaseURL: "http://localhost/"};
  Object.assign(URL, {createObjectURL: vi.fn(() => "blob:http://localhost/verified-client"), revokeObjectURL: vi.fn()});
  return {core, create, loader, content, owner, release};
}
afterEach(async () => {await Promise.all(owners.splice(0).map(owner => owner.close())); vi.unstubAllGlobals();});
describe("independent PSP adapter", () => {
  it("registers relative sources on management and hands only metadata to the worker", async () => {
    const {create, loader, content} = setup();
    const adapter = await mountPSP({...config, game: {...config.game, url: "/game"}}, document.createElement("div"), window,
      null, vi.fn(), vi.fn(), undefined, {loader}, content);
    expect(create.mock.calls[0]?.[0]).toMatchObject({source: {sha256: config.game.sha256, sizeBytes: 3}});
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty("source.url");
    expect(content.contentSession.createSyncChannel).toHaveBeenCalledOnce();
    expect(verifiedContentAsset).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:http://localhost/verified-client");
    await adapter.exit();
  });
  it("passes a seekable source without downloading the whole game", async () => {
    const {create, loader, content} = setup(), download = vi.fn(), progress = vi.fn();
    vi.stubGlobal("fetch", download);
    const adapter = await mountPSP(config, document.createElement("div"), window, null, progress, vi.fn(), undefined,
      {loader}, content);
    expect(download).not.toHaveBeenCalled();
    expect(create.mock.calls[0]?.[0]).toMatchObject({source: {sha256: config.game.sha256, sizeBytes: config.game.sizeBytes}});
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty("file");
    expect(progress).not.toHaveBeenCalled();
    await adapter.exit();
  });
  it("[BR-07] UNIT/ppsspp-lifecycle restores into a new core, propagates controls and owns cleanup", async () => {
    const {core, create, loader, content, release} = setup(), target = document.createElement("div"), restore = new Uint8Array([3]);
    const adapter = await mountPSP(config, target, window, restore, vi.fn(), vi.fn(), undefined, {loader}, content);
    expect(adapter.touchGamepad).toEqual({layout: "PSP"});
    expect(create.mock.calls[0]?.[0]).toMatchObject({restore, target, source: {sha256: config.game.sha256, sizeBytes: config.game.sizeBytes}});
    await adapter.pause(); await adapter.resume(); adapter.setVolume?.(0.4);
    expect(core.pause).toHaveBeenCalledOnce(); expect(core.resume).toHaveBeenCalledOnce();
    expect(core.setVolume).toHaveBeenCalledWith(0.4);
    expect(await adapter.checkpoint({intent: "EXPORT"})).toEqual({format: "ppsspp-game-save-v1", bytes: new Uint8Array([1, 2])});
    expect(adapter.getCheckpointAvailability()).toMatchObject({available: true, revision: "native-save",
      save: {dataKind: "PROGRESS", capture: "IN_GAME", restore: "IN_GAME", captureAvailable: false}});
    await expect(adapter.checkpoint({intent: "CAPTURE"})).rejects.toThrow("PPSSPP_SAVE_UNAVAILABLE");
    await adapter.acknowledgeCheckpoint?.({format: "ppsspp-game-save-v1", bytes: Uint8Array.of(1, 2)});
    expect(core.acknowledgeCheckpoint).toHaveBeenCalledWith(Uint8Array.of(1, 2));
    await adapter.exit(); await adapter.exit(); expect(core.stop).toHaveBeenCalledOnce(); expect(release).toHaveBeenCalledOnce();
    expect(adapter.getCheckpointAvailability().available).toBe(false);
    await expect(adapter.checkpoint()).rejects.toThrow("PPSSPP_RUNTIME_EXITED");
  });
  it("reports native absence, busy IO and acknowledged saves instead of offering an instant snapshot", async () => {
    const {core, loader, content} = setup();
    core.getCheckpointAvailability.mockReturnValue({available: false, blocker: "NO_SAVE"});
    const adapter = await mountPSP(config, document.createElement("div"), window, null, vi.fn(), vi.fn(), undefined, {loader}, content);
    expect(adapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "NO_SAVE", save: {captureAvailable: false}});
    core.getCheckpointAvailability.mockReturnValue({available: false, blocker: "BUSY"});
    expect(adapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "BUSY"});
    core.getCheckpointAvailability.mockReturnValue({available: false, blocker: "UNCHANGED"});
    expect(adapter.getCheckpointAvailability()).toMatchObject({available: false, blocker: "UNCHANGED"});
    await expect(adapter.acknowledgeCheckpoint?.({format: "invalid", bytes: Uint8Array.of(1)})).rejects.toThrow("PPSSPP_CHECKPOINT_INVALID");
    expect(core.acknowledgeCheckpoint).not.toHaveBeenCalled();
    await adapter.exit();
    await expect(adapter.acknowledgeCheckpoint?.({format: "ppsspp-game-save-v1", bytes: Uint8Array.of(1)})).rejects.toThrow("PPSSPP_RUNTIME_EXITED");
  });
  it("[BR-12] UNIT/ppsspp-abi rejects an incompatible ABI and empty checkpoints", async () => {
    const args = [config, document.createElement("div"), window, null, vi.fn(), vi.fn(), undefined] as const;
    await expect(mountPSP(...args, {loader: async () => ({module: {abi: "old"}, assets: {}, close() {}})})).rejects.toThrow("PPSSPP_CORE_ABI_MISMATCH");
    const {core, loader, content} = setup(); core.checkpoint.mockResolvedValue(new Uint8Array());
    const adapter = await mountPSP(...args, {loader}, content);
    await expect(adapter.checkpoint()).rejects.toThrow("PPSSPP_CHECKPOINT_INVALID");
    await adapter.exit();
  });
  it("closes the disc reader immediately when startup aborts while createPPSSPPHost is blocked inside disc IO", async () => {
    const {create, loader, content, owner} = setup();
    let releaseRead!: () => void;
    const blocked = new Promise<void>(resolve => {releaseRead = resolve;});
    const realOpen = owner.session.open.bind(owner.session);
    const closeReader = vi.fn(async () => {releaseRead();});
    vi.spyOn(content.contentSession, "open").mockImplementation(async (...args) => {
      const reader = await realOpen(...args);
      return {...reader, close: async () => {await closeReader(); await reader.close();}};
    });
    create.mockImplementation(async () => {
      await blocked;
      throw new Error("PPSSPP_RUNTIME_EXITED");
    });
    const controller = new AbortController();
    const mounting = mountPSP(config, document.createElement("div"), window, null, vi.fn(), vi.fn(), controller.signal, {loader}, content);
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
    controller.abort();
    await expect(mounting).rejects.toThrow("PPSSPP_RUNTIME_EXITED");
    expect(closeReader).toHaveBeenCalled();
  });
});
