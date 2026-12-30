import {afterEach, describe, expect, it, vi} from "vitest";
import {awaitWithIdleTimeout, StartupActivity} from "./startup-watchdog.js";
import {createNeoCDRange, createFlycastRange} from "../providers/emulatorjs/neocd-range.js";
import {FlycastFiles} from "../providers/emulatorjs/flycast-files.js";
import {boundedLoad, waitReady, type RuffleAPI} from "../ruffle/player.js";
import {loadWebMSX} from "../webmsx/core.js";
import {contentSessionFixture} from "../../tests/content-session-fixture.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("StartupActivity and transfer-aware idle deadlines", () => {
  it("pauses idle timeout during active transfers and NetworkWait, resets on touch, and still bounds true hangs", async () => {
    vi.useFakeTimers();
    const activity = new StartupActivity();
    const never = new Promise<void>(() => {});
    const pending = awaitWithIdleTimeout(never, 30_000, "TEST_IDLE_TIMEOUT", {host: window, activity});
    void pending.catch(() => {});

    const endTransfer = activity.begin();
    await vi.advanceTimersByTimeAsync(90_000);
    endTransfer();

    await vi.advanceTimersByTimeAsync(20_000);
    activity.touch();
    await vi.advanceTimersByTimeAsync(20_000);
    activity.setNetworkWaiting(true);
    await vi.advanceTimersByTimeAsync(120_000);
    activity.setNetworkWaiting(false);

    await vi.advanceTimersByTimeAsync(29_999);
    await expect(Promise.race([pending, Promise.resolve("still-waiting")])).resolves.toBe("still-waiting");
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).rejects.toThrow("TEST_IDLE_TIMEOUT");
  });

  it("notifies networkWaiting transitions even while an active transfer keeps busy=true", () => {
    const activity = new StartupActivity();
    const seen: boolean[] = [];
    const unsubscribe = activity.subscribe(snapshot => seen.push(snapshot.networkWaiting));
    const endTransfer = activity.begin();
    activity.setNetworkWaiting(true);
    activity.setNetworkWaiting(false);
    endTransfer();
    unsubscribe();
    expect(seen).toEqual([false, false, true, false, false]);
  });

  it("reports suspend and async read progress from NeoCDRange and FlycastFiles to VirtualContentActivity", async () => {
    const reader = {
      id: "r1", abi: "content-io-v1" as const, sizeBytes: 4096,
      tryReadInto: () => null,
      readInto: async (_pos: number, out: Uint8Array) => {out.fill(7); return out.byteLength;},
      stream: async function* () {},
      close: async () => {},
    };
    const neocdEvents: string[] = [];
    const neocd = createNeoCDRange({sha256: "a".repeat(64), sizeBytes: 4096}, reader, vi.fn(), {
      onSuspendStart: () => neocdEvents.push("start"),
      onReadProgress: bytes => neocdEvents.push(`read:${bytes}`),
      onSuspendEnd: () => neocdEvents.push("end"),
    });
    neocd.begin();
    const neocdBytes = await neocd.read(0, 512);
    neocd.end();
    expect(neocdBytes.byteLength).toBe(512);
    expect(neocdEvents).toEqual(["start", "read:512", "end"]);

    const flycastEvents: string[] = [];
    const entry = createFlycastRange({sha256: "b".repeat(64), sizeBytes: 4096}, "disc.chd", reader, vi.fn());
    const flycast = new FlycastFiles(entry, [], vi.fn(), {
      onSuspendStart: () => flycastEvents.push("start"),
      onReadProgress: bytes => flycastEvents.push(`read:${bytes}`),
      onSuspendEnd: () => flycastEvents.push("end"),
    });
    const handle = flycast.open("/disc.chd");
    flycast.begin();
    const flycastBytes = await flycast.read(handle, 0, 256);
    flycast.end();
    expect(flycastBytes.byteLength).toBe(256);
    expect(flycastEvents).toEqual(["start", "read:256", "end"]);
  });

  it("keeps Ruffle boundedLoad and waitReady alive during slow network transfers", async () => {
    vi.useFakeTimers();
    const activity = new StartupActivity();
    let resolveLoad!: () => void;
    const load = new Promise<void>(resolve => {resolveLoad = resolve;});
    const loading = boundedLoad(load, undefined, activity, window);
    const endTransfer = activity.begin();
    await vi.advanceTimersByTimeAsync(120_000);
    endTransfer();
    resolveLoad();
    await expect(loading).resolves.toBeUndefined();

    let readyState = 0;
    const api = {get readyState() {return readyState;}} as RuffleAPI;
    const waiting = waitReady(api, undefined, activity, () => true);
    await vi.advanceTimersByTimeAsync(90_000);
    readyState = 2;
    await vi.advanceTimersByTimeAsync(100);
    await expect(waiting).resolves.toBeUndefined();
  });

  it("loads WebMSX through loadCoreAsset without tripping a 15s hard script timeout", async () => {
    vi.useFakeTimers();
    const owner = contentSessionFixture(location.origin);
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const realm = frame.contentWindow!;
    const bytes = new TextEncoder().encode("/* webmsx */");
    let resolveBytes!: (value: Uint8Array) => void;
    vi.spyOn(owner.session, "open").mockResolvedValue({
      id: "wmsx", abi: "content-io-v1", sizeBytes: bytes.byteLength,
      tryReadInto: () => null, readInto: async () => 0, stream: async function* () {}, close: async () => {},
    });
    vi.spyOn(owner.session, "materialize").mockImplementation(() => new Promise(resolve => {
      resolveBytes = data => resolve({
        kind: "BYTES",
        bytes: data,
        receipt: {objectKey: "k", storageGeneration: "g", sizeBytes: data.byteLength, localSha256: "c".repeat(64), assurance: "EXPECTED_SHA256", pinnedEtag: null},
      });
    }));
    const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:webmsx-test");
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    try {
      const loading = loadWebMSX("https://runtime.test/assets/webmsx/webmsx.js", realm, undefined, {
        contentSession: owner.session,
        assetIndex: {"assets/webmsx/webmsx.js": {sizeBytes: bytes.byteLength, sha256: "c".repeat(64)}},
      });
      await vi.advanceTimersByTimeAsync(25_000);
      resolveBytes(bytes);
      await vi.advanceTimersByTimeAsync(0);
      const script = realm.document.querySelector("script");
      expect(script?.src).toBe("blob:webmsx-test");
      (realm as unknown as Record<string, unknown>).__RETROM_WEBMSX_CORE_V1__ = {abi: "webmsx-host-v1", create: vi.fn()};
      script!.dispatchEvent(new Event("load"));
      const mod = await loading;
      expect(mod.abi).toBe("webmsx-host-v1");
      expect(createUrl).toHaveBeenCalledOnce();
      expect(revokeUrl).toHaveBeenCalledWith("blob:webmsx-test");
    } finally {
      frame.remove();
      await owner.close();
    }
  });
});
