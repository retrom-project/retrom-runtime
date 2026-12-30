import {mountCheckpointCore} from "../provider/checkpoint-core.js";
import {abi, contractSha256} from "../content-io/identity.js";
import {fileContentSource, materializeFileBytes, type AdapterContentOptions} from "../provider/content-inputs.js";
import type {Pcsx2BiosFile, Pcsx2BiosPayload, Pcsx2Core, Pcsx2Module} from "./core.js";
import type {MountedRuntimeAdapter} from "../internal-adapter.js";
import {loadPcsx2, validPcsx2Core, validPcsx2Module, type Pcsx2Loader, type Pcsx2Parameters} from "./core.js";

export async function mountPcsx2(
  config: Pcsx2Parameters,
  target: HTMLElement,
  frameWindow: Window,
  restorePayload: Uint8Array | null,
  reportFailure: (error: Error) => void,
  signal?: AbortSignal,
  loader: Pcsx2Loader = loadPcsx2,
  content?: AdapterContentOptions,
): Promise<MountedRuntimeAdapter> {
  if (target.ownerDocument !== frameWindow.document ||
      (restorePayload && (restorePayload.byteLength < 1 || restorePayload.byteLength > 268435456))) {
    throw new Error("PCSX2_RUNTIME_CONFIG_INVALID");
  }
  signal?.throwIfAborted();
  const loaded = await loader(config, frameWindow, signal, content?.contentSession, content?.reportProgress);
  let activeCore: Pcsx2Core | undefined;
  const session = await mountCheckpointCore({
    start: async () => {
      if (!validPcsx2Module(loaded.module)) {throw new Error("PCSX2_CORE_ABI_MISMATCH");}
      signal?.throwIfAborted();
      const started = await startPcsx2(loaded.module, loaded.assets, config, target, restorePayload, reportFailure, signal, content);
      activeCore = started.core;
      return started;
    },
    closeModule: () => loaded.close(),
    checkpointFormat: "pcsx2-state-v1",
    errorPrefix: "PCSX2",
    signal,
    touchGamepad: {layout: "PSP"},
    setVolume: (core, value) => core.setVolume(value),
  });
  return {
    ...session,
    getDisplayAspectRatio: () => 4 / 3,
    setVideoMode: async (mode) => {
      if (!session.getCanvas() || !activeCore) {throw new Error("PCSX2_RUNTIME_EXITED");}
      activeCore.setVideoMode(mode);
    },
  };
}

type Pcsx2BiosCompanionKey = "rom1" | "rom2" | "nvm" | "mec";

function classifyBiosFiles(files: readonly Pcsx2BiosFile[]): {
  primary: Pcsx2BiosFile;
  companions: Array<{key: Pcsx2BiosCompanionKey; file: Pcsx2BiosFile}>;
} {
  let primary: Pcsx2BiosFile | null = null;
  const seen = new Set<Pcsx2BiosCompanionKey>();
  const companions: Array<{key: Pcsx2BiosCompanionKey; file: Pcsx2BiosFile}> = [];
  for (const file of files) {
    const name = (file.virtualPath || file.logicalName).toLowerCase();
    if (name.endsWith(".bin")) {
      if (primary) {throw new Error("PCSX2_RUNTIME_CONFIG_INVALID");}
      primary = file;
      continue;
    }
    const dot = name.lastIndexOf(".");
    const ext = dot >= 0 ? name.slice(dot + 1) : "";
    if (ext === "rom1" || ext === "rom2" || ext === "nvm" || ext === "mec") {
      if (seen.has(ext)) {throw new Error("PCSX2_RUNTIME_CONFIG_INVALID");}
      seen.add(ext);
      companions.push({key: ext, file});
      continue;
    }
    throw new Error("PCSX2_RUNTIME_CONFIG_INVALID");
  }
  if (!primary) {throw new Error("PCSX2_BIOS_MISSING");}
  return {primary, companions};
}

async function startPcsx2(
  module: Pcsx2Module,
  assets: Readonly<Record<string, string>>,
  config: Pcsx2Parameters,
  target: HTMLElement,
  restorePayload: Uint8Array | null,
  reportFailure: (error: Error) => void,
  signal?: AbortSignal,
  content?: AdapterContentOptions,
) {
  if (!content) {throw new Error("CONTENT_IO_ABI_MISMATCH");}
  const {primary, companions} = classifyBiosFiles(config.bios);
  const externalPolicy = content.contentSession.inputPolicy("external");
  const biosBytes = await materializeFileBytes(content.contentSession, primary, externalPolicy, "FIRMWARE", signal);
  const bios: Pcsx2BiosPayload = {name: primary.logicalName, bytes: biosBytes};
  for (const companion of companions) {
    signal?.throwIfAborted();
    bios[companion.key] = await materializeFileBytes(content.contentSession, companion.file, externalPolicy, "FIRMWARE", signal);
  }
  signal?.throwIfAborted();
  const gamePolicy = content.contentSession.inputPolicy("game");
  const reader = await content.contentSession.open(fileContentSource(config.disc, gamePolicy), gamePolicy, signal);
  const abortReader = () => {void reader.close().catch(() => {});};
  signal?.addEventListener("abort", abortReader, {once: true});
  try {
    signal?.throwIfAborted();
    const core = await module.createRetromPcsx2({
      disc: {sha256: config.disc.sha256, sizeBytes: config.disc.sizeBytes},
      bios,
      content: {abi, contractSha256, disc: reader},
      options: config.options,
      assets,
      restorePayload: restorePayload?.slice() ?? null,
      target,
      onFailure: reportFailure,
      signal,
    });
    if (!validPcsx2Core(core)) {throw new Error("PCSX2_CORE_ABI_MISMATCH");}
    return {core, reader};
  } catch (error) {
    await reader.close();
    throw error;
  } finally {
    signal?.removeEventListener("abort", abortReader);
  }
}
