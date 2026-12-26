import type {RpgPluginFile} from "./plugin-files.js";
import type {MountedRuntimeAdapter} from "../internal-adapter.js";
import {materializeFileBytes, type AdapterContentSession} from "../provider/content-inputs.js";
import type {LaunchEnvelopeV1} from "../provider/module-api.js";
import {integer, record} from "../content-io/source.js";
import {parseVnTranslationBytes} from "../translation/schema.js";
import {compileRetromTextHook, isRetromTextHookBinary, type RetromTextHookJson} from "../translation/text-hook.js";
import {NativeContentFiles} from "./content-files.js";
import {NativeContentActivity} from "./startup-timeout.js";
import {NativeReadQueue} from "./read-queue.js";

/** The frame receives only reads from the current immutable game, never the cache or its transport credentials. */
export async function mountWithNativeContent(envelope: LaunchEnvelopeV1, frame: HTMLIFrameElement,
  session: AdapterContentSession,
  mount: (
    loading: NativeContentActivity,
    pluginFiles: RpgPluginFile[],
    translationOverlay: ArrayBuffer | null,
    textHook: RetromTextHookJson | null,
  ) => Promise<MountedRuntimeAdapter>,
  signal?: AbortSignal,
  reportFailure: (error: Error) => void = () => {}) {
  const resource = envelope.resources.find(item => item.role === "game" && (item.kind === "NATIVE_WEB" || item.kind === "ISOLATED_WEB"));
  if (!resource || !("origin" in resource)) {throw new Error("PROVIDER_LAUNCH_REQUEST_INVALID");}
  const files = new NativeContentFiles(session, session.inputPolicy("game"), signal);
  const ports = new Set<MessagePort>();
  const loading = new NativeContentActivity();
  const reads = new NativeReadQueue();
  let closed = false;
  const receive = (event: MessageEvent) => {
    if (closed || event.source !== frame.contentWindow || event.origin !== resource.origin ||
      !record(event.data) || event.data.v !== 1) {return;}
    if (event.data.type === "RETROM_WEB_CONTENT_WAITING") {
      frame.contentWindow?.postMessage({type: "RETROM_WEB_CONTENT_START", v: 1, entryFile: resource.entryFile, contentDigest: resource.contentDigest}, resource.origin); return;
    }
    if (event.data.type === "RETROM_WEB_CONTENT_FAILED") {
      reportFailure(new Error("CONTENT_IO_STORAGE_UNAVAILABLE")); return;
    }
    if (event.data.type !== "RETROM_WEB_CONTENT_CONNECT" || event.ports.length !== 1) {return;}
    const port = event.ports[0];
    for (const previous of ports) {previous.close();} ports.clear();
    ports.add(port);
    let active = 0;
    port.onmessage = ({data}: MessageEvent<unknown>) => {
      if (closed || !record(data) || !integer(data.id, 1) || active >= 256) {return;}
      active++;
      const readFinished = data.type === "READ" && integer(data.length, 1) ? loading.begin() : () => {};
      void contentRequest(files, reads, port, data).then(reply => {
        if (closed) {return;}
        const bytes = reply.bytes;
        port.postMessage({id: data.id, ...reply}, bytes instanceof Uint8Array ? [bytes.buffer] : []);
      }).catch(error => {
        if (!closed) {
          const failure = error instanceof Error ? error : new Error("CONTENT_IO_READ_FAILED");
          loading.fail(failure);
          port.postMessage({id: data.id, status: 502});
          reportFailure(failure);
        }
      }).finally(() => {active--; readFinished();});
    };
    port.start(); port.postMessage({type: "READY", preloaded: session.preloaded === true});
  };
  const close = async () => {
    closed = true; window.removeEventListener("message", receive);
    reads.close();
    signal?.removeEventListener("abort", abort);
    for (const port of ports) {port.close();} ports.clear();
    await files.close();
  };
  const abort = () => {void close();};
  try {
    const overlayRoot = typeof envelope.targetOptions.overlayRoot === "string" ? envelope.targetOptions.overlayRoot : null;
    const encryptedImageMode = envelope.runtime.targetId === "rpgmaker-mv" ? "RPGMV"
      : envelope.runtime.targetId === "rpgmaker-mz" ? "RPGMZ" : false;
    await files.load(resource, encryptedImageMode, overlayRoot);
    if (signal?.aborted) {throw new DOMException("Aborted", "AbortError");}
    const textHook = await loadTyranoTranslation(envelope, overlayRoot, session, files, signal);
    const isRpgNative = ["rpgmaker-mv", "rpgmaker-mz"].includes(envelope.runtime.targetId);
    const pluginFiles = isRpgNative ? await files.prepareRpgPluginFiles() : [];
    const translationOverlay = isRpgNative ? await loadRpgTranslationOverlay(envelope, overlayRoot, session, files, signal) : null;
    if (signal?.aborted) {throw new DOMException("Aborted", "AbortError");}
    window.addEventListener("message", receive);
    signal?.addEventListener("abort", abort, {once: true});
    const adapter = await mount(loading, pluginFiles, translationOverlay, textHook);
    return {...adapter, exit: async () => {try {await adapter.exit();} finally {await close();}}};
  } catch (error) {await close(); throw error;}
}

function toStandaloneArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) {
    return bytes.buffer;
  }
  return bytes.slice().buffer;
}

async function loadRpgTranslationOverlay(
  envelope: LaunchEnvelopeV1,
  overlayRoot: string | null,
  session: AdapterContentSession,
  files: NativeContentFiles,
  signal?: AbortSignal,
): Promise<ArrayBuffer | null> {
  if (overlayRoot) {return files.prepareRpgTranslationOverlay();}
  const translationResource = envelope.resources.find(item => item.role === "translation" && item.kind === "ROM_BLOB");
  if (!translationResource || !("url" in translationResource)) {return null;}
  const raw = await materializeFileBytes(
    session,
    translationResource,
    session.inputPolicy("translation"),
    "CORE_ASSET",
    signal,
  );
  if (isRetromTextHookBinary(raw)) {
    return toStandaloneArrayBuffer(raw);
  }
  const compiled = compileRetromTextHook(parseVnTranslationBytes(raw));
  return compiled ? toStandaloneArrayBuffer(compiled.binary) : null;
}

async function loadTyranoTranslation(
  envelope: LaunchEnvelopeV1,
  overlayRoot: string | null,
  session: AdapterContentSession,
  files: NativeContentFiles,
  signal?: AbortSignal,
): Promise<RetromTextHookJson | null> {
  if (envelope.runtime.targetId !== "tyranoscript" || overlayRoot) {return null;}
  const translationResource = envelope.resources.find(item => item.role === "translation" && item.kind === "ROM_BLOB");
  if (!translationResource || !("url" in translationResource)) {return null;}
  const bytes = await materializeFileBytes(session, translationResource, session.inputPolicy("translation"), "CORE_ASSET", signal);
  const doc = parseVnTranslationBytes(bytes);
  files.setTyranoTranslation(doc);
  return compileRetromTextHook(doc)?.json ?? null;
}

async function contentRequest(files: NativeContentFiles, reads: NativeReadQueue, port: MessagePort,
  data: Record<string, unknown>) {
  if (data.type !== "READ" || data.admission !== true) {return files.request(data);}
  const release = await reads.acquire();
  let networkBytes = 0;
  try {
    port.postMessage({id: data.id, type: "READ_STARTED"});
    return await files.request(data, bytes => {
      networkBytes += bytes;
      port.postMessage({id: data.id, type: "READ_PROGRESS", networkBytes});
    });
  } finally {release();}
}
