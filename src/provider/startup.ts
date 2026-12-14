import type {RuntimeEventV1, RuntimeStartupKindV1, RuntimeStartupTaskV1} from "./module-api.js";

export type StartupTask = {
  progress(loadedBytes: number, totalBytes: number | null): void;
  complete(): void;
  fail(): void;
};
type TaskOptions = Pick<RuntimeStartupTaskV1, "summary">;

/** Only awaited operations complete tasks; counters never decide readiness. */
export class StartupTasks {
  private sequence = 0;
  private stopped = false;
  private lastNetworkBytes = 0;
  private readonly pending = new Map<string, RuntimeStartupTaskV1>();
  private readonly preparations = new Map<RuntimeStartupKindV1, StartupTask>();
  constructor(private readonly emit: (event: RuntimeEventV1) => void, private readonly signal: AbortSignal) {}

  get active(): boolean {return !this.stopped && !this.signal.aborted;}

  begin(kind: RuntimeStartupKindV1, options: TaskOptions = {}): StartupTask {
    const id = `provider:${++this.sequence}`;
    const task: RuntimeStartupTaskV1 = {id, kind, state: "RUNNING", progress: null, ...(options.summary ? {summary: true} : {})};
    if (!this.stopped && !this.signal.aborted) {this.pending.set(id, task); this.publish(task);}
    const finish = (state: "COMPLETED" | "FAILED") => {
      if (!this.pending.delete(id)) {return;}
      task.state = state;
      if (!this.stopped && !this.signal.aborted) {this.publish(task);}
    };
    return {
      progress: (loadedBytes, totalBytes) => this.updateProgress(id, task, loadedBytes, totalBytes),
      complete: () => finish("COMPLETED"), fail: () => finish("FAILED"),
    };
  }

  /** Advance the network baseline for bytes already accounted for by a determinate download. */
  acknowledgeNetworkBytes(totalNetworkBytes: number): void {
    if (Number.isSafeInteger(totalNetworkBytes) && totalNetworkBytes > this.lastNetworkBytes) {
      this.lastNetworkBytes = totalNetworkBytes;
    }
  }

  /** Attribute on-demand Content I/O network deltas to the active indeterminate startup step. */
  reportNetworkBytes(totalNetworkBytes: number | undefined): void {
    if (!this.active || typeof totalNetworkBytes !== "number" || !Number.isSafeInteger(totalNetworkBytes) || totalNetworkBytes <= this.lastNetworkBytes) {return;}
    const delta = totalNetworkBytes - this.lastNetworkBytes;
    this.lastNetworkBytes = totalNetworkBytes;
    const task = this.activeIndeterminateTask();
    if (!task) {return;}
    const loadedBytes = (task.progress?.loadedBytes ?? 0) + delta;
    task.progress = {loadedBytes, totalBytes: null};
    this.publish(task);
  }

  async run<T>(kind: RuntimeStartupKindV1, operation: (task: StartupTask) => Promise<T> | T, options?: TaskOptions): Promise<T> {
    const task = this.begin(kind, options);
    try {
      const value = await operation(task);
      task.complete();
      return value;
    } catch (error) {task.fail(); throw error;}
  }

  /** Indexed project reads form one startup phase, including gaps between requests. */
  async runPreparation<T>(kind: RuntimeStartupKindV1, operation: () => Promise<T>): Promise<T> {
    if (!this.active) {return operation();}
    let task = this.preparations.get(kind);
    if (!task) {task = this.begin(kind); this.preparations.set(kind, task);}
    try {return await operation();} catch (error) {task.fail(); throw error;}
  }

  /** Only adapter readiness closes the preparation phase; individual reads do not. */
  completePreparations(): void {
    for (const task of this.preparations.values()) {task.complete();}
    this.preparations.clear();
  }

  stop(failed = false): void {
    if (failed && !this.signal.aborted) {
      for (const task of this.pending.values()) {this.publish({...task, state: "FAILED"});}
    }
    this.pending.clear(); this.preparations.clear(); this.stopped = true;
  }

  private updateProgress(id: string, task: RuntimeStartupTaskV1, loadedBytes: number, totalBytes: number | null): void {
    if (!this.pending.has(id) || !this.active) {return;}
    if (totalBytes === null) {
      if (!Number.isSafeInteger(loadedBytes) || loadedBytes < 0) {return;}
      if (loadedBytes === 0) {
        if (task.progress === null) {return;}
        task.progress = null;
      } else {
        if (task.progress?.totalBytes === null && loadedBytes <= task.progress.loadedBytes) {return;}
        task.progress = {loadedBytes, totalBytes: null};
      }
    } else if (Number.isSafeInteger(loadedBytes) && Number.isSafeInteger(totalBytes) &&
      totalBytes > 0 && loadedBytes >= 0 && loadedBytes <= totalBytes) {
      task.progress = {loadedBytes, totalBytes};
    } else {return;}
    this.publish(task);
  }

  private activeIndeterminateTask(): RuntimeStartupTaskV1 | null {
    const tasks = [...this.pending.values()];
    const specific = tasks.filter(task => !task.summary);
    if (specific.some(task => task.progress !== null && task.progress.totalBytes !== null)) {return null;}
    const latestSpecific = specific.at(-1);
    if (latestSpecific) {return latestSpecific;}
    const latestSummary = tasks.filter(task => task.summary).at(-1);
    return latestSummary && (latestSummary.progress === null || latestSummary.progress.totalBytes === null)
      ? latestSummary : null;
  }

  private publish(task: RuntimeStartupTaskV1): void {
    this.emit({type: "LOAD_TASK", task: {...task, progress: task.progress ? {...task.progress} : null}});
  }
}

export function withStartupTask<T>(tasks: StartupTasks | undefined, kind: RuntimeStartupKindV1,
  operation: (task?: StartupTask) => Promise<T> | T, options?: TaskOptions): Promise<T> {
  return tasks ? tasks.run(kind, operation, options) : Promise.resolve(operation());
}
