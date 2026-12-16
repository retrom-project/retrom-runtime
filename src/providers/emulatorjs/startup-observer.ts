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
  core: string, restoring: boolean, fail: (error: Error & {code: string}) => void) {
  const deadline = new StartupDeadline(runtimeWindow, signal, fail, runtimeStartTimeout(core, restoring));
  const stopNetwork = observeStartupNetwork(runtimeWindow, deadline);
  const stopErrors = observeRuntimeErrors(runtimeWindow, fail);
  let contentTransfer: StartupTransfer | null = null;
  let progressBytes = 0;
  let lastReportedBytes = 0;
  const advanceContentTransfer = (deltaBytes: number) => {
    if (!Number.isSafeInteger(deltaBytes) || deltaBytes <= 0) {return;}
    progressBytes += deltaBytes;
    contentTransfer?.progress(progressBytes);
  };
  const endContentTransfer = () => {contentTransfer?.complete(); contentTransfer = null;};
  return {
    deadline,
    beginContentTransfer() {contentTransfer ??= deadline.transfer();},
    reportContentProgress(totalBytes: number) {
      if (!Number.isSafeInteger(totalBytes) || totalBytes <= lastReportedBytes) {return;}
      const delta = totalBytes - lastReportedBytes;
      lastReportedBytes = totalBytes;
      advanceContentTransfer(delta);
    },
    reportContentRead(bytes: number) {advanceContentTransfer(bytes);},
    endContentTransfer,
    ready() {endContentTransfer(); deadline.stop(); stopNetwork(false);},
    stop(abort: boolean) {
      endContentTransfer();
      deadline.stop();
      stopErrors();
      stopNetwork(abort);
    },
  };
}
