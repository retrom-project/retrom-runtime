import type {RuntimeAudioDiagnosticsSnapshotV1, RuntimeAudioDiagnosticsV1} from "./module-api.js";
import {unavailableAudioDiagnosticsSnapshot, validAudioDiagnosticsSnapshot} from "./audio-diagnostics.js";

/** Bridges optional audio diagnostics across an isolated MessageChannel adapter. */
export class BridgeAudioDiagnostics {
  private current: {snapshot: RuntimeAudioDiagnosticsSnapshotV1} | null = null;

  constructor(private readonly request: (type: string, body: Record<string, unknown>) => Promise<unknown>) {}

  get active(): boolean {
    return this.current !== null;
  }

  start(): RuntimeAudioDiagnosticsV1 {
    this.stop();
    const current = {snapshot: {...unavailableAudioDiagnosticsSnapshot}};
    this.current = current;
    void this.request("AUDIO_DIAGNOSTICS", {enabled: true}).catch(() => {
      current.snapshot = {...unavailableAudioDiagnosticsSnapshot};
    });
    return {
      read: () => current.snapshot,
      stop: () => {
        if (this.current === current) {this.stop();}
      },
    };
  }

  update(value: unknown) {
    if (this.current && validAudioDiagnosticsSnapshot(value)) {
      this.current.snapshot = value;
    }
  }

  stop() {
    if (!this.current) {return;}
    this.current = null;
    void this.request("AUDIO_DIAGNOSTICS", {enabled: false}).catch(() => undefined);
  }
}
