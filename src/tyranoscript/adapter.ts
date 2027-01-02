import {completeChannelReply} from "../provider/channel-reply.js";
import {BridgeAudioDiagnostics} from "../provider/bridge-audio-diagnostics.js";
import {BridgeNetworkDiagnostics} from "../provider/bridge-network-diagnostics.js";
import type {RuntimeHostShortcutV1, RuntimeTouchGamepadV1, RuntimeTouchStickModeV1, RuntimeTouchStickV1} from "../provider/module-api.js";
import type { CheckpointAvailability } from "../contract.js";
import type { MountedRuntimeAdapter, RuntimeExitReporter } from "../internal-adapter.js";
import type {RetromTextHookJson} from "../translation/text-hook.js";
import {nativeReadyDeadline, type NativeReadyOptions} from "../native-web/startup-timeout.js";
import type {TyranoScriptParameters} from "./parameters.js";

type Reply = {
  body: Record<string, unknown>;
  nonce: string;
  protocolVersion: number;
  requestId: number;
  sessionId: string;
  type: string;
};

type Pending = {
  reject: (error: Error) => void;
  resolve: (reply: Reply) => void;
  timer?: number;
  dispose?: () => void;
};

const protocolVersion = 1;
const bootstrapTimeoutMs = 30_000;
const readyTimeoutMs = 30_000;
const commandTimeoutMs = 30_000;
const restoreTimeoutMs = 60_000;
const maximumCheckpointBytes = 32 * 1024 * 1024;
const maximumScreenshotBytes = 2 * 1024 * 1024;

export async function mountTyranoScript(
  config: TyranoScriptParameters,
  frame: HTMLIFrameElement,
  restorePayload: Uint8Array | null,
  reportExitRequested: RuntimeExitReporter = () => undefined,
  options: NativeReadyOptions & {touchGamepadEnabled?: boolean; touchStickMode?: RuntimeTouchStickModeV1; textHook?: RetromTextHookJson} = {},
): Promise<MountedRuntimeAdapter> {
  const channel = new TyranoScriptChannel(config, reportExitRequested);
  let enabled = options.touchGamepadEnabled ?? true;
  let stickMode: RuntimeTouchStickModeV1 = options.touchStickMode ?? "FLOATING";
  const applyTouch = async (nextEnabled: boolean, nextStickMode: RuntimeTouchStickModeV1) => {
    const reply = await channel.request("SET_TOUCH_GAMEPAD", {enabled: nextEnabled, stickMode: nextStickMode});
    if (reply.type !== "SET_TOUCH_GAMEPAD_RESULT") {throw new Error("TYRANOSCRIPT_PROTOCOL_INVALID");}
    enabled = nextEnabled;
    stickMode = nextStickMode;
  };
  const touchStick: RuntimeTouchStickV1 = {
    getState: () => ({mode: stickMode}),
    setMode: mode => {
      if (mode !== "FIXED" && mode !== "FLOATING") {return Promise.reject(new Error("PLAYER_RUNTIME_CONTRACT_INVALID"));}
      return applyTouch(enabled, mode);
    },
  };
  const touchGamepad: RuntimeTouchGamepadV1 = {getState: () => ({enabled}), setEnabled: value => applyTouch(value, stickMode)};
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-pointer-lock allow-modals");
  frame.referrerPolicy = "no-referrer";
  try {
    await bootstrapFrame(config, frame, channel, options);
    const ready = await channel.ready(options);
    if (ready.engine !== "TYRANOSCRIPT") {throw new Error("TYRANOSCRIPT_ENGINE_MISMATCH");}
    if (options.textHook) {
      const reply = await channel.request("SET_TEXT_HOOK", {textHook: options.textHook});
      if (reply.type !== "SET_TEXT_HOOK_RESULT") {throw new Error("TYRANOSCRIPT_PROTOCOL_INVALID");}
    }
    if (restorePayload) {await channel.restore(restorePayload);}
    channel.startProbeLoop();
    await applyTouch(enabled, stickMode);
  } catch (error) {
    channel.close();
    frame.src = "about:blank";
    throw stableError(error, "TYRANOSCRIPT_RUNTIME_FAILED");
  }

  return {
    getTouchGamepad: () => touchGamepad,
    getTouchStick: () => touchStick,
    checkpoint: async () => ({ bytes: await channel.checkpoint(), format: "tyranoscript-snapshot-v1" }),
    exit: async () => {
      channel.stopProbeLoop();
      await channel.request("CLEANUP", {}, 5_000).catch(() => undefined);
      channel.close();
      frame.src = "about:blank";
    },
    getCanvas: () => null,
    getCheckpointAvailability: (): CheckpointAvailability => channel.checkpointAvailable()
      ? { available: true, blocker: null }
      : { available: false, blocker: "BUSY" },
    getFrameCount: () => channel.frames(),
    startAudioDiagnostics: () => channel.audioDiagnostics.start(),
    startNetworkDiagnostics: () => channel.networkDiagnostics.start(),
    setHostShortcutPolicy: async (policy, report) => {
      channel.reportHostShortcut = report;
      const reply = await channel.request("SET_HOST_SHORTCUT_POLICY", {policy}, 5_000);
      if (reply.type !== "SET_HOST_SHORTCUT_POLICY_RESULT") {throw new Error("TYRANOSCRIPT_PROTOCOL_INVALID");}
    },
    setInputFilter: async (policy) => {
      const reply = await channel.request("SET_INPUT_FILTER", {policy}, 5_000);
      if (reply.type !== "SET_INPUT_FILTER_RESULT") {throw new Error("TYRANOSCRIPT_PROTOCOL_INVALID");}
    },
    setInputMapping: async (mapping) => {
      const reply = await channel.request("SET_INPUT_MAPPING", {mapping}, 5_000);
      if (reply.type !== "SET_INPUT_MAPPING_RESULT") {throw new Error("TYRANOSCRIPT_PROTOCOL_INVALID");}
    },
    setPortRouting: async (routing) => {
      const reply = await channel.request("SET_PORT_ROUTING", {routing}, 5_000);
      if (reply.type !== "SET_PORT_ROUTING_RESULT") {throw new Error("TYRANOSCRIPT_PROTOCOL_INVALID");}
    },
    pause: async () => {await channel.request("PAUSE", {});},
    resume: async () => {await channel.request("RESUME", {});},
    screenshot: () => channel.screenshot(),
    setVideoMode: async (mode) => {
      const reply = await channel.request("SET_VIDEO_MODE", {mode});
      if (reply.type !== "SET_VIDEO_MODE_RESULT") {throw new Error("TYRANOSCRIPT_PROTOCOL_INVALID");}
    },
    setVolume: async (value) => {await channel.request("SET_VOLUME", {value});},
  };
}

class TyranoScriptChannel {
  reportHostShortcut: ((shortcut: RuntimeHostShortcutV1) => void) | null = null;
  readonly audioDiagnostics = new BridgeAudioDiagnostics((type, body) => this.request(type, body));
  readonly networkDiagnostics = new BridgeNetworkDiagnostics((type, body) => this.request(type, body));
  disposeBootstrap: () => void = () => undefined;
  private nonce = randomNonce();
  private messageChannel: MessageChannel;
  private readonly controls = new Map<string, Record<string, unknown>>();
  private replayControls = false;
  private connected = false;
  private closed = false;
  private lastRequestId = 0;
  private pending: Pending | null = null;
  private requestTail: Promise<void> = Promise.resolve();
  private readyValue: {checkpointAvailable: boolean; engine: string} | null = null;
  private readyWaiter: Pending | null = null;
  private available = false;
  private exitReported = false;
  private frameCount = 0;
  private probeTimer: number | null = null;

  constructor(
    private readonly config: TyranoScriptParameters,
    private readonly reportExitRequested: RuntimeExitReporter,
  ) {
    this.messageChannel = this.openChannel();
  }

  private openChannel() {
    const channel = new MessageChannel();
    channel.port1.onmessage = (event) => this.receive(event.data);
    channel.port1.start();
    return channel;
  }

  connect(target: Window) {
    if (this.closed) {throw new Error("TYRANOSCRIPT_CHANNEL_CLOSED");}
    if (this.connected) {
      // A native return-to-title reload creates a new bridge in the same frame.
      this.messageChannel.port1.close();
      this.nonce = randomNonce();
      this.messageChannel = this.openChannel();
      this.readyValue = null;
      this.available = false;
      this.frameCount = 0;
      this.replayControls = true;
      if (this.pending) {
        const pending = this.pending;
        this.pending = null;
        window.clearTimeout(pending.timer);
        pending.reject(new Error("TYRANOSCRIPT_RUNTIME_RELOADED"));
      }
    }
    this.connected = true;
    target.postMessage({
      nonce: this.nonce,
      parentOrigin: window.location.origin,
      protocolVersion,
      sessionId: this.config.sessionId,
      type: "GAME_RUNTIME_TYRANOSCRIPT_CONNECT",
    }, this.config.uniqueOrigin, [this.messageChannel.port2]);
  }

  ready(options: NativeReadyOptions = {}) {
    if (this.readyValue) {return Promise.resolve(this.readyValue);}
    return new Promise<{checkpointAvailable: boolean; engine: string}>((resolve, reject) => {
      const dispose = nativeReadyDeadline(options, error => {
        if (this.readyWaiter) {
          this.readyWaiter = null;
          reject(error);
        }
      }, {milliseconds: readyTimeoutMs, code: "TYRANOSCRIPT_RUNTIME_TIMEOUT"});
      this.readyWaiter = {
        dispose,
        reject,
        resolve: (reply) => resolve(readReady(reply.body)),
      };
    });
  }

  request(type: string, body: Record<string, unknown>, timeoutMs = commandTimeoutMs) {
    if (!this.connected || this.closed) {return Promise.reject(new Error("TYRANOSCRIPT_CHANNEL_CLOSED"));}
    const nonce = this.nonce;
    const operation = this.requestTail.then(async () => {
      if (nonce !== this.nonce) {throw new Error("TYRANOSCRIPT_RUNTIME_RELOADED");}
      const reply = await this.sendRequest(type, body, timeoutMs);
      if (["SET_HOST_SHORTCUT_POLICY", "SET_INPUT_FILTER", "SET_INPUT_MAPPING", "SET_PORT_ROUTING", "SET_TEXT_HOOK", "SET_TOUCH_GAMEPAD", "SET_VIDEO_MODE", "SET_VOLUME", "PAUSE", "RESUME"].includes(type)) {
        if (type === "PAUSE" || type === "RESUME") {this.controls.delete(type === "PAUSE" ? "RESUME" : "PAUSE");}
        this.controls.set(type, body);
      }
      return reply;
    });
    this.requestTail = operation.then(() => undefined, () => undefined);
    return operation;
  }

  async checkpoint() {
    const reply = await this.request("CHECKPOINT", {});
    if (reply.type !== "CHECKPOINT_RESULT" || reply.body.format !== "tyranoscript-snapshot-v1") {
      throw new Error("TYRANOSCRIPT_CHECKPOINT_CREATE_FAILED");
    }
    const bytes = readBytes(reply.body.data, maximumCheckpointBytes, "TYRANOSCRIPT_CHECKPOINT_CREATE_FAILED");
    return bindCheckpointOverlay(bytes, this.config.overlayRoot ?? null);
  }

  async restore(payload: Uint8Array) {
    if (!payload.byteLength || payload.byteLength > maximumCheckpointBytes) {
      throw new Error("TYRANOSCRIPT_CHECKPOINT_RESTORE_FAILED");
    }
    const unwrapped = verifyCheckpointOverlay(payload, this.config.overlayRoot ?? null);
    const data = unwrapped.slice().buffer;
    const reply = await this.request("RESTORE", {data}, restoreTimeoutMs);
    if (reply.type !== "RESTORE_RESULT" || Object.keys(reply.body).length !== 0) {
      throw new Error("TYRANOSCRIPT_CHECKPOINT_RESTORE_FAILED");
    }
  }

  async screenshot() {
    const reply = await this.request("SCREENSHOT", {});
    const mediaType = reply.body.mediaType;
    if (reply.type !== "SCREENSHOT_RESULT" || (mediaType !== "image/jpeg" && mediaType !== "image/png")) {
      throw new Error("PLAYER_SCREENSHOT_UNAVAILABLE");
    }
    const bytes = readBytes(reply.body.data, maximumScreenshotBytes, "PLAYER_SCREENSHOT_UNAVAILABLE");
    return new Blob([bytes], {type: mediaType});
  }

  checkpointAvailable() {return this.available && !this.closed;}
  frames() {return this.frameCount;}

  startProbeLoop() {
    const probe = async () => {
      try {
        const reply = await this.request("PROBE", {}, 5_000);
        if (reply.type === "PROBE_RESULT") {this.updateProbe(reply.body);}
      } catch { /* The next poll or the host exit path will settle the runtime. */ }
    };
    void probe();
    this.probeTimer = window.setInterval(() => {void probe();}, 250);
  }

  stopProbeLoop() {
    if (this.probeTimer !== null) {window.clearInterval(this.probeTimer);}
    this.probeTimer = null;
  }

  close() {
    if (this.closed) {return;}
    this.closed = true;
    this.disposeBootstrap();
    this.controls.clear();
    this.audioDiagnostics.stop();
    this.networkDiagnostics.stop();
    this.reportHostShortcut = null;
    this.available = false;
    this.stopProbeLoop();
    if (this.pending) {
      window.clearTimeout(this.pending.timer);
      this.pending.reject(new Error("TYRANOSCRIPT_CHANNEL_CLOSED"));
      this.pending = null;
    }
    if (this.readyWaiter) {
      this.readyWaiter.dispose?.();
      if (this.readyWaiter.timer !== undefined) {window.clearTimeout(this.readyWaiter.timer);}
      this.readyWaiter.reject(new Error("TYRANOSCRIPT_CHANNEL_CLOSED"));
      this.readyWaiter = null;
    }
    this.messageChannel.port1.close();
  }

  private sendRequest(type: string, body: Record<string, unknown>, timeoutMs: number) {
    if (this.closed || this.pending) {return Promise.reject(new Error("TYRANOSCRIPT_PROTOCOL_INVALID"));}
    const requestId = ++this.lastRequestId;
    return new Promise<Reply>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending = null;
        reject(new Error("TYRANOSCRIPT_RUNTIME_TIMEOUT"));
      }, timeoutMs);
      this.pending = {reject, resolve, timer};
      this.messageChannel.port1.postMessage({
        body, nonce: this.nonce, protocolVersion, requestId, sessionId: this.config.sessionId, type,
      });
    });
  }

  private receive(value: unknown) {
    if (this.closed) {return;}
    const reply = readReply(value, this.config.sessionId, this.nonce);
    if (!reply) {return;}
    if (reply.requestId === 0) {this.receiveEvent(reply); return;}
    if (!this.pending || reply.requestId !== this.lastRequestId) {return;}
    const pending = this.pending;
    this.pending = null;
    completeChannelReply({resolve: pending.resolve, reject: pending.reject, timer: pending.timer!}, reply, "TYRANOSCRIPT_RUNTIME_FAILED");
  }

  private receiveEvent(reply: Reply) {
    if (reply.type === "HOST_SHORTCUT" && Object.keys(reply.body).join(",") === "shortcut" &&
      (reply.body.shortcut === "MENU" || reply.body.shortcut === "PAUSE")) {
      this.reportHostShortcut?.(reply.body.shortcut);
    } else if (reply.type === "READY") {
      const ready = readReady(reply.body);
      this.readyValue = ready;
      this.available = ready.checkpointAvailable;
      if (this.replayControls) {
        this.replayControls = false;
        for (const [type, body] of this.controls) {
          void this.request(type, body).catch(() => {this.available = false;});
        }
      }
      if (this.readyWaiter) {
        const waiter = this.readyWaiter;
        this.readyWaiter = null;
        waiter.dispose?.();
        if (waiter.timer !== undefined) {window.clearTimeout(waiter.timer);}
        waiter.resolve(reply);
      }
    } else if (reply.type === "CHECKPOINT_AVAILABILITY" && ownKeys(reply.body, ["available"])) {
      this.available = reply.body.available === true;
    } else if (reply.type === "EXIT_REQUESTED" && Object.keys(reply.body).length === 0) {
      this.available = false;
      if (!this.exitReported) {
        this.exitReported = true;
        this.reportExitRequested();
      }
    }
  }

  private updateProbe(body: Record<string, unknown>) {
    const keys = Object.keys(body);
    const valid = keys.every(key =>
      key === "checkpointAvailable" || key === "continuousFrames" ||
      key === "audioDiagnostics" || key === "networkDiagnostics",
    );
    if (!valid || typeof body.checkpointAvailable !== "boolean" || !Number.isSafeInteger(body.continuousFrames) ||
      Number(body.continuousFrames) < 0) {return;}
    this.available = body.checkpointAvailable;
    this.frameCount = Number(body.continuousFrames);
    if ("audioDiagnostics" in body) {this.audioDiagnostics.update(body.audioDiagnostics);}
    if ("networkDiagnostics" in body) {this.networkDiagnostics.update(body.networkDiagnostics);}
  }
}

async function bootstrapFrame(
  config: TyranoScriptParameters,
  frame: HTMLIFrameElement,
  channel: TyranoScriptChannel,
  options: NativeReadyOptions = {},
) {
  const contentWindow = frame.contentWindow;
  if (!contentWindow) {throw new Error("PLAYER_FRAME_UNAVAILABLE");}
  const runtimeWindow: Window = contentWindow;
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const disposeDeadline = nativeReadyDeadline(options, error => finish(error),
      {milliseconds: bootstrapTimeoutMs, code: "TYRANOSCRIPT_BOOTSTRAP_TIMEOUT"});
    channel.disposeBootstrap = () => {
      disposeDeadline();
      window.removeEventListener("message", receive, true);
    };
    function finish(error?: Error) {
      if (settled) {return;}
      settled = true;
      disposeDeadline();
      if (error) {channel.disposeBootstrap(); reject(error);} else {resolve();}
    }
    function receive(event: MessageEvent) {
      if (event.source !== runtimeWindow || event.origin !== config.uniqueOrigin ||
        !event.data || typeof event.data !== "object") {return;}
      if (bridgeReady(event.data)) {channel.connect(runtimeWindow); finish();}
    }
    window.addEventListener("message", receive, true);
  });
}

function bridgeReady(value: Record<string, unknown>) {
  return ownKeys(value, ["protocolVersion", "type"]) && value.protocolVersion === protocolVersion &&
    value.type === "GAME_RUNTIME_TYRANOSCRIPT_BRIDGE_READY";
}

function readReply(value: unknown, sessionId: string, nonce: string): Reply | null {
  if (!ownKeys(value, ["body", "nonce", "protocolVersion", "requestId", "sessionId", "type"]) ||
    value.protocolVersion !== protocolVersion || value.sessionId !== sessionId || value.nonce !== nonce ||
    !Number.isSafeInteger(value.requestId) || Number(value.requestId) < 0 || typeof value.type !== "string" ||
    !value.body || typeof value.body !== "object" || Array.isArray(value.body)) {return null;}
  return value as Reply;
}

function readReady(body: Record<string, unknown>) {
  if (!ownKeys(body, ["checkpointAvailable", "engine"]) || body.engine !== "TYRANOSCRIPT" ||
    typeof body.checkpointAvailable !== "boolean") {throw new Error("TYRANOSCRIPT_PROTOCOL_INVALID");}
  return {checkpointAvailable: body.checkpointAvailable, engine: body.engine};
}

function readBytes(value: unknown, maximum: number, code: string) {
  if (!(value instanceof ArrayBuffer) || !value.byteLength || value.byteLength > maximum) {throw new Error(code);}
  return new Uint8Array(value).slice();
}

function ownKeys(value: unknown, expected: string[]): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {return false;}
  const actual = Object.keys(value).sort();
  const sorted = [...expected].sort();
  return actual.length === sorted.length && actual.every((key, index) => key === sorted[index]);
}

function randomNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
}

function bindCheckpointOverlay(bytes: Uint8Array, overlayRoot: string | null): Uint8Array {
  if (!overlayRoot) {return bytes;}
  let parsed: unknown;
  try {parsed = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(bytes));}
  catch {throw new Error("TYRANOSCRIPT_CHECKPOINT_CREATE_FAILED");}
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("TYRANOSCRIPT_CHECKPOINT_CREATE_FAILED");
  }
  const encoded = new TextEncoder().encode(JSON.stringify({...(parsed as Record<string, unknown>), overlayRoot}));
  if (!encoded.byteLength || encoded.byteLength > maximumCheckpointBytes) {
    throw new Error("TYRANOSCRIPT_CHECKPOINT_CREATE_FAILED");
  }
  return encoded;
}

function verifyCheckpointOverlay(payload: Uint8Array, overlayRoot: string | null): Uint8Array {
  let parsed: unknown;
  try {parsed = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(payload));}
  catch {
    if (overlayRoot) {throw new Error("TYRANOSCRIPT_CHECKPOINT_RESTORE_FAILED");}
    return payload;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    if (overlayRoot) {throw new Error("TYRANOSCRIPT_CHECKPOINT_RESTORE_FAILED");}
    return payload;
  }
  const record = parsed as Record<string, unknown>;
  const savedOverlay = record.overlayRoot === undefined ? null : record.overlayRoot;
  if (savedOverlay !== overlayRoot) {throw new Error("TYRANOSCRIPT_CHECKPOINT_RESTORE_FAILED");}
  if (record.overlayRoot === undefined) {return payload;}
  const stripped = {...record};
  delete stripped.overlayRoot;
  return new TextEncoder().encode(JSON.stringify(stripped));
}

function stableError(error: unknown, fallback: string) {
  return error instanceof Error && /^TYRANOSCRIPT_[A-Z0-9_]+$/u.test(error.message) ? error : new Error(fallback);
}
