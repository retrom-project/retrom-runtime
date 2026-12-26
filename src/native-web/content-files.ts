import {rpgPluginTextPath} from "../runtime/rpg-plugin-paths.js";
import {isRuntimeOverlayPath} from "../runtime/validation.js";
import type {VnTranslationDocument} from "../translation/schema.js";
import {applyTyranoScriptTranslation} from "../translation/tyranoscript.js";
import {decodeMvImage, mvImageKey, validateMvImage} from "./mv-images.js";
import type {ContentSourceV1, ManagedInputPolicyV1} from "../../contracts/content-io/v1/content-io.js";
import type {ProgressContentReader} from "../content-io/range-reader.js";
import type {ReadProgress} from "../content-io/scheduler.js";
import {ContentIOError} from "../content-io/errors.js";
import {canonicalPath, integer, record} from "../content-io/source.js";
import type {ContentSessionAccess} from "../provider/content-inputs.js";
import {fetchMetadataJson, indexByteBudget} from "../provider/metadata.js";
import type {RuntimeWebResourceV1} from "../provider/module-api.js";

type File = {source: ContentSourceV1; mediaType: string; reader?: Promise<ProgressContentReader>;
  imageKey?: Uint8Array; imageHeader?: Promise<void>};
export class NativeContentFiles {
  private readonly files = new Map<string, File>();
  private readonly folded = new Map<string, string | null>();
  private readonly overlayFiles = new Map<string, File>();
  private readonly overlayFolded = new Map<string, string | null>();
  private tyranoTranslation: {speakers: Readonly<Record<string, string>>; files: Map<string, ReadonlyMap<string, string>>} | null = null;
  private readonly translatedCache = new Map<string, Promise<Uint8Array>>();
  private nativeAudio = false;
  private entryFile = "";
  private closed = false;
  constructor(private readonly session: ContentSessionAccess, private readonly policy: ManagedInputPolicyV1,
    private readonly signal?: AbortSignal) {}
  async load(resource: RuntimeWebResourceV1, rpgEncryptedImages: boolean | "RPGMV" | "RPGMZ" = false, overlayRoot: string | null = null): Promise<void> {
    this.nativeAudio = resource.kind === "NATIVE_WEB";
    this.entryFile = resource.entryFile;
    if (!canonicalPath(resource.entryFile)) {throw invalid();}
    const root = resource.entryFile.slice(0, resource.entryFile.lastIndexOf("/") + 1);
    const activeOverlayPrefix = overlayRoot ? `${root}${overlayRoot}/` : null;
    const base = new URL(resource.indexUrl, location.href);
    const value = await fetchMetadataJson(base, indexByteBudget(100_000, 4096), this.signal);
    if (!record(value) || value.schemaVersion !== 1 || !Array.isArray(value.files) || value.files.length > 100_000) {throw invalid();}
    for (const item of value.files) {
      const {path, file} = parseEntry(item, base, resource.contentDigest, this.policy.maxFileBytes);
      this.registerEntry(path, file, root, activeOverlayPrefix);
    }
    if (activeOverlayPrefix && this.overlayFiles.size === 0) {throw invalid();}
    if (!this.overlayFiles.has(resource.entryFile) && !this.files.has(resource.entryFile)) {throw invalid();}
    const imageMode = rpgEncryptedImages === true ? "RPGMV" : rpgEncryptedImages || null;
    if (imageMode && this.nativeAudio) {await this.prepareMvImages(imageMode);}
  }
  private registerEntry(path: string, file: File, root: string, activeOverlayPrefix: string | null) {
    if (activeOverlayPrefix && path.startsWith(activeOverlayPrefix)) {
      const rel = path.slice(activeOverlayPrefix.length);
      if (!rel || isRuntimeOverlayPath(rel)) {throw invalid();}
      const effective = root + rel;
      if (this.overlayFiles.has(effective)) {throw invalid();}
      this.overlayFiles.set(effective, file);
      const folded = foldPath(effective);
      this.overlayFolded.set(folded, this.overlayFolded.has(folded) ? null : effective);
      return;
    }
    const rel = path.startsWith(root) ? path.slice(root.length) : path;
    if (isRuntimeOverlayPath(rel)) {return;}
    if (this.files.has(path)) {throw invalid();}
    this.files.set(path, file);
    const folded = foldPath(path);
    this.folded.set(folded, this.folded.has(folded) ? null : path);
  }
  setTyranoTranslation(doc: VnTranslationDocument) {
    if (doc.engine !== "tyranoscript") {throw new Error("VN_TRANSLATION_ENGINE_MISMATCH");}
    const root = this.entryFile.slice(0, this.entryFile.lastIndexOf("/") + 1);
    const hasSpeakers = Object.values(doc.speakers).some(value => value.length > 0);
    const files = new Map<string, ReadonlyMap<string, string>>();
    for (const file of doc.files) {
      const byId = new Map<string, string>();
      for (const entry of file.entries) {
        if (entry.translation.length > 0) {byId.set(entry.id, entry.translation);}
      }
      if (byId.size > 0 || hasSpeakers) {
        files.set(foldPath(root + file.path), byId);
      }
    }
    this.tyranoTranslation = files.size > 0 ? {speakers: doc.speakers, files} : null;
    this.translatedCache.clear();
  }
  async request(value: unknown, progress?: ReadProgress): Promise<Record<string, unknown>> {
    if (this.closed || this.signal?.aborted) {throw new ContentIOError("ABORTED");}
    if (!record(value) || typeof value.path !== "string" || !canonicalPath(value.path)) {throw invalid();}
    const resolved = this.resolve(value.path);
    if (!resolved) {return {status: 404};}
    const {name, file} = resolved;
    const translated = this.tyranoTranslation?.files.get(foldPath(name));
    if (translated) {
      return this.respondTranslatedTyrano(value, name, file, translated, this.tyranoTranslation!.speakers, progress);
    }
    const sizeBytes = file.source.sizeBytes - (file.imageKey ? 16 : 0);
    if (value.type === "STAT") {return {status: 200, path: name, sizeBytes, mediaType: file.mediaType};}
    if (value.type !== "READ" || !integer(value.offset) || !integer(value.length, 0, 262144) ||
      value.offset > sizeBytes || value.length > sizeBytes - value.offset) {throw invalid();}
    const bytes = await this.readContent(file, value.offset, value.length, progress);
    return {status: 200, bytes};
  }
  private async respondTranslatedTyrano(
    value: Record<string, unknown>,
    name: string,
    file: File,
    entriesById: ReadonlyMap<string, string>,
    speakers: Readonly<Record<string, string>>,
    progress?: ReadProgress,
  ): Promise<Record<string, unknown>> {
    const rewritten = await this.readTranslatedTyrano(name, file, entriesById, speakers, progress);
    if (value.type === "STAT") {return {status: 200, path: name, sizeBytes: rewritten.byteLength, mediaType: file.mediaType};}
    if (value.type !== "READ" || !integer(value.offset) || !integer(value.length, 0, 262144) ||
      value.offset > rewritten.byteLength || value.length > rewritten.byteLength - value.offset) {throw invalid();}
    return {status: 200, bytes: rewritten.slice(value.offset, value.offset + value.length)};
  }
  private readTranslatedTyrano(
    name: string,
    file: File,
    entriesById: ReadonlyMap<string, string>,
    speakers: Readonly<Record<string, string>>,
    progress?: ReadProgress,
  ): Promise<Uint8Array> {
    const key = foldPath(name);
    let pending = this.translatedCache.get(key);
    if (!pending) {
      pending = (async () => {
        if (file.source.sizeBytes > 16 * 1024 * 1024) {throw invalid();}
        const raw = new Uint8Array(file.source.sizeBytes);
        for (let offset = 0; offset < raw.length; offset += 262144) {
          raw.set(await this.read(file, offset, Math.min(262144, raw.length - offset), progress), offset);
        }
        const text = new TextDecoder("utf-8", {ignoreBOM: false}).decode(raw);
        return new TextEncoder().encode(applyTyranoScriptTranslation(text, entriesById, speakers));
      })().catch(error => {this.translatedCache.delete(key); throw error;});
      this.translatedCache.set(key, pending);
    }
    return pending;
  }
  private async readContent(file: File, offset: number, length: number, progress?: ReadProgress) {
    const key = file.imageKey;
    if (!key) {return this.read(file, offset, length, progress);}
    if (length > 0) {
      file.imageHeader ??= this.read(file, 0, 32, progress).then(bytes => validateMvImage(bytes, key));
      await file.imageHeader;
    }
    return decodeMvImage(await this.read(file, offset + 16, length, progress), key, offset);
  }
  private async read(file: File, offset: number, length: number, progress?: ReadProgress) {
    file.reader ??= this.session.open(file.source, this.policy, this.signal);
    const reader = await file.reader;
    const bytes = new Uint8Array(length);
    await reader.readInto(offset, bytes, this.signal, undefined, progress);
    return bytes;
  }
  private async prepareMvImages(mode: "RPGMV" | "RPGMZ") {
    const root = this.entryFile.slice(0, this.entryFile.lastIndexOf("/") + 1);
    const imageRoot = foldPath(root + "img/");
    const suffixPattern = mode === "RPGMV" ? /\.rpgmvp$/iu : /\.png_$/iu;
    const suffixLength = mode === "RPGMV" ? 7 : 5;
    const images = [...this.files].filter(([path, file]) => foldPath(path).startsWith(imageRoot) &&
      suffixPattern.test(path) && file.source.sizeBytes >= 32 && this.folded.get(foldPath(path)) !== null &&
      this.find(path.slice(0, -suffixLength) + ".png") === undefined);
    if (!images.length) {return;}
    const systemPath = this.find(root + "data/System.json");
    const system = systemPath ? this.files.get(systemPath) : undefined;
    if (!system) {return;}
    if (system.source.sizeBytes > 8 * 1024 * 1024) {throw invalid();}
    const bytes = new Uint8Array(system.source.sizeBytes);
    for (let offset = 0; offset < bytes.length; offset += 262144) {
      bytes.set(await this.read(system, offset, Math.min(262144, bytes.length - offset)), offset);
    }
    const key = mvImageKey(bytes);
    if (!key) {return;}
    // Some desktop plugins request images while their script loads, before MV/MZ
    // initializes Decrypter/Utils from System.json. Expose a seekable PNG view while
    // keeping transport, cache identity and stored game bytes encrypted.
    for (const [path, file] of images) {
      const pngPath = path.slice(0, -suffixLength) + ".png";
      if (this.find(pngPath) !== undefined) {continue;}
      this.files.set(pngPath, {source: file.source, mediaType: "image/png", imageKey: key});
      this.folded.set(foldPath(pngPath), pngPath);
    }
  }
  /** Preload bounded plugin text; engine data and media remain demand-paged. */
  async prepareRpgPluginFiles(): Promise<Array<{path: string; data: ArrayBuffer}>> {
    const selected = [...this.files].filter(([path]) => rpgPluginTextPath(this.entryFile, path) !== null);
    const total = selected.reduce((size, [, file]) => size + file.source.sizeBytes, 0);
    if (selected.length > 4096 || total > 16 * 1024 * 1024) {throw new Error("RPG_PLUGIN_FILES_TOO_LARGE");}
    const result: Array<{path: string; data: ArrayBuffer}> = [];
    for (const [path, file] of selected) {
      const bytes = new Uint8Array(file.source.sizeBytes);
      for (let offset = 0; offset < bytes.length; offset += 262144) {
        const reply = await this.request({type: "READ", path, offset, length: Math.min(262144, bytes.length - offset)});
        bytes.set(reply.bytes as Uint8Array, offset);
      }
      result.push({path: rpgPluginTextPath(this.entryFile, path)!, data: bytes.buffer});
    }
    return result;
  }
  /** Preload an active translation overlay dictionary; remains invisible when no overlay is mounted. */
  async prepareRpgTranslationOverlay(): Promise<ArrayBuffer | null> {
    const root = this.entryFile.slice(0, this.entryFile.lastIndexOf("/") + 1);
    const file = this.overlayFiles.get(`${root}mtool-translation.json`);
    if (!file) {return null;}
    if (file.source.sizeBytes <= 0 || file.source.sizeBytes > 32 * 1024 * 1024) {
      throw new Error("RPG_TRANSLATION_OVERLAY_INVALID");
    }
    const bytes = new Uint8Array(file.source.sizeBytes);
    for (let offset = 0; offset < bytes.length; offset += 262144) {
      bytes.set(await this.read(file, offset, Math.min(262144, bytes.length - offset)), offset);
    }
    return bytes.buffer;
  }
  async close(): Promise<void> {
    this.closed = true;
    this.translatedCache.clear();
    this.tyranoTranslation = null;
    await Promise.allSettled([...this.files.values(), ...this.overlayFiles.values()].map(async file => (await file.reader)?.close()));
    this.files.clear(); this.folded.clear(); this.overlayFiles.clear(); this.overlayFolded.clear();
  }
  private find(path: string) {return this.files.has(path) ? path : this.folded.get(foldPath(path));}
  private findOverlay(path: string) {return this.overlayFiles.has(path) ? path : this.overlayFolded.get(foldPath(path));}
  private findEntry(path: string): {name: string; file: File} | null | undefined {
    const overlayName = this.findOverlay(path);
    if (overlayName !== undefined) {
      if (overlayName === null) {return null;}
      const file = this.overlayFiles.get(overlayName);
      if (file) {return {name: overlayName, file};}
    }
    const baseName = this.find(path);
    if (baseName === null) {return null;}
    const file = baseName ? this.files.get(baseName) : undefined;
    return baseName && file ? {name: baseName, file} : undefined;
  }
  private resolve(path: string): {name: string; file: File} | null | undefined {
    const match = this.findEntry(path);
    if (match !== undefined || !this.nativeAudio) {return match;}
    const alternative = alternateAudioPath(path);
    return alternative ? this.findEntry(alternative) : undefined;
  }
}
function alternateAudioPath(path: string) {
  const match = /(?:^|\/)audio\/(?:bgm|bgs|me|se)\/[^/]+\.(ogg|m4a|rpgmvo|rpgmvm)$/iu.exec(path);
  if (!match) {return null;}
  const formats: Record<string, string> = {ogg: "m4a", m4a: "ogg", rpgmvo: "rpgmvm", rpgmvm: "rpgmvo"};
  const extension = match[1]!.toLowerCase();
  return path.slice(0, -extension.length) + formats[extension];
}
function foldPath(value: string) {return value.normalize("NFC").replace(/[A-Z]/gu, character => character.toLowerCase());}
function invalid() {return new ContentIOError("SOURCE_INVALID");}

function parseEntry(item: unknown, base: URL, digest: string, maximum: number): {path: string; file: File} {
  if (!record(item) || typeof item.path !== "string" || !canonicalPath(item.path) ||
    !integer(item.sizeBytes, 0, maximum) || typeof item.url !== "string" ||
    typeof item.mediaType !== "string" || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+(?:; charset=utf-8)?$/u.test(item.mediaType)) {throw invalid();}
  const url = new URL(item.url, base);
  if (url.origin !== base.origin || url.username || url.password || url.hash) {throw invalid();}
  return {path: item.path, file: {mediaType: item.mediaType, source: {
    identity: {kind: "INDEX_ENTRY", projectDigest: digest, logicalPath: item.path},
    url: url.href, sizeBytes: item.sizeBytes, purpose: "GAME", transport: "RANGE_REQUIRED",
    etagPolicy: "PIN_STRONG", contentLengthPolicy: "EXACT_IF_PRESENT",
  }}};
}
