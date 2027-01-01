import {mountCheckpointCore} from "../provider/checkpoint-core.js";
import {abi, contractSha256} from "../content-io/identity.js";
import {fileContentSource, type AdapterContentOptions} from "../provider/content-inputs.js";
import type {DolphinCore, DolphinModule} from "./core.js";
import type {MountedRuntimeAdapter} from "../internal-adapter.js";
import {loadDolphin, validDolphinCore, validDolphinModule, type DolphinLoader, type DolphinParameters} from "./core.js";

export async function mountDolphin(
  config: DolphinParameters,
  target: HTMLElement,
  frameWindow: Window,
  restorePayload: Uint8Array | null,
  reportFailure: (error: Error) => void,
  signal?: AbortSignal,
  loader: DolphinLoader = loadDolphin,
  content?: AdapterContentOptions,
): Promise<MountedRuntimeAdapter> {
  if (target.ownerDocument !== frameWindow.document ||
      (restorePayload && (restorePayload.byteLength < 1 || restorePayload.byteLength > 268435456))) {
    throw new Error("DOLPHIN_RUNTIME_CONFIG_INVALID");
  }
  signal?.throwIfAborted();
  const loaded = await loader(config, frameWindow, signal, content?.contentSession, content?.reportProgress);
  let activeCore: DolphinCore | undefined;
  const session = await mountCheckpointCore({
    start: async () => {
      if (!validDolphinModule(loaded.module)) {throw new Error("DOLPHIN_CORE_ABI_MISMATCH");}
      signal?.throwIfAborted();
      const started = await startDolphin(loaded.module, loaded.assets, config, target, restorePayload, reportFailure, signal, content);
      activeCore = started.core;
      return started;
    },
    closeModule: () => loaded.close(),
    checkpointFormat: "dolphin-state-v1",
    errorPrefix: "DOLPHIN",
    signal,
    setVolume: (core, value) => core.setVolume(value),
  });
  return {
    ...session,
    getDisplayAspectRatio: () => (config.options.system === "wii" ? 16 / 9 : 4 / 3),
    setVideoMode: async (mode) => {
      if (!session.getCanvas() || !activeCore) {throw new Error("DOLPHIN_RUNTIME_EXITED");}
      activeCore.setVideoMode(mode);
    },
  };
}

async function startDolphin(
  module: DolphinModule,
  assets: Readonly<Record<string, string>>,
  config: DolphinParameters,
  target: HTMLElement,
  restorePayload: Uint8Array | null,
  reportFailure: (error: Error) => void,
  signal?: AbortSignal,
  content?: AdapterContentOptions,
) {
  if (!content) {throw new Error("CONTENT_IO_ABI_MISMATCH");}
  signal?.throwIfAborted();
  const gamePolicy = content.contentSession.inputPolicy("game");
  const reader = await content.contentSession.open(fileContentSource(config.disc, gamePolicy), gamePolicy, signal);
  const abortReader = () => {void reader.close().catch(() => {});};
  signal?.addEventListener("abort", abortReader, {once: true});
  try {
    signal?.throwIfAborted();
    const core = await module.createRetromDolphin({
      disc: {sha256: config.disc.sha256, sizeBytes: config.disc.sizeBytes},
      content: {abi, contractSha256, disc: reader},
      options: config.options,
      assets,
      restorePayload: restorePayload?.slice() ?? null,
      target,
      onFailure: reportFailure,
      signal,
    });
    if (!validDolphinCore(core)) {throw new Error("DOLPHIN_CORE_ABI_MISMATCH");}
    return {core, reader};
  } catch (error) {
    await reader.close();
    throw error;
  } finally {
    signal?.removeEventListener("abort", abortReader);
  }
}
