import type {ContentReaderV1} from "../../contracts/content-io/v1/content-io.js";
import {contentLimits} from "../content-io/limits.js";
import {fileContentSource, materializeFileBytes, type AdapterContentSession} from "../provider/content-inputs.js";
import {eagerPolicy} from "../provider/content-policies.js";
import {ContentIOError} from "../content-io/errors.js";
import type {RuntimeProgressReporter} from "../internal-adapter.js";
export type DiskSource = {url: string; sha256: string; sizeBytes: number};
function validateDiskSource(source: DiskSource) {
  if (!Number.isSafeInteger(source.sizeBytes) || source.sizeBytes < 1 || source.sizeBytes > contentLimits.np2kaiDisk ||
    !/^[0-9a-f]{64}$/u.test(source.sha256)) {throw new Error("NP2KAI_DISK_INVALID");}
}
export async function loadDisk(source: DiskSource, progress: RuntimeProgressReporter, session?: AdapterContentSession,
  signal?: AbortSignal, purpose: "GAME" | "CORE_ASSET" = "GAME") {
  validateDiskSource(source);
  if (!session) {throw new ContentIOError("ABI_MISMATCH");}
  return materializeFileBytes(session, source, purpose === "CORE_ASSET" ? eagerPolicy(contentLimits.np2kaiDisk) : session.inputPolicy("game"), purpose, signal,
    value => progress({phase: purpose === "GAME" ? "PROJECT_CONTENT" : "RUNTIME_ASSET", loadedBytes: value.readyBytes, totalBytes: source.sizeBytes}));
}
export async function openDiskReader(source: DiskSource, session?: AdapterContentSession, signal?: AbortSignal): Promise<ContentReaderV1> {
  validateDiskSource(source);
  if (!session) {throw new ContentIOError("ABI_MISMATCH");}
  const policy = session.inputPolicy("game");
  const reader = await session.open(fileContentSource(source, policy, "GAME"), policy, signal);
  if (reader.sizeBytes !== source.sizeBytes) {
    await reader.close();
    throw new Error("NP2KAI_DISK_INVALID");
  }
  return reader;
}
