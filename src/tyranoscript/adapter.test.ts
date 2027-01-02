import { afterEach, describe, expect, it, vi } from "vitest";

import { mountTyranoScript } from "./adapter.js";
import type {TyranoScriptParameters} from "./parameters.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("TyranoScript isolated Web adapter", () => {
  it("bootstraps once, restores, checkpoints, screenshots and reports a game-owned exit once", async () => {
    vi.stubGlobal("MessageChannel", FakeMessageChannel);
    const fetchMock = vi.fn(async () => new Response(null, {status: 204}));
    vi.stubGlobal("fetch", fetchMock);
    const frame = document.createElement("iframe");
    frame.src = "https://runtime.example/host-shell.html";
    document.body.append(frame);
    const hostShell = frame.src;
    const runtimeWindow = frame.contentWindow;
    if (!runtimeWindow) {throw new Error("test iframe unavailable");}
    const commands: string[] = [];
    const touchCommands: unknown[] = [];
    const hostMessages: unknown[] = [];
    let runtimePort: FakePort | null = null;
    vi.spyOn(runtimeWindow, "postMessage").mockImplementation(((message: unknown, _origin?: string, transfer?: Transferable[]) => {
      hostMessages.push(message);
      if ((message as {type?: string}).type !== "GAME_RUNTIME_TYRANOSCRIPT_CONNECT") {return;}
      const connect = message as ConnectEnvelope;
      runtimePort = transfer?.[0] as unknown as FakePort;
      runtimePort.onmessage = (event) => {
        const request = event.data as RequestEnvelope;
        commands.push(request.type);
        if (request.type === "SET_TOUCH_GAMEPAD") {touchCommands.push(request.body);}
        const result = commandResult(request);
        runtimePort?.postMessage(result);
      };
      runtimePort.start();
      queueMicrotask(() => runtimePort?.postMessage(eventEnvelope(connect, "READY", {
        checkpointAvailable: true, engine: "TYRANOSCRIPT",
      })));
    }) as typeof runtimeWindow.postMessage);
    const exits = vi.fn();
    const config = runtimeConfig();
    const mounting = mountTyranoScript(config, frame, Uint8Array.of(1, 2, 3), exits, {touchGamepadEnabled: false, touchStickMode: "FIXED"});

    dispatchRuntimeMessage(runtimeWindow, {
      protocolVersion: 1, type: "GAME_RUNTIME_TYRANOSCRIPT_BRIDGE_READY",
    });
    const adapter = await mounting;
    expect(frame.src).toBe(hostShell);
    expect(touchCommands).toEqual([{enabled: false, stickMode: "FIXED"}]);
    expect(adapter.getTouchStick?.()?.getState()).toEqual({mode: "FIXED"});
    expect(adapter.getTouchGamepad?.()?.getState()).toEqual({enabled: false});
    await adapter.getTouchGamepad?.()?.setEnabled(true);
    expect(touchCommands).toEqual([{enabled: false, stickMode: "FIXED"}, {enabled: true, stickMode: "FIXED"}]);
    expect(adapter.getTouchGamepad?.()?.getState()).toEqual({enabled: true});
    await adapter.getTouchStick?.()?.setMode("FLOATING");
    expect(touchCommands).toEqual([
      {enabled: false, stickMode: "FIXED"},
      {enabled: true, stickMode: "FIXED"},
      {enabled: true, stickMode: "FLOATING"},
    ]);
    expect(adapter.getTouchStick?.()?.getState()).toEqual({mode: "FLOATING"});

    expect(commands).toContain("RESTORE");
    expect(adapter.getCheckpointAvailability()).toEqual({available: true, blocker: null});
    await expect(adapter.checkpoint()).resolves.toEqual({
      bytes: Uint8Array.of(123, 34, 115, 99, 104, 101, 109, 97, 86, 101, 114, 115, 105, 111, 110, 34, 58, 49, 125),
      format: "tyranoscript-snapshot-v1",
    });
    await expect(adapter.screenshot()).resolves.toEqual(expect.objectContaining({size: 4, type: "image/jpeg"}));
    await adapter.pause();
    await adapter.resume();
    await adapter.setVideoMode!("original");
    await adapter.setVideoMode!("pixel");
    await adapter.setVideoMode!("smooth");
    expect(commands.filter((type) => type === "SET_VIDEO_MODE")).toHaveLength(3);
    adapter.setVolume?.(0.5);
    await vi.waitFor(() => expect(commands).toContain("SET_VOLUME"));

    const connect = hostMessages.find((value) => (value as {type?: string}).type ===
      "GAME_RUNTIME_TYRANOSCRIPT_CONNECT") as ConnectEnvelope;
    const activeRuntimePort = runtimePort as FakePort | null;
    if (!activeRuntimePort) {throw new Error("test runtime port unavailable");}
    const shortcuts = vi.fn();
    await adapter.setHostShortcutPolicy!({menu: "KeyM", pause: false}, shortcuts);
    const shortcut = eventEnvelope(connect, "HOST_SHORTCUT", {shortcut: "MENU"});
    for (const message of [{...shortcut, nonce: "foreign"}, {...shortcut, sessionId: "foreign"},
      {...shortcut, body: {shortcut: "UNKNOWN"}}, {...shortcut, body: {shortcut: "MENU", extra: true}}]) {
      activeRuntimePort.postMessage(message);
    }
    activeRuntimePort.postMessage(shortcut);
    await vi.waitFor(() => expect(shortcuts).toHaveBeenCalledExactlyOnceWith("MENU"));
    activeRuntimePort.postMessage(eventEnvelope(connect, "EXIT_REQUESTED", {}));
    activeRuntimePort.postMessage(eventEnvelope(connect, "EXIT_REQUESTED", {}));
    await vi.waitFor(() => expect(exits).toHaveBeenCalledTimes(1));
    expect(adapter.getCheckpointAvailability()).toEqual({available: false, blocker: "BUSY"});

    try {
      expect(frame.getAttribute("sandbox")?.split(/\s+/u)).toContain("allow-modals");
    } finally {
      await adapter.exit();
    }
    activeRuntimePort.postMessage(shortcut);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(shortcuts).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(frame.src).toBe("about:blank");
  });

  it("connects when the isolated content bridge is ready", async () => {
    vi.stubGlobal("MessageChannel", FakeMessageChannel);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, {status: 204})));
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const runtimeWindow = frame.contentWindow;
    if (!runtimeWindow) {throw new Error("test iframe unavailable");}
    vi.spyOn(runtimeWindow, "postMessage").mockImplementation(((message: unknown, _origin?: string, transfer?: Transferable[]) => {
      if ((message as {type?: string}).type !== "GAME_RUNTIME_TYRANOSCRIPT_CONNECT") {return;}
      const connect = message as ConnectEnvelope;
      const port = transfer?.[0] as unknown as FakePort;
      port.onmessage = (event) => {
        const request = event.data as RequestEnvelope;
        port.postMessage(commandResult(request));
      };
      port.start();
      queueMicrotask(() => port.postMessage(eventEnvelope(connect, "READY", {
        checkpointAvailable: true, engine: "TYRANOSCRIPT",
      })));
    }) as typeof runtimeWindow.postMessage);
    const mounting = mountTyranoScript(runtimeConfig(), frame, null);

    dispatchRuntimeMessage(runtimeWindow, {
      protocolVersion: 1, type: "GAME_RUNTIME_TYRANOSCRIPT_BRIDGE_READY",
    });
    const adapter = await mounting;
    await adapter.exit();
  });

  it("reconnects after a game reload, reapplies controls and keeps new checkpoints usable", async () => {
    vi.stubGlobal("MessageChannel", FakeMessageChannel);
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const runtimeWindow = frame.contentWindow!;
    const connections: {identity: ConnectEnvelope; port: FakePort; requests: RequestEnvelope[]}[] = [];
    let holdCheckpoint = false;
    vi.spyOn(runtimeWindow, "postMessage").mockImplementation(((message: unknown, _origin?: string, transfer?: Transferable[]) => {
      const identity = message as ConnectEnvelope;
      const port = transfer?.[0] as unknown as FakePort;
      const connection = {identity, port, requests: [] as RequestEnvelope[]};
      connections.push(connection);
      port.onmessage = event => {
        const request = event.data as RequestEnvelope;
        connection.requests.push(request);
        if (request.type === "CHECKPOINT" && holdCheckpoint) return;
        port.postMessage(commandResult(request));
      };
      queueMicrotask(() => port.postMessage(eventEnvelope(identity, "READY", {
        checkpointAvailable: true, engine: "TYRANOSCRIPT",
      })));
    }) as typeof runtimeWindow.postMessage);
    const ready = () => dispatchRuntimeMessage(runtimeWindow, {
      protocolVersion: 1, type: "GAME_RUNTIME_TYRANOSCRIPT_BRIDGE_READY",
    });
    const textHook = {version: 1 as const, fontPriority: true, speakers: {あかね: "茜"}, byId: {}, byText: {こんにちは: "你好"}};
    const mounting = mountTyranoScript(runtimeConfig(), frame, Uint8Array.of(1), undefined, {textHook});
    ready();
    const adapter = await mounting;
    try {
      expect(connections[0].requests).toContainEqual(expect.objectContaining({type: "SET_TEXT_HOOK", body: {textHook}}));
      await adapter.setHostShortcutPolicy!({menu: "KeyM", pause: false}, vi.fn());
      await adapter.setInputFilter!(null);
      await adapter.getTouchGamepad?.()?.setEnabled(false);
      await adapter.setVideoMode!("pixel");
      await adapter.setVolume!(0.25);
      await adapter.pause();
      window.dispatchEvent(new MessageEvent("message", {source: runtimeWindow, origin: "https://foreign.example",
        data: {protocolVersion: 1, type: "GAME_RUNTIME_TYRANOSCRIPT_BRIDGE_READY"}}));
      dispatchRuntimeMessage(window, {protocolVersion: 1, type: "GAME_RUNTIME_TYRANOSCRIPT_BRIDGE_READY"});
      expect(connections).toHaveLength(1);
      ready();
      await vi.waitFor(() => expect(connections).toHaveLength(2));
      expect(connections[0].port.peer?.closed).toBe(true);
      expect(connections[1].identity.nonce).not.toBe(connections[0].identity.nonce);
      await vi.waitFor(() => expect(connections[1].requests).toEqual(expect.arrayContaining([
        expect.objectContaining({type: "SET_TEXT_HOOK", body: {textHook}}),
        expect.objectContaining({type: "SET_HOST_SHORTCUT_POLICY", body: {policy: {menu: "KeyM", pause: false}}}),
        expect.objectContaining({type: "SET_INPUT_FILTER", body: {policy: null}}),
        expect.objectContaining({type: "SET_TOUCH_GAMEPAD", body: {enabled: false, stickMode: "FLOATING"}}),
        expect.objectContaining({type: "SET_VIDEO_MODE", body: {mode: "pixel"}}),
        expect.objectContaining({type: "SET_VOLUME", body: {value: 0.25}}),
        expect.objectContaining({type: "PAUSE"}),
      ])));
      expect(connections[1].requests.some(request => request.type === "RESTORE")).toBe(false);
      await adapter.resume();
      holdCheckpoint = true;
      const interrupted = expect(adapter.checkpoint()).rejects.toThrow("TYRANOSCRIPT_RUNTIME_RELOADED");
      await vi.waitFor(() => expect(connections[1].requests.some(request => request.type === "CHECKPOINT")).toBe(true));
      const queued = expect(adapter.screenshot()).rejects.toThrow("TYRANOSCRIPT_RUNTIME_RELOADED");
      ready();
      await Promise.all([interrupted, queued]);
      holdCheckpoint = false;
      await expect(adapter.checkpoint()).resolves.toMatchObject({format: "tyranoscript-snapshot-v1"});
      expect(connections).toHaveLength(3);
      expect(connections[2].requests.some(request => request.type === "RESTORE" || request.type === "PAUSE")).toBe(false);
    } finally {
      await adapter.exit();
    }
    ready();
    expect(connections).toHaveLength(3);
  });

  it("scopes patched checkpoints to overlayRoot and fails closed on cross-scheme restore", async () => {
    vi.stubGlobal("MessageChannel", FakeMessageChannel);
    const receivedRestores: string[] = [];
    const mountWith = async (overlayRoot: string | null, restorePayload: Uint8Array | null) => {
      const frame = document.createElement("iframe");
      document.body.append(frame);
      const runtimeWindow = frame.contentWindow!;
      vi.spyOn(runtimeWindow, "postMessage").mockImplementation(((message: unknown, _origin?: string, transfer?: Transferable[]) => {
        if ((message as {type?: string}).type !== "GAME_RUNTIME_TYRANOSCRIPT_CONNECT") {return;}
        const connect = message as ConnectEnvelope;
        const port = transfer?.[0] as unknown as FakePort;
        port.onmessage = (event) => {
          const request = event.data as RequestEnvelope;
          if (request.type === "RESTORE") {
            receivedRestores.push(new TextDecoder().decode(new Uint8Array(request.body.data as ArrayBuffer)));
          }
          port.postMessage(commandResult(request));
        };
        port.start();
        queueMicrotask(() => port.postMessage(eventEnvelope(connect, "READY", {
          checkpointAvailable: true, engine: "TYRANOSCRIPT",
        })));
      }) as typeof runtimeWindow.postMessage);
      const mounting = mountTyranoScript(
        {...runtimeConfig(), ...(overlayRoot ? {overlayRoot} : {})},
        frame,
        restorePayload,
      );
      dispatchRuntimeMessage(runtimeWindow, {protocolVersion: 1, type: "GAME_RUNTIME_TYRANOSCRIPT_BRIDGE_READY"});
      return mounting;
    };

    const patchedAdapter = await mountWith(".retrom/patches/chs", null);
    const patchedSave = await patchedAdapter.checkpoint();
    expect(JSON.parse(new TextDecoder().decode(patchedSave.bytes))).toEqual({
      schemaVersion: 1,
      overlayRoot: ".retrom/patches/chs",
    });
    await patchedAdapter.exit();

    const restoredPatched = await mountWith(".retrom/patches/chs", patchedSave.bytes);
    expect(receivedRestores.at(-1)).toBe("{\"schemaVersion\":1}");
    await restoredPatched.exit();

    await expect(mountWith(null, patchedSave.bytes)).rejects.toThrow("TYRANOSCRIPT_CHECKPOINT_RESTORE_FAILED");
    await expect(mountWith(".retrom/patches/other", patchedSave.bytes)).rejects.toThrow("TYRANOSCRIPT_CHECKPOINT_RESTORE_FAILED");
    const originalBytes = new TextEncoder().encode("{\"schemaVersion\":1}");
    await expect(mountWith(".retrom/patches/chs", originalBytes)).rejects.toThrow("TYRANOSCRIPT_CHECKPOINT_RESTORE_FAILED");
  });
});

type ConnectEnvelope = {
  nonce: string;
  protocolVersion: number;
  sessionId: string;
};

type RequestEnvelope = ConnectEnvelope & {
  body: Record<string, unknown>;
  requestId: number;
  type: string;
};

function eventEnvelope(connect: ConnectEnvelope, type: string, body: Record<string, unknown>) {
  return {
    body, nonce: connect.nonce, protocolVersion: 1, requestId: 0, sessionId: connect.sessionId, type,
  };
}

function commandResult(request: RequestEnvelope) {
  const bodies: Record<string, Record<string, unknown>> = {
    CHECKPOINT: {
      data: Uint8Array.of(123, 34, 115, 99, 104, 101, 109, 97, 86, 101, 114, 115, 105, 111, 110, 34, 58, 49, 125).buffer,
      format: "tyranoscript-snapshot-v1",
    },
    PROBE: {checkpointAvailable: true, continuousFrames: 320},
    SCREENSHOT: {data: Uint8Array.of(255, 216, 255, 217).buffer, mediaType: "image/jpeg"},
  };
  const types: Record<string, string> = {
    SET_INPUT_FILTER: "SET_INPUT_FILTER_RESULT",
    SET_TEXT_HOOK: "SET_TEXT_HOOK_RESULT",
    SET_TOUCH_GAMEPAD: "SET_TOUCH_GAMEPAD_RESULT",
    SET_HOST_SHORTCUT_POLICY: "SET_HOST_SHORTCUT_POLICY_RESULT",
    CHECKPOINT: "CHECKPOINT_RESULT", CLEANUP: "CLEANUP_RESULT", PAUSE: "PAUSE_RESULT",
    PROBE: "PROBE_RESULT", RESTORE: "RESTORE_RESULT", RESUME: "RESUME_RESULT",
    SET_VIDEO_MODE: "SET_VIDEO_MODE_RESULT", SCREENSHOT: "SCREENSHOT_RESULT", SET_VOLUME: "SET_VOLUME_RESULT",
  };
  return {
    body: bodies[request.type] ?? {}, nonce: request.nonce, protocolVersion: 1,
    requestId: request.requestId, sessionId: request.sessionId, type: types[request.type],
  };
}

function dispatchRuntimeMessage(source: Window, data: Record<string, unknown>) {
  window.dispatchEvent(new MessageEvent("message", {
    data, origin: "https://runtime.example", source,
  }));
}

function runtimeConfig(): TyranoScriptParameters {
  return {
    sessionId: "01990000-0000-7000-8000-000000000001",
    uniqueOrigin: "https://runtime.example",
  };
}

class FakePort {
  onmessage: ((event: MessageEvent) => void) | null = null;
  peer: FakePort | null = null;
  closed = false;

  postMessage(value: unknown) {
    const peer = this.peer;
    if (!this.closed && peer && !peer.closed) {queueMicrotask(() => peer.onmessage?.({data: value} as MessageEvent));}
  }
  start() {}
  close() {this.closed = true;}
}

class FakeMessageChannel {
  readonly port1 = new FakePort();
  readonly port2 = new FakePort();

  constructor() {
    this.port1.peer = this.port2;
    this.port2.peer = this.port1;
  }
}
