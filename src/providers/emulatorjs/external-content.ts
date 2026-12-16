import type {LaunchEnvelopeV1} from "../../provider/module-api.js";
import {fileContentSource, requireContentSession, type AdapterContentSession} from "../../provider/content-inputs.js";
import {checkSignal} from "../../content-io/abort.js";
import {ContentIOError} from "../../content-io/errors.js";
import {installExternalFileCompatibility} from "./external-files.js";
import {NeoCDRange} from "./neocd-range.js";
import {optionalResource} from "./resources.js";
import type {EjsWindow} from "./emulator-instance.js";
import {composeVirtualContent, normalizeMountPath, type VirtualContentActivity, type VirtualContentFile, type VirtualContentFiles} from "./virtual-content-fs.js";

export type PreparedExternalRangeFile = {path: string; range: VirtualContentFile};
export type ExternalContentOptions = {
  fail?: (error: Error) => void;
  onRangeFile?: (entry: PreparedExternalRangeFile) => void;
};

type ExternalEntry = {
  file: {url: string; sha256: string; sizeBytes: number; virtualPath: string};
  path: string;
  role: string;
  purpose: "GAME" | "FIRMWARE";
};

function collectExternalEntries(runtimeWindow: EjsWindow, envelope: LaunchEnvelopeV1): ExternalEntry[] {
  return [
    ...(runtimeWindow.RETROM_FLYCAST_RANGE ? [] : optionalResource(envelope, "game-files", "EXTERNAL_FILE_SET")?.files ?? []).map(file =>
      ({file, path: file.virtualPath, role: "game-files", purpose: "GAME" as const})),
    ...(optionalResource(envelope, "parent", "EXTERNAL_FILE_SET")?.files ?? []).map(file =>
      ({file, path: file.virtualPath, role: "parent", purpose: "GAME" as const})),
    ...(optionalResource(envelope, "external", "EXTERNAL_FILE_SET")?.files ?? []).map(file =>
      ({file, path: `/${file.virtualPath}`, role: "external", purpose: "FIRMWARE" as const})),
  ];
}

async function openExternalRange(session: AdapterContentSession, entry: ExternalEntry, normalized: string,
  signal: AbortSignal, fail: (error: Error) => void): Promise<NeoCDRange> {
  const policy = session.inputPolicy(entry.role);
  const reader = await session.open(fileContentSource(entry.file, policy, entry.purpose), policy, signal);
  try {return new NeoCDRange(entry.file, reader, fail, normalized.slice(1), policy.maxFileBytes);}
  catch (error) {await reader.close(); throw error;}
}

async function materializeExternalBlob(session: AdapterContentSession, entry: ExternalEntry, signal: AbortSignal,
  report: (ready: number, total: number) => void): Promise<{blob: Blob; release: () => Promise<void>}> {
  const policy = session.inputPolicy(entry.role);
  const reader = await session.open(fileContentSource(entry.file, policy, entry.purpose), policy, signal);
  try {
    const result = await session.materialize(reader.id, {kind: "BLOB", maxBytes: policy.maxFileBytes}, signal,
      progress => report(progress.readyBytes, progress.totalBytes));
    if (result.kind !== "BLOB") {throw new ContentIOError("INTERNAL");}
    try {
      checkSignal(signal);
      if (result.blob.size !== entry.file.sizeBytes) {throw new ContentIOError("LENGTH_MISMATCH");}
      return {blob: result.blob, release: result.release};
    } catch (error) {await result.release(); throw error;}
  } finally {await reader.close();}
}

/** Mount verified original files through one pre-start hook in both pinned releases. */
export async function prepareExternalContent(runtimeWindow: EjsWindow, envelope: LaunchEnvelopeV1,
  optionalSession: AdapterContentSession | null, signal: AbortSignal,
  report: (ready: number, total: number) => void = () => {},
  options?: ExternalContentOptions): Promise<() => Promise<void>> {
  const files = collectExternalEntries(runtimeWindow, envelope);
  if (!files.length) {return async () => {};}
  const session = requireContentSession(optionalSession);
  const seen = new Set<string>(), blobs = new Map<string, Blob>(), rangePaths: string[] = [];
  const preparedRange: PreparedExternalRangeFile[] = [];
  const releases: Array<() => Promise<void>> = [];
  let restore: (() => void) | undefined, closed = false;
  const cleanup = async () => {
    if (closed) {return;} closed = true;
    signal.removeEventListener("abort", abort);
    restore?.(); blobs.clear(); rangePaths.length = 0;
    await Promise.all(releases.map(release => release()));
  };
  const abort = () => {void cleanup().catch(() => {});};
  const ensureOpen = () => {
    checkSignal(signal);
    if (closed) {throw new Error("PLAYER_EXTERNAL_FILES_CLOSED");}
  };
  try {
    for (const entry of files) {
      const normalized = normalizeMountPath(entry.path);
      if (!normalized) {throw new ContentIOError("SOURCE_INVALID");}
      if (seen.has(normalized)) {throw new Error("PLAYER_EXTERNAL_FILE_CONFLICT");}
      seen.add(normalized);
      if (session.inputPolicy(entry.role).mode === "RANGE") {
        const range = await openExternalRange(session, entry, normalized, signal, options?.fail ?? (() => {}));
        releases.push(() => range.dispose());
        checkSignal(signal);
        rangePaths.push(normalized);
        preparedRange.push({path: normalized, range});
      } else {
        const materialized = await materializeExternalBlob(session, entry, signal, report);
        releases.push(materialized.release);
        blobs.set(normalized, materialized.blob);
      }
    }
    checkSignal(signal);
    restore = installExternalFileCompatibility(runtimeWindow, async write => {
      ensureOpen();
      for (const [path, blob] of blobs) {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        ensureOpen();
        write(path, bytes);
      }
      // Range-backed parent/BIOS files get zero-byte placeholders so GameManager creates
      // parent directories and MEMFS nodes before saveDatabaseLoaded attaches Range ops.
      for (const path of rangePaths) {
        ensureOpen();
        write(path, new Uint8Array(0));
      }
    });
    for (const entry of preparedRange) {options?.onRangeFile?.(entry);}
    signal.addEventListener("abort", abort, {once: true});
    return cleanup;
  } catch (error) {await cleanup(); throw error;}
}

/** Prepare external files and compose any Range-backed entries with the primary disc/archive. */
export async function mountExternalVirtualContent(
  runtimeWindow: EjsWindow,
  envelope: LaunchEnvelopeV1,
  session: AdapterContentSession | null,
  core: string,
  primary: VirtualContentFile | VirtualContentFiles | null,
  signal: AbortSignal,
  report: (ready: number, total: number) => void,
  fail: (error: Error) => void,
  activity?: VirtualContentActivity,
): Promise<{cleanup: () => Promise<void>; content: VirtualContentFile | VirtualContentFiles | null}> {
  const rangeFiles: PreparedExternalRangeFile[] = [];
  const cleanup = await prepareExternalContent(runtimeWindow, envelope, session, signal, report,
    {fail, onRangeFile: entry => rangeFiles.push(entry)});
  try {return {cleanup, content: composeVirtualContent(core, primary, rangeFiles, fail, activity)};}
  catch (error) {await cleanup(); throw error;}
}
