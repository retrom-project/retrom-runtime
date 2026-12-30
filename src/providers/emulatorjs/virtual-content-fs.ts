import {ContentIOError} from "../../content-io/errors.js";
import {readAsyncifyRangeContent, type AsyncifyRuntime, type PendingAsyncifyRewind} from "../../provider/asyncify-content-read.js";
import {neoCDRangeBlockSize} from "./neocd-range.js";

export type VirtualContentFile = {
  filename: string; sizeBytes: number; canSuspend: boolean;
  contents?: Uint8Array;
  read(position: number, length: number): Uint8Array | Promise<Uint8Array>;
  begin(): void; end(): void; fail(error: Error): void;
  idle(): Promise<void>; dispose(): Promise<void>;
  quietFor?: (milliseconds: number) => boolean;
};

export type VirtualContentMount = {
  path: string;
  file: VirtualContentFile;
  matchBasename?: boolean;
  allowPreExisting?: boolean;
};

export type VirtualContentActivity = {
  onSuspendStart?: () => void;
  onSuspendEnd?: () => void;
  onReadProgress?: (bytes: number) => void;
};

export type VirtualContentSource = VirtualContentFile | VirtualContentFiles | readonly VirtualContentMount[];

export class SuspendTracker {
  private readonly waiters = new Set<() => void>();
  private count = 0;
  constructor(private readonly activity?: VirtualContentActivity) {}
  get active() {return this.count > 0;}
  begin(closing: boolean) {
    if (closing) {throw new ContentIOError("ABORTED");}
    if (this.count++ === 0) {this.activity?.onSuspendStart?.();}
  }
  end() {
    if (this.count === 0) {throw new ContentIOError("INTERNAL");}
    if (--this.count === 0) {
      try {this.activity?.onSuspendEnd?.();}
      finally {
        for (const resolve of this.waiters) {resolve();}
        this.waiters.clear();
      }
    }
  }
  idle() {return this.count ? new Promise<void>(resolve => this.waiters.add(resolve)) : Promise.resolve();}
}

/** Coordinate multiple virtual Emscripten FS files under one idle/dispose/failure lifecycle. */
export class VirtualContentFiles {
  readonly mounts: readonly VirtualContentMount[];
  readonly canSuspend: boolean;
  private readonly tracker: SuspendTracker;
  private readonly files: VirtualContentFile[] = [];
  private closing: Promise<void> | undefined;

  constructor(
    entries: ReadonlyArray<VirtualContentMount>,
    private readonly onError: (error: Error) => void,
    private readonly activity?: VirtualContentActivity,
  ) {
    this.tracker = new SuspendTracker(activity);
    const seen = new Set<string>();
    const mounts: VirtualContentMount[] = [];
    for (const entry of entries) {
      const path = normalizeMountPath(entry.path);
      if (!path || seen.has(path)) {throw new Error("PLAYER_EXTERNAL_FILE_CONFLICT");}
      seen.add(path);
      this.files.push(entry.file);
      mounts.push({
        path,
        matchBasename: entry.matchBasename,
        allowPreExisting: entry.allowPreExisting,
        file: this.wrapFile(entry.file),
      });
    }
    this.mounts = mounts;
    this.canSuspend = mounts.some(mount => mount.file.canSuspend);
  }

  begin() {this.tracker.begin(Boolean(this.closing));}
  end() {this.tracker.end();}
  idle() {return this.tracker.idle();}

  quietFor(milliseconds: number) {
    return !this.closing && !this.tracker.active && this.files.every(file => file.quietFor?.(milliseconds) ?? true);
  }

  fail(error: Error) {if (!this.closing) {this.onError(error);}}

  dispose(): Promise<void> {
    this.closing ??= Promise.resolve().then(async () => {
      await Promise.all(this.files.map(file => file.dispose()));
      await this.idle();
    });
    return this.closing;
  }

  private wrapFile(file: VirtualContentFile): VirtualContentFile {
    return {
      filename: file.filename,
      sizeBytes: file.sizeBytes,
      canSuspend: file.canSuspend,
      ...(file.contents ? {contents: file.contents} : {}),
      read: (position, length) => {
        if (this.closing) {throw new ContentIOError("ABORTED");}
        const result = file.read(position, length);
        if (result instanceof Promise) {
          return result.then(bytes => {
            if (bytes.byteLength > 0) {this.activity?.onReadProgress?.(bytes.byteLength);}
            return bytes;
          });
        }
        return result;
      },
      begin: () => {
        this.begin();
        try {file.begin();}
        catch (error) {this.end(); throw error;}
      },
      end: () => {
        try {file.end();}
        finally {this.end();}
      },
      fail: error => this.fail(error),
      idle: () => this.idle(),
      quietFor: milliseconds => this.quietFor(milliseconds),
      dispose: () => this.dispose(),
    };
  }
}

export function composeVirtualContent(
  core: string,
  primary: VirtualContentFile | VirtualContentFiles | null,
  externalRangeFiles: ReadonlyArray<{path: string; range: VirtualContentFile}>,
  onError: (error: Error) => void,
  activity?: VirtualContentActivity,
): VirtualContentFile | VirtualContentFiles | null {
  if (!primary && externalRangeFiles.length === 0) {return null;}
  if (primary && externalRangeFiles.length === 0 && ["neocd", "flycast"].includes(core)) {return primary;}
  const mounts: VirtualContentMount[] = [];
  if (primary instanceof VirtualContentFiles) {
    mounts.push(...primary.mounts);
  } else if (primary) {
    mounts.push({path: primary.filename, file: primary, matchBasename: !["fbneo", "supermodel"].includes(core)});
  }
  for (const {path, range} of externalRangeFiles) {
    mounts.push({path, file: range, allowPreExisting: true});
  }
  return new VirtualContentFiles(mounts, onError, activity);
}

export function normalizeMountPath(path: string): string | null {
  if (typeof path !== "string" || path.includes("\\") ||
    Array.from(path).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) {return null;}
  const parts = path.split("/").filter(part => part !== "" && part !== ".");
  return parts.length > 0 && !parts.includes("..") ? `/${parts.join("/")}` : null;
}

type VirtualNode = {usedBytes: number; contents?: Uint8Array; stream_ops: {
  read?: (stream: unknown, buffer: Uint8Array, offset: number, length: number, position: number) => number;
  [key: string]: unknown;
}};
type VirtualFS = {
  streams?: Array<{node: VirtualNode; position: number} | null>;
  analyzePath?: (path: string) => {exists?: boolean};
  writeFile(path: string, data: Uint8Array, ...options: unknown[]): void;
  lookupPath(path: string): {node: VirtualNode};
};
type VirtualModule = {FS?: VirtualFS; HEAPU8?: Uint8Array; retromContentIOAsyncify?: () => AsyncifyRuntime;
  retromDaphneFdRead?: (fd: number, iov: number, iovcnt: number, pnum: number) => Promise<number | null>;
  retromContentFdRead?: (fd: number, iov: number, iovcnt: number, pnum: number) => Promise<number | null>;
  retromContentFdPread?: (fd: number, iov: number, iovcnt: number, offset: number, pnum: number) => Promise<number | null>};
type Instance = {Module?: unknown; on?: (event: string, callback: (...args: unknown[]) => void) => void};
type MountedNode = {
  node: VirtualNode;
  file: VirtualContentFile;
  originalOps: VirtualNode["stream_ops"];
  originalSize: number;
  originalContents: Uint8Array | undefined;
};

/** Attach the shared FS mount before EmulatorJS copies the game into its FS. */
export function registerSeekableContentFS(instance: Instance, source: VirtualContentSource, fail: (error: unknown) => void,
  workerReadBridge = false): () => void {
  if (!instance.on) {throw new Error("EMULATORJS_CONTENT_FS_UNAVAILABLE");}
  let cleanup: (() => void) | null = null;
  let closed = false;
  instance.on("saveDatabaseLoaded", () => {
    if (closed) {return;}
    try {cleanup = installSeekableContentFS(instance, source, workerReadBridge);}
    catch (error) {fail(error);}
  });
  return () => {closed = true; cleanup?.(); cleanup = null;};
}

/** Mount one or more Content I/O readers at the shared EmulatorJS FS write boundary. */
export function installSeekableContentFS(instance: Instance, source: VirtualContentSource, workerReadBridge = false): () => void {
  const mounts = resolveMounts(source);
  const module = instance.Module as VirtualModule | undefined;
  const fs = module?.FS, asyncify = module?.retromContentIOAsyncify?.();
  if (!fs || mounts.some(mount => mount.file.canSuspend) && (!asyncify || typeof asyncify.handleSleep !== "function")) {
    throw new Error("EMULATORJS_CONTENT_FS_UNAVAILABLE");
  }
  const {byPath, basenameMounts} = indexMounts(mounts);
  const writeFile = fs.writeFile;
  const mountedByPath = new Map<string, MountedNode>();
  const mountedByNode = new Map<VirtualNode, VirtualContentFile>();
  const pendingRewind: {current: PendingAsyncifyRewind | null} = {current: null};
  const restoreWorker = workerReadBridge ? installWorkerReadBridge(module, fs, mountedByNode) : () => {};

  const restoreMounted = () => {
    for (const record of mountedByPath.values()) {
      record.node.stream_ops = record.originalOps;
      record.node.usedBytes = record.originalSize;
      if (record.file.contents) {record.node.contents = record.originalContents;}
    }
    mountedByPath.clear();
    mountedByNode.clear();
    pendingRewind.current = null;
  };

  const attachNode = (path: string, mount: VirtualContentMount) => {
    if (mountedByPath.has(mount.path)) {throw new Error("EMULATORJS_CONTENT_FS_DUPLICATE");}
    const node = fs.lookupPath(path).node;
    if (!node) {throw new Error("EMULATORJS_CONTENT_FS_UNAVAILABLE");}
    const originalOps = node.stream_ops;
    mountedByPath.set(mount.path, {
      node, file: mount.file, originalOps, originalSize: node.usedBytes, originalContents: node.contents,
    });
    node.usedBytes = mount.file.sizeBytes;
    if (mount.file.contents) {node.contents = mount.file.contents;}
    node.stream_ops = {...originalOps, read: (stream: unknown, buffer: Uint8Array, offset: number,
      length: number, position: number) => readAsyncifyRangeContent({
      range: mount.file, chunkBytes: neoCDRangeBlockSize, module, asyncify, pendingRewind, stream, buffer, offset, length, position,
    })};
    mountedByNode.set(node, mount.file);
  };

  try {
    // External/parent placeholders are written during loadExternalFiles() before
    // EmulatorJS fires saveDatabaseLoaded; attach any already-present nodes now.
    for (const mount of mounts) {
      if (mount.allowPreExisting && pathExists(fs, mount.path)) {attachNode(mount.path, mount);}
    }
  } catch (error) {restoreMounted(); restoreWorker(); throw error;}

  fs.writeFile = function(path, data, ...options) {
    const mount = findMount(path, byPath, basenameMounts);
    if (!mount) {return writeFile.call(fs, path, data, ...options);}
    if (mountedByPath.has(mount.path)) {throw new Error("EMULATORJS_CONTENT_FS_DUPLICATE");}
    writeFile.call(fs, path, data, ...options);
    attachNode(path, mount);
  };
  return () => {fs.writeFile = writeFile; restoreWorker(); restoreMounted();};
}

function indexMounts(mounts: readonly VirtualContentMount[]) {
  const byPath = new Map<string, VirtualContentMount>();
  const basenameMounts: VirtualContentMount[] = [];
  for (const mount of mounts) {
    if (byPath.has(mount.path)) {throw new Error("EMULATORJS_CONTENT_FS_DUPLICATE");}
    byPath.set(mount.path, mount);
    if (mount.matchBasename) {basenameMounts.push(mount);}
  }
  return {byPath, basenameMounts};
}

function findMount(path: string, byPath: ReadonlyMap<string, VirtualContentMount>,
  basenameMounts: readonly VirtualContentMount[]): VirtualContentMount | undefined {
  const normalized = normalizeMountPath(path);
  return (normalized ? byPath.get(normalized) : undefined) ??
    basenameMounts.find(entry => path.split("/").pop() === entry.file.filename);
}

function installWorkerReadBridge(module: VirtualModule | undefined, fs: VirtualFS,
  mountedByNode: ReadonlyMap<VirtualNode, VirtualContentFile>): () => void {
  if (!module || !fs.streams || !module.HEAPU8) {throw new Error("EMULATORJS_CONTENT_FS_UNAVAILABLE");}
  const originalWorkerRead = module.retromDaphneFdRead;
  const originalContentWorkerRead = module.retromContentFdRead;
  const originalContentWorkerPread = module.retromContentFdPread;
  let pending: Promise<unknown> = Promise.resolve();
  const readWorker = (fd: number, iov: number, iovcnt: number, pnum: number) => {
    const stream = fs.streams?.[fd];
    const file = stream ? mountedByNode.get(stream.node) : undefined;
    if (!stream || !file) {return Promise.resolve(null);}
    const next = pending.then(() => readWorkerVectors(module, file, iov, iovcnt, pnum, stream.position, nextPos => {stream.position = nextPos;}));
    pending = next;
    return next;
  };
  const preadWorker = (fd: number, iov: number, iovcnt: number, offset: number, pnum: number) => {
    const stream = fs.streams?.[fd];
    const file = stream ? mountedByNode.get(stream.node) : undefined;
    if (!stream || !file) {return Promise.resolve(null);}
    return readWorkerVectors(module, file, iov, iovcnt, pnum, offset);
  };
  module.retromDaphneFdRead = readWorker;
  module.retromContentFdRead = readWorker;
  module.retromContentFdPread = preadWorker;
  return () => {
    module.retromDaphneFdRead = originalWorkerRead;
    module.retromContentFdRead = originalContentWorkerRead;
    module.retromContentFdPread = originalContentWorkerPread;
  };
}

async function readWorkerVectors(module: VirtualModule, file: VirtualContentFile,
  iov: number, iovcnt: number, pnum: number, startPosition: number,
  onPosition?: (position: number) => void): Promise<number> {
  file.begin();
  try {
    if (!Number.isSafeInteger(startPosition) || startPosition < 0 ||
      !Number.isSafeInteger(iovcnt) || iovcnt < 0 || iovcnt > 1024) {throw new Error("EMULATORJS_CONTENT_FS_BOUNDS");}
    let position = startPosition;
    let total = 0;
    for (let index = 0; index < iovcnt; index++) {
      const heap = module.HEAPU8!;
      const view = new DataView(heap.buffer);
      const vector = iov + index * 8;
      if (vector < 0 || vector + 8 > heap.byteLength) {throw new Error("EMULATORJS_CONTENT_FS_BOUNDS");}
      const pointer = view.getUint32(vector, true);
      const length = view.getUint32(vector + 4, true);
      const count = Math.min(length, Math.max(0, file.sizeBytes - position));
      if (pointer + count > heap.byteLength) {throw new Error("EMULATORJS_CONTENT_FS_BOUNDS");}
      for (let done = 0; done < count;) {
        const size = Math.min(neoCDRangeBlockSize, count - done);
        const bytes = await file.read(position, size);
        if (bytes.byteLength !== size) {throw new Error("EMULATORJS_CONTENT_FS_SHORT_READ");}
        module.HEAPU8!.set(bytes, pointer + done);
        position += size; onPosition?.(position); total += size; done += size;
      }
      if (count < length) {break;}
    }
    const heap = module.HEAPU8!;
    if (pnum < 0 || pnum + 4 > heap.byteLength) {throw new Error("EMULATORJS_CONTENT_FS_BOUNDS");}
    new DataView(heap.buffer).setUint32(pnum, total, true);
    return 0;
  } catch (error) {
    file.fail(error instanceof Error ? error : new Error("EMULATORJS_CONTENT_FS_READ_FAILED"));
    return 29; // EIO in the pinned Emscripten libc.
  } finally {file.end();}
}

function resolveMounts(source: VirtualContentSource): readonly VirtualContentMount[] {
  if (Array.isArray(source)) {
    return source.map(mount => {
      const path = normalizeMountPath(mount.path);
      if (!path) {throw new Error("EMULATORJS_CONTENT_FS_UNAVAILABLE");}
      return {...mount, path};
    });
  }
  if (source instanceof VirtualContentFiles) {return source.mounts;}
  const file = source as VirtualContentFile;
  const path = normalizeMountPath(file.filename);
  if (!path) {throw new Error("EMULATORJS_CONTENT_FS_UNAVAILABLE");}
  return [{path, file, matchBasename: true}];
}

function pathExists(fs: VirtualFS, path: string): boolean {
  if (typeof fs.analyzePath === "function") {return Boolean(fs.analyzePath(path)?.exists);}
  try {return Boolean(fs.lookupPath(path)?.node);}
  catch {return false;}
}
