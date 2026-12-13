import type {RuntimeNetworkDiagnosticsSnapshotV1, RuntimeNetworkDiagnosticsV1} from "./module-api.js";
import {unavailableNetworkDiagnosticsSnapshot, validNetworkDiagnosticsSnapshot} from "./network-diagnostics.js";

type BridgeReply = {body?: Record<string, unknown>};

/** Bridges optional network diagnostics across an isolated MessageChannel adapter. */
export class BridgeNetworkDiagnostics {
  private current: {snapshot: RuntimeNetworkDiagnosticsSnapshotV1} | null = null;

  constructor(private readonly request: (type: string, body: Record<string, unknown>) => Promise<unknown>) {}

  get active(): boolean {
    return this.current !== null;
  }

  start(): RuntimeNetworkDiagnosticsV1 {
    this.stop();
    const current = {snapshot: {...unavailableNetworkDiagnosticsSnapshot}};
    this.current = current;
    void this.request("NETWORK_DIAGNOSTICS", {enabled: true})
      .then((reply) => {
        if (this.current !== current) {return;}
        const body = (reply as BridgeReply | null)?.body;
        if (body && validNetworkDiagnosticsSnapshot(body.networkDiagnostics)) {
          current.snapshot = body.networkDiagnostics;
        }
      })
      .catch(() => {
        if (this.current === current) {
          current.snapshot = {...unavailableNetworkDiagnosticsSnapshot};
        }
      });
    return {
      read: () => current.snapshot,
      stop: () => {
        if (this.current === current) {this.stop();}
      },
    };
  }

  update(value: unknown) {
    if (this.current && validNetworkDiagnosticsSnapshot(value)) {
      this.current.snapshot = value;
    }
  }

  stop() {
    if (!this.current) {return;}
    this.current = null;
    void this.request("NETWORK_DIAGNOSTICS", {enabled: false}).catch(() => undefined);
  }
}
