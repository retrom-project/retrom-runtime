import {PlayerRuntimeError} from "../../provider/errors.js";
import {RuntimeFailureError} from "../../provider/failure.js";
import type {RuntimeInputFilterPolicyV1, RuntimeNativeSaveCapabilitiesV1} from "../../provider/module-api.js";

export function validNativeSave(value: RuntimeNativeSaveCapabilitiesV1 | undefined, native: boolean) {
  return value === undefined || native && ["RUNTIME", "IN_GAME"].includes(value.capture) &&
    ["AUTOMATIC", "IN_GAME"].includes(value.restore) && typeof value.captureAvailable === "boolean" &&
    (value.capture === "RUNTIME" || !value.captureAvailable) &&
    (value.dataKind === undefined || value.dataKind === "PROGRESS" || value.dataKind === "STORAGE");
}

export function providerDiagnosticCode(runtime: string) {
  const suffix = runtime.toUpperCase().replace(/[^A-Z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "").slice(0, 96);
  return suffix ? `RETROM_RUNTIME_${suffix}` : "RETROM_RUNTIME_DIAGNOSTIC";
}

export function isUint8Array(value: unknown): value is Uint8Array {
  return ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === "[object Uint8Array]";
}

export function validInputFilterPolicy(value: RuntimeInputFilterPolicyV1 | null) {
  return value === null || typeof value.suppressInput === "boolean" &&
    (value.activeGamepadIndex === null || Number.isSafeInteger(value.activeGamepadIndex) &&
      value.activeGamepadIndex >= 0 && value.activeGamepadIndex <= 255);
}

export function validProgress(value: {loadedBytes: number; totalBytes: number | null}) {
  return Number.isSafeInteger(value.loadedBytes) && value.loadedBytes >= 0 &&
    (value.totalBytes === null || Number.isSafeInteger(value.totalBytes) && value.totalBytes >= value.loadedBytes);
}

export function isAbort(error: unknown) {return error instanceof DOMException && error.name === "AbortError";}

export function stableError(error: unknown) {
  if (isAbort(error)) {return error as DOMException;}
  if (error instanceof RuntimeFailureError && /^[A-Z][A-Z0-9_]{1,127}$/u.test(error.code)) {return error;}
  if (error instanceof Error && /^(?:CONTENT_IO|RUNTIME|CHECKPOINT|PLAYER|PROVIDER|RPG|ONS|KIRIKIRI|BUTTERSCOTCH|TYRANOSCRIPT|WASM4|J2ME|SCUMMVM|FANTASY|WEBMSX|PX68K|NP2KAI|OPENBOR|NXENGINE|VMRP|LOVE|BGI|OPENSHIINA|SOFTPAL|WOLF|PCSX2)_[A-Z0-9_]+$/u.test(error.message)) {
    return error;
  }
  return new Error("RUNTIME_FAILED");
}

export function contractError(cause?: unknown) {return new PlayerRuntimeError("PLAYER_RUNTIME_CONTRACT_INVALID", {cause});}
export function capabilityError() {return new PlayerRuntimeError("PLAYER_RUNTIME_CAPABILITY_UNSUPPORTED");}

export function validScreenshotImage(value: unknown): value is Blob {
  return Object.prototype.toString.call(value) === "[object Blob]" && (value as Blob).size > 0 &&
    (value as Blob).size <= 16 * 1024 * 1024 && (value as Blob).type === "image/png";
}

export function validCheckpointScreenshot(value: unknown) {
  return value === undefined || value === "UNCHANGED" || validScreenshotImage(value);
}
