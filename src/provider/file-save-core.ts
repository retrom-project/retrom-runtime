import type {AdapterContentOptions} from "./content-inputs.js";
import type {MountedRuntimeAdapter, RuntimeExitReporter} from "../internal-adapter.js";
import type {RuntimeCheckpoint} from "../contract.js";
import {loadCoreModule} from "./core-module.js";
import {readCoreDiagnosticSnapshot} from "./core-diagnostic-snapshot.js";
import {installFrameTextDiagnostics, TextDiagnosticsCollector, type CoreTextSample} from "./text-diagnostics.js";
import {installGamepadCursor} from "./gamepad-cursor.js";
import {touchGamepadProfiles} from "./touch-gamepad-layout.js";
import type {IndexedProjectContent} from "./indexed-project-content.js";
export type FileSaveExport<S> = {
  snapshot?: S;
  files?: S;
  revision: string;
  screenshot?: Blob | "UNCHANGED";
  screenshotUnchanged?: boolean;
};
export type FileSaveGame<S> = {frames(): number; status(): {progress: boolean; revision: string; changed: boolean};
  acknowledge(revision: string): void | Promise<void>;
  export(): Promise<FileSaveExport<S>>;
  close(): Promise<void>; pause(): Promise<void>; resume(): Promise<void>; volume(value: number): void;
  size?(): {width: number; height: number};
  screenshot?(): Promise<Blob>;
  getDiagnosticSnapshot?(): unknown;
  diagnostics?(): unknown};
type FileSaveCore<S> = {abi: string; create(options: Record<string, unknown>): Promise<FileSaveGame<S>>};
type Options<S> = {parameters: {projectIndexURL: string; contentDigest: string; runtimeBaseURL: string};
  target: HTMLElement; frameWindow: Window; restore: Uint8Array | null; content: AdapterContentOptions; reportExit: RuntimeExitReporter;
  identity: string; project: IndexedProjectContent; abi: string; prefix: string; displayName: string;
  assetDirectory: string; assets: string[]; entry: string; registration: string;
  assetArguments: Record<string, string>; coreOptions: Record<string, unknown>;
  sharedAssets?: Readonly<Record<string, string>>;
  textDiagnostics?: TextDiagnosticsCollector;
  onDispose?: () => void;
  gamepadProtocol?: "mouse" | "pointer" | null;
  touchGamepad?: MountedRuntimeAdapter["touchGamepad"];
  saveDataKind?: "PROGRESS" | "STORAGE";
  snapshotKey?: "snapshot" | "files";
  initialSize?: {width: number; height: number};
  resolveAssets?: (
    files: readonly {path: string; sizeBytes: number}[],
    readFile: IndexedProjectContent["read"],
  ) => Promise<{assetDirectory: string; runtimeBaseURL: string}> | {assetDirectory: string; runtimeBaseURL: string};
  codec: {format: string; encode(snapshot: S, identity: string): Uint8Array; decode(bytes: Uint8Array, identity: string): S}};
/** One lifecycle for cores exposing native-file progress and host-owned persistence. */
export async function mountFileSaveCore<S>(options: Options<S>): Promise<MountedRuntimeAdapter> {
  const {parameters, target, frameWindow, restore, content, reportExit, identity} = options;
  const project = options.project;
  let snapshot: S | null;
  try {snapshot = restore ? options.codec.decode(restore, identity) : null;}
  catch (error) {await project.close(); throw error;}
  let module: Awaited<ReturnType<typeof loadCoreModule>> | undefined, game: FileSaveGame<S> | undefined;
  let cursor: ReturnType<typeof installGamepadCursor> | undefined, stopped = false, exiting = false;
  let aspectRatio: number | null = null;
  let acknowledgedRevision: string | null = null;
  const captures = new Map<string, string>();
  const canvas = createCanvas(frameWindow, options.displayName, options.initialSize);
  const {textDiagnostics, uninstallTextDiagnostics, readTextDiagnostics} = setupTextDiagnostics(frameWindow, options.textDiagnostics);
  const focusCanvas = () => {
    if (!hasFocusedSiblingEditable(canvas)) {canvas.focus({preventScroll: true});}
  };
  canvas.addEventListener("pointerdown", focusCanvas, true);
  const active = () => {if (stopped || !game) {throw new Error(`${options.prefix}_RUNTIME_STOPPED`);} return game;};
  const screenshot = () => game?.screenshot ? game.screenshot() : canvasPng(canvas);
  let closing: Promise<void> | undefined;
  const exit = () => closing ??= (async () => {
    stopped = true; uninstallTextDiagnostics(); options.onDispose?.(); cursor?.dispose();
    canvas.removeEventListener("pointerdown", focusCanvas, true);
    content.signal?.removeEventListener("abort", abort);
    const results = await Promise.allSettled([project.close(), game?.close()]);
    module?.close(); canvas.remove();
    for (const result of results) {if (result.status === "rejected") {throw result.reason;}}
  })();
  const abort = () => {void exit().catch(error => content.onFailure?.(error as Error));};
  const onSize = (width: number, height: number) => {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {return;}
    const w = Math.round(width), h = Math.round(height);
    aspectRatio = w / h;
    canvas.dataset.logicalWidth = String(w);
    canvas.dataset.logicalHeight = String(h);
    canvas.dataset.retromDisplaySize = `${w}x${h}`;
    const EventCtor = (frameWindow as Window & {Event?: typeof Event}).Event ?? Event;
    frameWindow.dispatchEvent(new EventCtor("resize"));
  };
  const checkpoint = async (): Promise<RuntimeCheckpoint> => {
    const captured = await active().export();
    const payload = extractPayload(captured, options.snapshotKey ?? "snapshot", options.prefix);
    const bytes = options.codec.encode(payload, identity);
    captures.set(await digest(bytes), captured.revision);
    if (captures.size > 32) {captures.delete(captures.keys().next().value!);}
    const screenshotValue = checkpointScreenshotValue(captured);
    return {
      bytes,
      format: options.codec.format,
      ...(screenshotValue !== undefined ? {screenshot: screenshotValue} : {}),
    };
  };
  const onExit = () => {
    if (exiting || stopped) {return;} exiting = true;
    void (async () => {
      const status = game?.status();
      const pending = Boolean(status?.progress && status?.changed && status.revision !== acknowledgedRevision);
      const saved = pending ? await checkpoint() : null;
      const image = !saved || saved.screenshot === "UNCHANGED"
        ? null
        : saved.screenshot ?? await screenshot();
      reportExit(saved ? {checkpoint: saved, screenshot: image} : undefined);
    })().catch(error => content.onFailure?.(error as Error));
  };
  try {
    content.signal?.throwIfAborted();
    const loadModule = (assetDirectory: string, runtimeBaseURL: string) =>
      loadCoreModule({
        content, runtimeBaseURL, assetDirectory, files: options.assets, entry: options.entry,
        registration: options.registration, maximum: 128 * 1024 * 1024, window: frameWindow, signal: content.signal,
        report: content.reportProgress, sharedAssets: options.sharedAssets,
      }).then(loaded => {module = loaded; return loaded;});
    let files: Awaited<ReturnType<IndexedProjectContent["project"]>>;
    let syncClientURL: string | undefined;
    if (options.resolveAssets) {
      files = await project.project(parameters.projectIndexURL, parameters.contentDigest);
      const resolved = await options.resolveAssets(files, project.read);
      content.signal?.throwIfAborted();
      [, syncClientURL] = await Promise.all([
        loadModule(resolved.assetDirectory, resolved.runtimeBaseURL),
        resolveSyncClient(project, content, parameters.runtimeBaseURL),
      ]);
    } else {
      [files, , syncClientURL] = await Promise.all([
        project.project(parameters.projectIndexURL, parameters.contentDigest),
        loadModule(options.assetDirectory, parameters.runtimeBaseURL),
        resolveSyncClient(project, content, parameters.runtimeBaseURL),
      ]);
    }
    const core = module!.module as Partial<FileSaveCore<S>> | null;
    if (core?.abi !== options.abi || typeof core.create !== "function") {throw new Error(`${options.prefix}_CORE_ABI_MISMATCH`);}
    content.signal?.throwIfAborted(); target.append(canvas);
    game = await core.create({canvas, files, readFile: project.read, ...syncGroupOptions(project, syncClientURL),
      identity, ...options.coreOptions, restore: snapshot,
      ...Object.fromEntries(Object.entries(options.assetArguments).map(([key, name]) => [key, module!.assets[name]])),
      onTextSample: (sample: CoreTextSample) => textDiagnostics.record(sample),
      onExit, onSize, onFailure: (error: unknown) => {
        content.onFailure?.(error instanceof Error ? error : new Error(String(error))); abort();
      }});
    content.signal?.throwIfAborted();
    const reported = game.size?.();
    if (reported) {onSize(reported.width, reported.height);}
    cursor = installCursor(frameWindow, canvas, options.gamepadProtocol);
    content.signal?.addEventListener("abort", abort, {once: true}); focusCanvas();
  } catch (error) {await exit(); throw error;}
  const dataKind = options.saveDataKind ?? "PROGRESS";
  return {
    touchGamepad: options.touchGamepad ?? touchGamepadProfiles.analogMenu,
    exit, checkpoint, ...(cursor ? {gamepadCursor: cursor} : {}),
    acknowledgeCheckpoint: async captured => {
      const revision = captures.get(await digest(captured.bytes));
      if (revision !== undefined) {
        acknowledgedRevision = revision;
        await active().acknowledge(revision);
      }
    },
    getCanvas: () => stopped ? null : canvas,
    getDisplayAspectRatio: () => aspectRatio ?? (canvas.height > 0 ? canvas.width / canvas.height : 0),
    getFrameCount: () => game?.frames() ?? null,
    getCheckpointAvailability: () => checkpointAvailability(stopped, exiting, game, dataKind, acknowledgedRevision),
    getDiagnosticSnapshot: () => stopped || !game ? null : readCoreDiagnosticSnapshot(game),
    getTextDiagnosticsSnapshot: () => readTextDiagnostics(stopped),
    screenshot,
    pause: async () => {cursor?.setSuspended(true); await active().pause();},
    resume: async () => {await active().resume(); cursor?.setSuspended(false);},
    setVolume: value => active().volume(value),
  };
}

function createCanvas(frameWindow: Window, displayName: string, initialSize?: {width: number; height: number}) {
  const canvas = frameWindow.document.createElement("canvas");
  canvas.width = initialSize?.width ?? 1280;
  canvas.height = initialSize?.height ?? 720;
  canvas.tabIndex = 0;
  canvas.setAttribute("aria-label", displayName);
  return canvas;
}

function hasFocusedSiblingEditable(canvas: HTMLCanvasElement): boolean {
  const parent = canvas.parentElement;
  const active = canvas.ownerDocument?.activeElement ?? null;
  if (!parent || !active || active === canvas || !parent.contains(active) || typeof active.matches !== "function") {
    return false;
  }
  if (active.matches("input,textarea")) {return true;}
  const editable = typeof active.closest === "function"
    ? active.closest('[contenteditable]:not([contenteditable="false"])')
    : null;
  return editable !== null && parent.contains(editable);
}

function canvasPng(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => canvas.toBlob(blob =>
    blob?.size ? resolve(blob) : reject(new Error("PLAYER_SCREENSHOT_UNAVAILABLE")), "image/png"));
}

function extractPayload<S>(captured: FileSaveExport<S>, key: "snapshot" | "files", prefix: string): S {
  const value = captured[key];
  if (value === undefined) {throw new Error(`${prefix}_CHECKPOINT_INVALID`);}
  return value;
}

function checkpointAvailability<S>(
  stopped: boolean,
  exiting: boolean,
  game: FileSaveGame<S> | undefined,
  dataKind: "PROGRESS" | "STORAGE",
  acknowledgedRevision: string | null,
) {
  if (stopped || exiting || !game) {return {available: false as const, blocker: "NOT_READY" as const};}
  const status = game.status();
  const save = {capture: "IN_GAME", restore: "IN_GAME", captureAvailable: false, dataKind} as const;
  if (!status.progress) {return {available: false as const, blocker: "NO_SAVE" as const, save};}
  if (!status.changed || status.revision === acknowledgedRevision) {return {available: false as const, blocker: "UNCHANGED" as const, save};}
  return {available: true as const, blocker: null, revision: status.revision, save};
}

async function digest(bytes: Uint8Array) {
  const hash = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function checkpointScreenshotValue(captured: {screenshot?: Blob | "UNCHANGED"; screenshotUnchanged?: boolean}) {
  if (captured.screenshot !== undefined) {return captured.screenshot;}
  return captured.screenshotUnchanged ? "UNCHANGED" : undefined;
}

function resolveSyncClient(project: IndexedProjectContent, content: AdapterContentOptions, runtimeBaseURL: string) {
  if (typeof project.syncClient !== "function" || content.contentSession?.inputPolicy?.("game")?.bridge !== "SYNC_WORKER") {
    return Promise.resolve(undefined);
  }
  return project.syncClient(runtimeBaseURL);
}

function syncGroupOptions(project: IndexedProjectContent, syncClientURL: string | undefined) {
  return {
    ...(typeof project.openSyncGroup === "function" ? {openSyncGroup: project.openSyncGroup} : {}),
    ...(typeof project.openAsyncGroup === "function" ? {openAsyncGroup: project.openAsyncGroup} : {}),
    ...(syncClientURL ? {syncClientURL} : {}),
  };
}

function installCursor(frameWindow: Window, canvas: HTMLCanvasElement, protocol: "mouse" | "pointer" | null | undefined) {
  return protocol === null ? undefined : installGamepadCursor(frameWindow, canvas, {defaultEnabled: true, protocol: protocol ?? "pointer"});
}

function setupTextDiagnostics(frameWindow: Window, provided?: TextDiagnosticsCollector) {
  const textDiagnostics = provided ?? new TextDiagnosticsCollector();
  const uninstallTextDiagnostics = installFrameTextDiagnostics(frameWindow, () => textDiagnostics.snapshot());
  const readTextDiagnostics = (stopped: boolean) =>
    stopped || !textDiagnostics.hasActivity ? null : textDiagnostics.snapshot();
  return {textDiagnostics, uninstallTextDiagnostics, readTextDiagnostics};
}
