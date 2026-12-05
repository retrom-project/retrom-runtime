import type {ReadOrigin} from "../read-accounting.js";
import type {ContentMessageV1} from "../../../contracts/content-io/v1/content-io.js";
import {BufferCredits} from "../credits.js";
import {requestScope} from "../abort.js";
import {ContentIOError, fail, toContentIOError} from "../errors.js";
import {RangeReader} from "../range-reader.js";
import {BLOCK_BYTES} from "../source.js";
import {controls, controlBytes, closeSyncBuffer, requested, State} from "./blocking.js";
import {transientNetworkError} from "../network-wait.js";
import {wireError} from "./async.js";
import {base, parseConsumer, type Address} from "./protocol.js";
export type SyncTarget = {reader: RangeReader; objectKey: string};
export class SyncConsumerService {
  private sequence = 0;
  private awaitingSlotFreeRequestId: number | null = null;
  private controller: AbortController | undefined;
  private release: (() => void) | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  private readonly waitingForNetwork = new Set<string>();
  private readonly targets: Map<string, SyncTarget>;
  private readonly control: Int32Array;
  private readonly network: (objectKey: string, codeNumber: number) => void;
  constructor(port: MessagePort, address: Address, reader: RangeReader, buffer: SharedArrayBuffer, objectKey: string, credits: BufferCredits, released: () => void,
    network?: (objectKey: string, codeNumber: number) => void);
  constructor(port: MessagePort, address: Address, targets: ReadonlyMap<string, SyncTarget>, buffer: SharedArrayBuffer, credits: BufferCredits, released: () => void,
    network?: (objectKey: string, codeNumber: number) => void);
  constructor(readonly port: MessagePort, readonly address: Address, targetOrMap: RangeReader | ReadonlyMap<string, SyncTarget>,
    private readonly buffer: SharedArrayBuffer, objectKeyOrCredits: string | BufferCredits, creditsOrReleased: BufferCredits | (() => void),
    releasedOrNetwork?: (() => void) | ((objectKey: string, codeNumber: number) => void),
    maybeNetwork?: (objectKey: string, codeNumber: number) => void) {
    if (targetOrMap instanceof RangeReader) {
      this.targets = new Map([[targetOrMap.id, {reader: targetOrMap, objectKey: objectKeyOrCredits as string}]]);
      this.credits = creditsOrReleased as BufferCredits;
      this.released = releasedOrNetwork as () => void;
      this.network = maybeNetwork ?? (() => {});
    } else {
      this.targets = new Map(targetOrMap);
      this.credits = objectKeyOrCredits as BufferCredits;
      this.released = creditsOrReleased as () => void;
      this.network = (releasedOrNetwork as ((objectKey: string, codeNumber: number) => void) | undefined) ?? (() => {});
    }
    this.control = controls(buffer);
    port.onmessage = ({data}: MessageEvent<unknown>) => {try {this.receive(data);} catch (cause) {this.close(toContentIOError(cause));}};
    port.onmessageerror = () => this.close(new ContentIOError("INTERNAL")); port.start();
  }
  private readonly credits: BufferCredits;
  private readonly released: () => void;
  get stats() {return {pending: Number(Boolean(this.controller) || this.awaitingSlotFreeRequestId !== null)};}
  event(message: ContentMessageV1): void {
    if (message.type === "OBJECT_REVOKED" && [...this.targets.values()].some(target => target.objectKey === message.objectKey)) {
      this.close(wireError(message.codeNumber));
    }
  }
  revoke(fileId: string): void {
    if (this.targets.delete(fileId) && this.targets.size === 0) {this.close();}
  }
  close(error = new ContentIOError("ABORTED"), requestId = 0): void {
    if (this.closed) {return;} this.closed = true;
    closeSyncBuffer(this.buffer, error.codeNumber); this.controller?.abort(error); this.release?.(); this.release = undefined;
    this.awaitingSlotFreeRequestId = null; clearTimeout(this.timer); this.waitingForNetwork.clear(); this.targets.clear();
    this.port.postMessage({...base(this.address, requestId), type: "CHANNEL_CLOSED", codeNumber: error.codeNumber});
    this.port.onmessage = null; this.port.onmessageerror = null; this.port.close(); this.released();
  }
  private receive(data: unknown): void {
    if (this.closed) {return;}
    const message = parseConsumer(data, this.address);
    if (message.type === "SLOT_FREE") {
      // The shared slot may already contain the NEXT request. Only inspect service-owned accounting.
      if (message.completedRequestId !== this.awaitingSlotFreeRequestId) {fail("RANGE_INVALID");}
      this.release?.(); this.release = undefined; this.awaitingSlotFreeRequestId = null; clearTimeout(this.timer); return;
    }
    if (message.type === "CANCEL" || message.type === "CLOSE_CHANNEL") {this.close(new ContentIOError("ABORTED"), message.requestId); return;}
    const target = message.type === "READ" ? this.targets.get(message.fileId) : undefined;
    if (message.type !== "READ" || !target || message.requestId <= this.sequence || this.controller || this.awaitingSlotFreeRequestId !== null) {fail("RANGE_INVALID");}
    const {reader} = target;
    if (message.offset % BLOCK_BYTES !== 0 || message.offset >= reader.sizeBytes || message.length !== Math.min(BLOCK_BYTES, reader.sizeBytes - message.offset) ||
      !requested(this.control, this.address.epoch, message.requestId, message.length)) {fail("RANGE_INVALID");}
    this.sequence = message.requestId; this.controller = new AbortController(); void this.read(message, target, this.controller);
  }
  private async read(message: Extract<ContentMessageV1, {type: "READ"}>, target: SyncTarget, controller: AbortController): Promise<void> {
    const scope = requestScope(controller.signal, message.timeoutMs);
    let release: (() => void) | undefined;
    let networkBytes = 0;
    try {
      release = await this.credits.reserve(message.length, "OUTPUT", scope.signal);
      const bytes = new Uint8Array(message.length); let origin: ReadOrigin = "NETWORK";
      await target.reader.readInto(message.offset, bytes, scope.signal, value => {origin = value;}, count => {
        scope.renew(); networkBytes += count;
        if (!requested(this.control, this.address.epoch, message.requestId, message.length)) {return;}
        Atomics.store(this.control, 4, networkBytes); Atomics.notify(this.control, 0);
      });
      if (!requested(this.control, this.address.epoch, message.requestId, message.length)) {return;}
      new Uint8Array(this.buffer, controlBytes, message.length).set(bytes);
      Atomics.store(this.control, 4, message.length);
      Atomics.store(this.control, 8, {NETWORK: 0, MEMORY: 1, PERSISTENT: 2}[origin]);
      this.awaitingSlotFreeRequestId = message.requestId;
      if (Atomics.compareExchange(this.control, 0, State.REQUESTED, State.OK) !== State.REQUESTED) {this.awaitingSlotFreeRequestId = null; return;}
      this.release = release; release = undefined; this.timer = setTimeout(() => this.close(new ContentIOError("TIMEOUT")), 5000);
      Atomics.notify(this.control, 0);
      if (this.waitingForNetwork.delete(target.objectKey)) {this.network(target.objectKey, 0);}
    } catch (cause) {
      const error = toContentIOError(cause);
      if (!this.closed && transientNetworkError(error) && this.transient(message, target.objectKey, error)) {return;}
      this.close(error);
    } finally {release?.(); scope.dispose(); this.controller = undefined;}
  }
  /** Keep the channel: hand the consumer a retryable ERROR for this request and report the wait. */
  private transient(message: Extract<ContentMessageV1, {type: "READ"}>, objectKey: string, error: ContentIOError): boolean {
    if (!requested(this.control, this.address.epoch, message.requestId, message.length)) {return false;}
    Atomics.store(this.control, 4, error.codeNumber);
    if (Atomics.compareExchange(this.control, 0, State.REQUESTED, State.ERROR) !== State.REQUESTED) {return false;}
    Atomics.notify(this.control, 0);
    if (!this.waitingForNetwork.has(objectKey)) {this.waitingForNetwork.add(objectKey); this.network(objectKey, error.codeNumber);}
    return true;
  }
}
