import {abortError, checkSignal} from "./abort.js";
import {fail} from "./errors.js";
type Waiting = {enter: () => void; cancel: () => void};
/** A bounded FIFO gate for materialization jobs; queued jobs have no file-wide read deadline. */
export class SerialGate {
  private active = 0;
  private readonly waiting: Waiting[] = [];
  constructor(private readonly maxActive = 1) {}
  get stats() {return {active: this.active, queued: this.waiting.length};}
  acquire(signal?: AbortSignal): Promise<() => void> {
    checkSignal(signal);
    if (this.waiting.length >= 256) {fail("CAPACITY_EXCEEDED");}
    return new Promise((resolve, reject) => {
      const waiting: Waiting = {enter: () => {
        signal?.removeEventListener("abort", waiting.cancel); this.active++;
        let released = false;
        resolve(() => {if (!released) {released = true; this.active--; this.waiting.shift()?.enter();}});
      }, cancel: () => {
        const index = this.waiting.indexOf(waiting);
        if (index >= 0) {this.waiting.splice(index, 1); signal?.removeEventListener("abort", waiting.cancel); reject(abortError(signal!));}
      }};
      if (this.active < this.maxActive) {waiting.enter();} else {this.waiting.push(waiting); signal?.addEventListener("abort", waiting.cancel, {once: true});}
    });
  }
}
/** Serializes identical object keys while bounding overall concurrency across distinct keys. */
export class KeyedGate {
  private readonly shared: SerialGate;
  private readonly keys = new Map<string, SerialGate>();
  constructor(maxActive: number) {this.shared = new SerialGate(maxActive);}
  get stats() {
    let queued = this.shared.stats.queued;
    for (const gate of this.keys.values()) {queued += gate.stats.queued;}
    return {active: this.shared.stats.active, queued};
  }
  async acquire(key: string, signal?: AbortSignal): Promise<() => void> {
    let keyGate = this.keys.get(key);
    if (!keyGate) {keyGate = new SerialGate(1); this.keys.set(key, keyGate);}
    const cleanup = () => {
      if (this.keys.get(key) === keyGate && keyGate.stats.active === 0 && keyGate.stats.queued === 0) {this.keys.delete(key);}
    };
    let releaseKey: (() => void) | undefined;
    try {
      releaseKey = await keyGate.acquire(signal);
      const releaseShared = await this.shared.acquire(signal);
      let released = false;
      return () => {
        if (released) {return;}
        released = true;
        releaseShared();
        releaseKey?.();
        cleanup();
      };
    } catch (error) {
      releaseKey?.();
      cleanup();
      throw error;
    }
  }
}
