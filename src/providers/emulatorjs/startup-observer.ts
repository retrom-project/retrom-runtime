import {observeRuntimeErrors} from "../../provider/runtime-errors.js";
import {StartupDeadline, type StartupTransfer} from "../../provider/startup-deadline.js";
import {observeStartupNetwork} from "../../provider/startup-network.js";
import {runtimeStartTimeout} from "./lifecycle.js";

/** Extract monotonic byte progress across network and persistent cache hits. */
export function contentTransferProgressBytes(counts: {networkBytes?: unknown; persistentHitBytes?: unknown}): number {
  const network = typeof counts.networkBytes === "number" && Number.isSafeInteger(counts.networkBytes) ? counts.networkBytes : 0;
  const persistent = typeof counts.persistentHitBytes === "number" && Number.isSafeInteger(counts.persistentHitBytes) ? counts.persistentHitBytes : 0;
  return network + persistent;
}

/** Keep startup observers and their cleanup together for the frame lifecycle. */
export function observeEmulatorJsStartup(runtimeWindow: Window, signal: AbortSignal,
  core: string, restoring: boolean, fail: (error: Error & {code: string}) => void, initialNetworkWaiting = false) {
  const deadline = new StartupDeadline(runtimeWindow, signal, fail, runtimeStartTimeout(core, restoring));
  if (initialNetworkWaiting) {deadline.setNetworkWaiting(true);}
  const stopNetwork = observeStartupNetwork(runtimeWindow, deadline);
  const stopErrors = observeRuntimeErrors(runtimeWindow, fail);
  let contentTransfer: StartupTransfer | null = null;
  let activeContentTransfers = 0;
  let progressBytes = 0;
  let lastReportedBytes = 0;
  const advanceContentTransfer = (deltaBytes: number) => {
    if (!Number.isSafeInteger(deltaBytes) || deltaBytes <= 0) {return;}
    progressBytes += deltaBytes;
    contentTransfer?.progress(progressBytes);
  };
  const clearContentTransfer = () => {
    activeContentTransfers = 0;
    contentTransfer?.complete();
    contentTransfer = null;
  };
  const endContentTransfer = () => {
    if (activeContentTransfers > 0) {activeContentTransfers -= 1;}
    if (activeContentTransfers === 0) {
      contentTransfer?.complete();
      contentTransfer = null;
    }
  };
  return {
    deadline,
    beginContentTransfer() {
      activeContentTransfers += 1;
      contentTransfer ??= deadline.transfer();
    },
    setNetworkWaiting(waiting: boolean) {deadline.setNetworkWaiting(waiting);},
    reportContentProgress(totalBytes: number) {
      if (!Number.isSafeInteger(totalBytes) || totalBytes <= lastReportedBytes) {return;}
      const delta = totalBytes - lastReportedBytes;
      lastReportedBytes = totalBytes;
      advanceContentTransfer(delta);
    },
    reportContentRead(bytes: number) {advanceContentTransfer(bytes);},
    endContentTransfer,
    ready() {clearContentTransfer(); deadline.stop(); stopNetwork(false);},
    stop(abort: boolean) {
      clearContentTransfer();
      deadline.stop();
      stopErrors();
      stopNetwork(abort);
    },
  };
}
