import type {
  CheckpointAvailability,
  CheckpointRequest,
  RuntimeCheckpoint,
  RuntimeLoadProgress,
} from "./contract.js";
import type {RuntimeAudioDiagnosticsV1, RuntimeNetworkDiagnosticsV1, RuntimeHostShortcutPolicyV1, RuntimeHostShortcutV1, RuntimeRenderResolutionV1, RuntimeVideoModeV1, RuntimeInputDiagnosticsV1, RuntimeGameEditorV1, RuntimeInputFilterPolicyV1, RuntimeInputMappingV1, RuntimePortRoutingV1, RuntimeTouchGamepadV1, RuntimeTouchStickV1} from "./provider/module-api.js";
import type {TouchGamepadLayoutOptions} from "./provider/touch-gamepad-layout.js";

import type {GamepadCursor} from "./provider/gamepad-cursor.js";
import type {TextDiagnosticsSnapshot} from "./provider/text-diagnostics.js";

export type MountedRuntimeAdapter = {
  gamepadCursor?: GamepadCursor;
  /** Same-origin targets whose core reads the standard Gamepad API can opt into the on-screen pad. */
  touchGamepad?: true | (TouchGamepadLayoutOptions & {inputWindow?: Window});
  getTouchGamepad?(): RuntimeTouchGamepadV1 | null;
  getTouchStick?(): RuntimeTouchStickV1 | null;
  /** CORE owns responsive canvas sizing; otherwise the Provider fits a fixed-resolution canvas. */
  canvasLayout?: "CORE";
  checkpoint(request?: CheckpointRequest): Promise<RuntimeCheckpoint>;
  acknowledgeCheckpoint?(checkpoint: RuntimeCheckpoint): Promise<void>;
  exit(): Promise<void>;
  requestClose?(): Promise<void>;
  getCanvas(): HTMLCanvasElement | null;
  /** Display ratio may differ from frame-buffer dimensions for non-square pixels. */
  getDisplayAspectRatio?(): number;
  getCheckpointAvailability(): CheckpointAvailability;
  getFrameCount(): number | null;
  startInputDiagnostics?(): RuntimeInputDiagnosticsV1;
  startAudioDiagnostics?(): RuntimeAudioDiagnosticsV1;
  startNetworkDiagnostics?(): RuntimeNetworkDiagnosticsV1;
  getDiagnosticSnapshot?(): Promise<Record<string, unknown> | null> | Record<string, unknown> | null;
  getTextDiagnosticsSnapshot?(): TextDiagnosticsSnapshot | null;
  /** Isolated adapters deliver policy to their own realm through the control channel. */
  setInputFilter?(policy: RuntimeInputFilterPolicyV1 | null): Promise<void>;
  setInputMapping?(mapping: RuntimeInputMappingV1 | null): Promise<void>;
  setPortRouting?(routing: RuntimePortRoutingV1 | null): Promise<void>;
  setHostShortcutPolicy?(policy: RuntimeHostShortcutPolicyV1 | null, report: (shortcut: RuntimeHostShortcutV1) => void): Promise<void>;
  gameEditor?: RuntimeGameEditorV1;
  pause(): Promise<void>;
  resume(): Promise<void>;
  screenshot(): Promise<Blob>;
  setVideoMode?: (mode: RuntimeVideoModeV1) => Promise<void>;
  setRenderResolution?: (mode: RuntimeRenderResolutionV1) => Promise<void>;
  setVolume: ((value: number) => void) | null;
};

export type RuntimeProgressReporter = (progress: RuntimeLoadProgress) => void;
export type RuntimeExitSnapshot = {checkpoint: RuntimeCheckpoint; screenshot: Blob | null};
export type RuntimeExitReporter = (finalSnapshot?: RuntimeExitSnapshot) => void;
