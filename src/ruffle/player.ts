import type {AdapterContentOptions} from "../provider/content-inputs.js";
import {loadCoreAsset} from "../provider/core-assets.js";
import {awaitWithIdleTimeout, type StartupActivity} from "../provider/startup-watchdog.js";

export type RuffleAPI = {
  readonly hostAbi: string;
  readonly readyState: number;
  load(options: Record<string, unknown>): Promise<void>;
  suspend(): void;
  resume(): void;
  getCanvas(): HTMLCanvasElement | null;
  captureFrame(): Promise<Blob>;
  destroy(): void;
  volume: number;
};
export type RufflePlayer = HTMLElement & {ruffle(): RuffleAPI};
export type RuffleLoader = (base: string, frameWindow: Window, signal?: AbortSignal, content?: AdapterContentOptions) => Promise<RufflePlayer>;
type RuffleGlobal = {config?: Record<string, unknown>; newest(): {createPlayer(): RufflePlayer}};

const ruffleScriptAssetPath = "assets/ruffle/ruffle.js";
const ruffleScriptMaxBytes = 4 * 1024 * 1024;

function appendRuffleScript(scriptUrl: string, frameWindow: Window, signal?: AbortSignal) {
  const script = frameWindow.document.createElement("script");
  script.src = scriptUrl;
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) {return;}
      settled = true;
      signal?.removeEventListener("abort", aborted);
      script.onload = null; script.onerror = null;
      script.remove();
      if (error) {reject(error);} else {resolve();}
    };
    const aborted = () => finish(new DOMException("Aborted", "AbortError"));
    script.onload = () => finish(); script.onerror = () => finish(new Error("RUFFLE_CORE_LOAD_FAILED"));
    signal?.addEventListener("abort", aborted, {once: true});
    if (signal?.aborted) {aborted(); return;}
    frameWindow.document.head.append(script);
  });
}

export const loadRuffle: RuffleLoader = async (base, frameWindow, signal, content) => {
  const realm = frameWindow as Window & {RufflePlayer?: RuffleGlobal};
  if (realm.RufflePlayer) {throw new Error("RUFFLE_FRAME_ALREADY_USED");}
  Object.assign(realm, {RufflePlayer: {config: {polyfills: false, publicPath: base}}});
  const url = new URL("ruffle.js", base).href;
  if (content?.assetIndex[ruffleScriptAssetPath]) {
    const bytes = await loadCoreAsset(content, url, ruffleScriptAssetPath, ruffleScriptMaxBytes, signal, () => {
      content.startupActivity?.touch();
    });
    signal?.throwIfAborted();
    const blobUrl = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], {type: "text/javascript"}));
    try {await appendRuffleScript(blobUrl, frameWindow, signal);}
    finally {URL.revokeObjectURL(blobUrl);}
  } else {
    await awaitWithIdleTimeout(appendRuffleScript(url, frameWindow, signal), 30_000, "RUFFLE_CORE_LOAD_TIMEOUT",
      {host: frameWindow, activity: content?.startupActivity, signal});
  }
  signal?.throwIfAborted();
  const loaded = (frameWindow as Window & {RufflePlayer?: RuffleGlobal}).RufflePlayer;
  if (typeof loaded?.newest !== "function") {throw new Error("RUFFLE_CORE_ABI_MISMATCH");}
  return loaded.newest().createPlayer();
};

export async function waitReady(api: RuffleAPI, signal?: AbortSignal, activity?: StartupActivity, isTransferActive?: () => boolean) {
  let idleElapsedMs = 0;
  let lastTick = performance.now();
  while (api.readyState !== 2) {
    signal?.throwIfAborted();
    const now = performance.now();
    const busy = Boolean(activity?.busy || isTransferActive?.());
    if (busy) {idleElapsedMs = 0;} else {idleElapsedMs += Math.max(0, now - lastTick);}
    lastTick = now;
    if (idleElapsedMs >= 45_000) {throw new Error("RUFFLE_START_TIMEOUT");}
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
  signal?.throwIfAborted();
}

export async function boundedLoad(load: Promise<void>, signal?: AbortSignal, activity?: StartupActivity, host?: Pick<Window, "setTimeout" | "clearTimeout">) {
  await awaitWithIdleTimeout(load, 60_000, "RUFFLE_START_TIMEOUT", {host, activity, signal});
  signal?.throwIfAborted();
}
